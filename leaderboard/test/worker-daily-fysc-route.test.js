import test from "node:test";
import assert from "node:assert/strict";
import worker from "../../worker/index.js";

test("worker routes /api/daily-fysc and /api/daily-fysc/add", async () => {
  // A tiny fetch handler for the worker's own DB-backed handler is not needed:
  // we just assert the routes resolve (not 404) for the new endpoints.
  const responses = [];
  for (const path of [
    "/api/daily-fysc",
    "/api/daily-fysc/add",
    "/api/daily-fysc/admin",
    "/api/daily-fysc/stream-status",
  ]) {
    const response = await worker.fetch(
      new Request(`https://example.test${path}`, { method: "GET" }),
      { CORS_ORIGINS: "*" },
    );
    responses.push({ path, status: response.status });
  }
  // None of these should be the generic "Route not found" 404.
  for (const { path, status } of responses) {
    assert.notEqual(status, 404, `${path} should be routed`);
  }
});

test("worker returns 404 for unknown daily-fysc subpaths", async () => {
  const response = await worker.fetch(
    new Request("https://example.test/api/daily-fysc/unknown", {
      method: "GET",
    }),
    { CORS_ORIGINS: "*" },
  );
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.match(body.error, /not found/i);
});
