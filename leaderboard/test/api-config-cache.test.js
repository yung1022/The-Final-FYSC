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
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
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
  sandbox.window.location = sandbox.window.location;
  vm.runInNewContext(CONFIG_SOURCE, sandbox);
  return sandbox.window;
}

test("concurrent FYSC_FETCH GETs to the same URL can each read .json()", async () => {
  let calls = 0;
  const win = loadApiConfig(async () => {
    calls += 1;
    return new Response(JSON.stringify({ hello: "world" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  // Two overlapping requests for the same public GET (e.g. two polls on a page).
  const [a, b] = await Promise.all([
    win.FYSC_FETCH("/api/leaderboard/top50", { cache: "no-store" }),
    win.FYSC_FETCH("/api/leaderboard/top50", { cache: "no-store" }),
  ]);

  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const [dataA, dataB] = await Promise.all([a.json(), b.json()]);
  assert.deepEqual(dataA, { hello: "world" });
  assert.deepEqual(dataB, { hello: "world" });
  // The cache should have collapsed the duplicate fetch.
  assert.equal(calls, 1);
});

test("cached FYSC_FETCH GETs return independent responses", async () => {
  let calls = 0;
  const win = loadApiConfig(async () => {
    calls += 1;
    return new Response(JSON.stringify({ n: calls }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  const first = await win.FYSC_FETCH("/api/leaderboard/top50", {
    cache: "no-store",
  });
  const second = await win.FYSC_FETCH("/api/leaderboard/top50", {
    cache: "no-store",
  });
  assert.deepEqual(await first.json(), { n: 1 });
  assert.deepEqual(await second.json(), { n: 1 });
  assert.equal(calls, 1);
});

test("cached response keeps status and does not break 204 responses", async () => {
  const win = loadApiConfig(async () => new Response(null, { status: 204 }));
  const res = await win.FYSC_FETCH("/api/leaderboard/top50", {
    cache: "no-store",
  });
  assert.equal(res.status, 204);
  assert.equal(await res.text(), "");
});
