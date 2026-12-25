import test from "node:test";
import assert from "node:assert/strict";
import worker from "../../worker/index.js";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { getSessionExchangeToken } = require("../../server-handlers/lib/discord-auth.js");

function createFakeD1() {
  const periods = new Map();
  const entries = new Map();
  const settings = new Map();
  const norm = (sql) => String(sql).replace(/\s+/g, " ").trim();
  function run(sql, params) {
    const text = norm(sql);
    if (/^CREATE TABLE IF NOT EXISTS/i.test(text) || /^CREATE INDEX IF NOT EXISTS/i.test(text)) return;
    if (/^ALTER TABLE periods ADD COLUMN/i.test(text)) throw new Error("duplicate column name");
    if (/^INSERT INTO settings/i.test(text)) { settings.set(params[0], params[1]); return; }
    if (/^INSERT INTO periods/i.test(text)) {
      const [id, name, createdAt, startsAt, endsAt, notes] = params;
      periods.set(id, { id, name, status: "scheduled", created_at: createdAt, starts_at: startsAt, ends_at: endsAt, ended_at: null, stream_started_at: null, stream_url: null, stream_duration_hours: null, stream_ends_at: null, notes });
      return;
    }
    if (/^UPDATE periods SET status = 'ended', ended_at = \? WHERE status = 'active' AND id != \?/i.test(text)) {
      for (const row of periods.values()) if (row.status === "active" && row.id !== params[1]) { row.status = "ended"; row.ended_at = params[0]; }
      return;
    }
    if (/^UPDATE periods SET status = 'active'/i.test(text)) { const row = periods.get(params[0]); if (row) row.status = "active"; return; }
    if (/^UPDATE periods SET status = 'ended', ended_at = \? WHERE id = \?/i.test(text)) { const row = periods.get(params[1]); if (row) { row.status = "ended"; row.ended_at = params[0]; } return; }
    if (/^UPDATE periods SET stream_started_at = \?, stream_url = \?, stream_duration_hours = \?, stream_ends_at = \? WHERE id = \?/i.test(text)) {
      const row = periods.get(params[4]);
      if (row) { row.stream_started_at = params[0]; row.stream_url = params[1]; row.stream_duration_hours = params[2]; row.stream_ends_at = params[3]; }
      return;
    }
    if (/^UPDATE periods SET stream_started_at = NULL, stream_ends_at = NULL WHERE id = \?/i.test(text)) { const row = periods.get(params[0]); if (row) { row.stream_started_at = null; row.stream_ends_at = null; } return; }
    if (/^DELETE FROM period_entries WHERE period_id = \?/i.test(text)) { for (const key of [...entries.keys()]) if (key.startsWith(`${params[0]}:`)) entries.delete(key); return; }
    if (/^DELETE FROM periods WHERE id = \?/i.test(text)) { periods.delete(params[0]); return; }
    if (/^INSERT INTO period_entries/i.test(text)) {
      const [periodId, channelId, userId, name, image, subscribers, growth, ytgrowth, tempsub, ytofflineduration, offlineduration, video, short, lastPostAt, updatedAt] = params;
      entries.set(`${periodId}:${channelId}`, { period_id: periodId, channel_id: channelId, user_id: userId, name, image, subscribers, growth, ytgrowth, tempsub, ytofflineduration, offlineduration, video, short, last_post_at: lastPostAt, updated_at: updatedAt });
      return;
    }
    throw new Error(`Unsupported SQL in fake D1: ${text}`);
  }
  function all(sql, params) {
    const text = norm(sql);
    if (/^SELECT (?:key, value|\*)?\s*FROM settings/i.test(text)) return [...settings.entries()].map(([key, value]) => ({ key, value }));
    if (/^SELECT \* FROM periods ORDER BY starts_at DESC/i.test(text)) return [...periods.values()].sort((a, b) => String(b.starts_at).localeCompare(String(a.starts_at)));
    if (/^SELECT \* FROM period_entries WHERE period_id = \? ORDER BY subscribers DESC/i.test(text)) return [...entries.values()].filter((row) => row.period_id === params[0]).sort((a, b) => Number(b.subscribers) - Number(a.subscribers));
    throw new Error(`Unsupported SQL in fake D1: ${text}`);
  }
  function first(sql, params) {
    const text = norm(sql);
    if (/^SELECT \* FROM periods WHERE id = \?/i.test(text)) return periods.get(params[0]) || null;
    if (/^SELECT \* FROM periods WHERE status = 'active'/i.test(text)) return [...periods.values()].find((row) => row.status === "active") || null;
    if (/^SELECT \* FROM periods ORDER BY starts_at DESC LIMIT 1/i.test(text)) return [...periods.values()].sort((a, b) => String(b.starts_at).localeCompare(String(a.starts_at)))[0] || null;
    if (/^SELECT \* FROM period_entries WHERE period_id = \? AND channel_id = \?/i.test(text)) return entries.get(`${params[0]}:${params[1]}`) || null;
    throw new Error(`Unsupported SQL in fake D1: ${text}`);
  }
  return {
    prepare(sql) {
      let bound = [];
      return { bind(...params) { bound = params; return this; }, async run() { run(sql, bound); return { success: true }; }, async all() { return { results: all(sql, bound) }; }, async first() { return first(sql, bound); } };
    },
    async batch(statements) { for (const statement of statements) await statement.run(); },
  };
}

test("admin POST start-stream through the worker starts the stream", async () => {
  const adminId = "admin-1";
  const secret = "test-secret";
  const env = { CORS_ORIGINS: "*", DISCORD_SESSION_SECRET: secret, ADMIN_DISCORD_IDS: adminId, DB: createFakeD1() };
  const token = getSessionExchangeToken({ discordUserId: adminId, discordUsername: "Admin" }, secret);

  // Create + activate a period.
  const createRes = await worker.fetch(new Request("https://example.test/api/daily-fysc/admin", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "create-period", name: "Test", durationHours: 24, activate: true }),
  }), env);
  const created = await createRes.json();
  assert.equal(createRes.status, 201);
  const periodId = created.period.id;

  // Click "Start stream" (what the admin page sends).
  const startRes = await worker.fetch(new Request("https://example.test/api/daily-fysc/admin", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "start-stream", periodId, durationHours: 2 }),
  }), env);
  const startBody = await startRes.json();
  assert.equal(startRes.status, 200, JSON.stringify(startBody));
  assert.equal(startBody.stream.shouldStream, true);
  assert.equal(startBody.stream.streamDurationHours, 2);
  assert.ok(startBody.stream.streamEndsAt);

  // Stream status now reports live.
  const statusRes = await worker.fetch(new Request("https://example.test/api/daily-fysc/stream-status", {
    headers: { Authorization: `Bearer ${token}` },
  }), env);
  const status = await statusRes.json();
  assert.equal(status.shouldStream, true);
  assert.equal(status.streamEndsAt, startBody.stream.streamEndsAt);
});
