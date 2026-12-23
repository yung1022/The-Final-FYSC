const test = require("node:test");
const assert = require("node:assert/strict");
const postHandler = require("../[channelId]");
const commands = require("../commands.json");

const originalDbUrl = process.env.FIREBASE_DB_URL;
const originalFetch = global.fetch;

test("post command configuration parses names and positive multipliers", () => {
  assert.deepEqual(postHandler.getPostCommands(), commands);
  assert.throws(
    () => postHandler.getPostCommands([{ id: 'bad', name: 'Bad', multiplier: 0 }]),
    /positive multiplier/,
  );
  assert.throws(
    () => postHandler.getPostCommands([
      { id: 'same', name: 'One', multiplier: 1 },
      { id: 'same', name: 'Two', multiplier: 2 },
    ]),
    /unique id/,
  );
});

test("yt post applies the selected command multiplier and returns its name", async () => {
  process.env.FIREBASE_DB_URL = "https://post-command-test.example";
  const savedEntries = [];
  global.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          "discord-123": {
            userId: "discord-123",
            ytid: "UC123",
            ytgrowth: 0,
            tempsub: 0,
            ytofflineduration: Math.floor(Date.now() / 1000),
          },
        }),
      };
    }
    if (url.endsWith("/nationality-state.json")) {
      return { ok: false, status: 500 };
    }
    if (
      url.endsWith("/leaderboard/discord-123.json") &&
      options.method === "PUT"
    ) {
      const entry = JSON.parse(options.body);
      savedEntries.push(entry);
      return { ok: true };
    }
    throw new Error(`Unexpected fetch: ${options.method || "GET"} ${url}`);
  };

  const headers = {};
  let statusCode;
  let responseBody;
  const quickCommandId = commands.find((command) => command.id === "quick")?.id || commands[0].id;
  const req = {
    method: "GET",
    url: `/api/yt/post/UC123?commandId=${quickCommandId}`,
    headers: {},
  };
  const res = {
    setHeader(name, value) {
      headers[name] = value;
    },
    writeHead(status) {
      statusCode = status;
    },
    end(body) {
      responseBody = JSON.parse(body);
    },
  };

  try {
    await postHandler(req, res);
    assert.equal(statusCode, 200);
    const quickCommand = commands.find((command) => command.id === "quick");
    assert.ok(quickCommand);
    assert.equal(responseBody.commandId, quickCommand.id);
    assert.equal(responseBody.commandName, quickCommand.name);
    assert.equal(responseBody.commandMultiplier, quickCommand.multiplier);
    assert.deepEqual(responseBody.availableCommands, commands);
    assert.ok(responseBody.addedGrowth >= 1000 * quickCommand.multiplier && responseBody.addedGrowth <= 5000 * quickCommand.multiplier);
    assert.equal(savedEntries[0].ytgrowth, responseBody.addedGrowth);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("yt post rejects an unknown commandId without saving growth", async () => {
  process.env.FIREBASE_DB_URL = "https://post-command-test.example";
  let saved = false;
  global.fetch = async (input, options = {}) => {
    if (String(input).endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          "discord-123": { userId: "discord-123", ytid: "UC123" },
        }),
      };
    }
    if (options.method === "PUT") saved = true;
    throw new Error(
      `Unexpected fetch: ${options.method || "GET"} ${String(input)}`,
    );
  };

  let statusCode;
  let responseBody;
  const req = {
    method: "GET",
    url: "/api/yt/post/UC123?commandId=missing",
    headers: {},
  };
  const res = {
    setHeader() {},
    writeHead(status) {
      statusCode = status;
    },
    end(body) {
      responseBody = JSON.parse(body);
    },
  };

  try {
    await postHandler(req, res);
    assert.equal(statusCode, 400);
    assert.equal(responseBody.error, "Unknown commandId");
    assert.equal(responseBody.commandId, "missing");
    assert.equal(saved, false);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});
