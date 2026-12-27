const test = require("node:test");
const assert = require("node:assert/strict");
const eloStore = require("../../server-handlers/lib/elo-store.js");

function makeHistory(rows) {
  return rows.map((r) => ({
    channelId: r.channelId,
    snappedAt: r.snappedAt,
    subscribers: r.subscribers,
    name: r.name || r.channelId,
    image: r.image || null,
  }));
}

test("strict zero-sum Elo conserves the total Elo pool every hour", () => {
  const history = makeHistory([
    {
      channelId: "A",
      snappedAt: "2026-01-01T00:00:00.000Z",
      subscribers: 1000,
    },
    {
      channelId: "B",
      snappedAt: "2026-01-01T00:00:00.000Z",
      subscribers: 2000,
    },
    {
      channelId: "A",
      snappedAt: "2026-01-01T01:00:00.000Z",
      subscribers: 1500,
    },
    {
      channelId: "B",
      snappedAt: "2026-01-01T01:00:00.000Z",
      subscribers: 2100,
    },
    {
      channelId: "A",
      snappedAt: "2026-01-01T02:00:00.000Z",
      subscribers: 1800,
    },
    {
      channelId: "B",
      snappedAt: "2026-01-01T02:00:00.000Z",
      subscribers: 2300,
    },
  ]);

  const snapshots = eloStore.computeStrictZeroSumElo(history);
  assert.equal(snapshots.length, 3);

  const expectedPool = 2 * eloStore.BASE_ELO;
  for (const snap of snapshots) {
    const pool = snap.entries.reduce((sum, e) => sum + e.elo, 0);
    // Strict zero-sum: total pool is conserved (within float tolerance).
    assert.ok(
      Math.abs(pool - expectedPool) < 1e-6,
      `pool ${pool} != ${expectedPool}`,
    );
    const deltaSum = snap.entries.reduce((sum, e) => sum + e.eloDelta, 0);
    assert.ok(Math.abs(deltaSum) < 1e-9, `delta sum ${deltaSum}`);
  }
});

test("faster-growing channel gains Elo, slower one loses it (zero-sum)", () => {
  const history = makeHistory([
    {
      channelId: "Fast",
      snappedAt: "2026-01-01T00:00:00.000Z",
      subscribers: 1000,
    },
    {
      channelId: "Slow",
      snappedAt: "2026-01-01T00:00:00.000Z",
      subscribers: 1000,
    },
    {
      channelId: "Fast",
      snappedAt: "2026-01-01T01:00:00.000Z",
      subscribers: 3000,
    },
    {
      channelId: "Slow",
      snappedAt: "2026-01-01T01:00:00.000Z",
      subscribers: 1100,
    },
  ]);
  const snapshots = eloStore.computeStrictZeroSumElo(history);
  const latest = snapshots[snapshots.length - 1];
  const fast = latest.entries.find((e) => e.channelId === "Fast");
  const slow = latest.entries.find((e) => e.channelId === "Slow");
  assert.ok(fast.eloDelta > 0, "fast should gain Elo");
  assert.ok(slow.eloDelta < 0, "slow should lose Elo");
  assert.ok(Math.abs(fast.eloDelta + slow.eloDelta) < 1e-9);
  assert.equal(latest.entries[0].channelId, "Fast");
  assert.equal(fast.rank, 1);
});

test("hourly gain is the change between the latest two buckets", () => {
  const history = makeHistory([
    {
      channelId: "A",
      snappedAt: "2026-01-01T00:00:00.000Z",
      subscribers: 1000,
    },
    { channelId: "B", snappedAt: "2026-01-01T00:00:00.000Z", subscribers: 500 },
    {
      channelId: "A",
      snappedAt: "2026-01-01T01:00:00.000Z",
      subscribers: 1600,
    },
    { channelId: "B", snappedAt: "2026-01-01T01:00:00.000Z", subscribers: 400 },
  ]);
  const snapshots = eloStore.computeStrictZeroSumElo(history);
  const hourly = eloStore.computeHourlyGains(snapshots);
  const a = hourly.find((g) => g.channelId === "A");
  const b = hourly.find((g) => g.channelId === "B");
  assert.equal(a.gain, 600);
  assert.equal(b.gain, -100);
  assert.equal(hourly[0].channelId, "A");
});

test("daily gain is today's change from the first snapshot of the day", () => {
  const history = makeHistory([
    // Yesterday's last snapshot (23:00)
    {
      channelId: "A",
      snappedAt: "2026-01-01T23:00:00.000Z",
      subscribers: 1000,
    },
    // Today's first snapshot (00:00) and latest (02:00)
    {
      channelId: "A",
      snappedAt: "2026-01-02T00:00:00.000Z",
      subscribers: 1100,
    },
    {
      channelId: "A",
      snappedAt: "2026-01-02T02:00:00.000Z",
      subscribers: 1700,
    },
  ]);
  const snapshots = eloStore.computeStrictZeroSumElo(history);
  const daily = eloStore.computeDailyGains(snapshots);
  const a = daily.find((g) => g.channelId === "A");
  // Today's change: 1700 - 1100 = 600 (not from yesterday's 1000).
  assert.equal(a.gain, 600);
});

test("single channel in a bucket produces zero Elo delta (strict zero-sum)", () => {
  const history = makeHistory([
    {
      channelId: "Solo",
      snappedAt: "2026-01-01T00:00:00.000Z",
      subscribers: 1000,
    },
    {
      channelId: "Solo",
      snappedAt: "2026-01-01T01:00:00.000Z",
      subscribers: 5000,
    },
  ]);
  const snapshots = eloStore.computeStrictZeroSumElo(history);
  const latest = snapshots[snapshots.length - 1];
  assert.equal(latest.entries[0].eloDelta, 0);
  assert.equal(latest.entries[0].elo, eloStore.BASE_ELO + 0);
});

test("hourBucket rounds to the top of the hour", () => {
  const bucket = eloStore.hourBucket(new Date("2026-01-01T13:45:22.123Z"));
  assert.equal(bucket, "2026-01-01T13:00:00.000Z");
});

test("each snapshot carries a displayed-subscriber rank separate from the Elo rank", () => {
  // A has far more subscribers but stays flat; B grows steadily but stays well
  // below A's subscriber count. So B has the higher Elo (rank 1) while A keeps
  // the higher displayed-subscriber rank (1).
  const history = [];
  for (let h = 0; h <= 12; h += 1) {
    const t = new Date(Date.UTC(2026, 0, 1, h)).toISOString();
    history.push({ channelId: "A", snappedAt: t, subscribers: 100000 });
    history.push({ channelId: "B", snappedAt: t, subscribers: 1000 + h * h * 200 });
  }
  const snapshots = eloStore.computeStrictZeroSumElo(history);
  const latest = snapshots[snapshots.length - 1];
  const a = latest.entries.find((e) => e.channelId === "A");
  const b = latest.entries.find((e) => e.channelId === "B");

  // Displayed-subscriber rank: A has far more subs -> #1; B -> #2.
  assert.equal(a.subscribersRank, 1);
  assert.equal(b.subscribersRank, 2);
  // Elo rank: B grew steadily so it wins on Elo -> B #1, A #2.
  assert.equal(b.rank, 1);
  assert.equal(a.rank, 2);
  // They are genuinely different orderings.
  assert.notEqual(a.rank, a.subscribersRank);
  assert.notEqual(b.rank, b.subscribersRank);
});
