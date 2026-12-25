const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CONFIG_SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "..", "api-config.js"),
  "utf8",
);

function loadApiConfig(fetchImpl) {
  const sandbox = {
    window: {
      location: {
        hostname: "example.test",
        href: "https://example.test/",
        pathname: "/",
        search: "",
        hash: "",
      },
      localStorage: {
        _store: { fysc_worker_session: "token-abc" },
        getItem(k) {
          return this._store[k] ?? null;
        },
        setItem(k, v) {
          this._store[k] = v;
        },
        removeItem(k) {
          delete this._store[k];
        },
      },
      history: { replaceState() {} },
    },
    Request,
    Response,
    Headers,
    URL,
    URLSearchParams,
    Map,
    Promise,
    Date,
    String,
    Object,
    console,
    fetch: fetchImpl,
  };
  sandbox.window.fetch = fetchImpl;
  vm.runInNewContext(CONFIG_SOURCE, sandbox);
  return sandbox.window;
}

function makeResponse() {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

test("GET /api/daily-fysc/admin sends the Discord session token", async () => {
  const captured = [];
  const win = loadApiConfig(async (input, options = {}) => {
    captured.push({
      url: String(input),
      headers: Object.fromEntries(new Headers(options.headers)),
    });
    return makeResponse();
  });

  await win.FYSC_FETCH("/api/daily-fysc/admin", { cache: "no-store" });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].headers.authorization, "Bearer token-abc");
});

test("GET /api/daily-fysc/stream-status sends the token", async () => {
  const captured = [];
  const win = loadApiConfig(async (input, options = {}) => {
    captured.push({
      url: String(input),
      headers: Object.fromEntries(new Headers(options.headers)),
    });
    return makeResponse();
  });

  await win.FYSC_FETCH("/api/daily-fysc/stream-status", { cache: "no-store" });
  assert.equal(captured[0].headers.authorization, "Bearer token-abc");
});

test("authenticated GETs are not served from the GET cache after a POST", async () => {
  let adminGets = 0;
  const win = loadApiConfig(async (input, options = {}) => {
    const url = String(input);
    if (url.endsWith("/api/daily-fysc/admin")) {
      if ((options.method || "GET") === "GET") {
        adminGets += 1;
        return new Response(JSON.stringify({ gets: adminGets }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ saved: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return makeResponse();
  });

  // Load admin (GET), then POST an action, then reload (GET).
  await (await win.FYSC_FETCH("/api/daily-fysc/admin", { cache: "no-store" })).json();
  await (await win.FYSC_FETCH("/api/daily-fysc/admin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "start-stream" }),
  })).json();
  const after = await (await win.FYSC_FETCH("/api/daily-fysc/admin", { cache: "no-store" })).json();

  // The second GET must be a fresh request, not the cached pre-POST body.
  assert.equal(adminGets, 2);
  assert.equal(after.gets, 2);
});

test("GET /api/daily-fysc (public) does not send the token", async () => {
  const captured = [];
  const win = loadApiConfig(async (input, options = {}) => {
    captured.push({
      headers: Object.fromEntries(new Headers(options.headers)),
    });
    return makeResponse();
  });

  await win.FYSC_FETCH("/api/daily-fysc", { cache: "no-store" });
  assert.equal(captured[0].headers.authorization, undefined);
});

test("POST /api/daily-fysc/admin sends the token", async () => {
  const captured = [];
  const win = loadApiConfig(async (input, options = {}) => {
    captured.push({
      headers: Object.fromEntries(new Headers(options.headers)),
    });
    return makeResponse();
  });

  await win.FYSC_FETCH("/api/daily-fysc/admin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "ensure-schema" }),
  });
  assert.equal(captured[0].headers.authorization, "Bearer token-abc");
});
