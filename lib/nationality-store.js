const crypto = require('crypto');

const STATE_PATH = 'nationality-state';
const DEFAULT_NATION_ID = 'default';
const CAS_ATTEMPTS = 6;

function stateUrl() {
  const FIREBASE_URL = process.env.FIREBASE_DB_URL?.replace(/\/$/, '');
  if (!FIREBASE_URL) {
    throw new Error('FIREBASE_DB_URL is not configured');
  }
  return `${FIREBASE_URL}/${STATE_PATH}.json`;
}

function createDefaultNation() {
  return {
    id: DEFAULT_NATION_ID,
    name: 'Default',
    ownerId: null,
    ownerName: null,
    createdAt: null,
  };
}

function normalizeState(value) {
  const state = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  if (!state.nations || typeof state.nations !== 'object' || Array.isArray(state.nations)) state.nations = {};
  if (!state.memberships || typeof state.memberships !== 'object' || Array.isArray(state.memberships)) state.memberships = {};
  if (!state.residences || typeof state.residences !== 'object' || Array.isArray(state.residences)) state.residences = {};
  if (!state.requests || typeof state.requests !== 'object' || Array.isArray(state.requests)) state.requests = {};
  state.nations[DEFAULT_NATION_ID] = {
    ...createDefaultNation(),
    ...state.nations[DEFAULT_NATION_ID],
    id: DEFAULT_NATION_ID,
    name: 'Default',
    ownerId: null,
  };
  return state;
}

async function readState() {
  const response = await fetch(stateUrl());
  if (!response.ok) {
    throw new Error(`Nationality state read failed with HTTP ${response.status}`);
  }
  return normalizeState(await response.json());
}

async function mutateState(mutator) {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
    const readResponse = await fetch(stateUrl(), {
      headers: { 'X-Firebase-ETag': 'true' },
    });
    if (!readResponse.ok) {
      throw new Error(`Nationality state read failed with HTTP ${readResponse.status}`);
    }

    const etag = readResponse.headers.get('etag');
    if (!etag) throw new Error('Firebase did not return an ETag for nationality state');
    const state = normalizeState(await readResponse.json());
    const previousState = JSON.stringify(state);
    const result = mutator(state);
    if (result && typeof result.then === 'function') {
      throw new Error('Nationality state mutations must be synchronous');
    }
    if (JSON.stringify(state) === previousState) return { state, result };

    const writeResponse = await fetch(stateUrl(), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'if-match': etag,
      },
      body: JSON.stringify(state),
    });

    if (writeResponse.status === 412) continue;
    if (!writeResponse.ok) {
      throw new Error(`Nationality state write failed with HTTP ${writeResponse.status}`);
    }
    return { state, result };
  }

  const error = new Error('Nationality state changed too often; please retry');
  error.statusCode = 409;
  throw error;
}

async function ensureDefaultMembership(userId) {
  const { state } = await mutateState((current) => {
    const membership = current.memberships[userId];
    if (!membership || !current.nations[membership]) {
      current.memberships[userId] = DEFAULT_NATION_ID;
    }
    // Default nation has exactly one territory, so everyone who lives there
    // is automatically assigned to that single area.
    const nationId = current.memberships[userId];
    if (nationId === DEFAULT_NATION_ID && !current.residences[userId]) {
      current.residences[userId] = {
        territoryId: `${DEFAULT_NATION_ID}-t1`,
        nationId: DEFAULT_NATION_ID,
        setAt: new Date().toISOString(),
        automatic: true,
      };
    }
  });
  return state.memberships[userId];
}

function createHttpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function getNationMemberCount(state, nationId) {
  return Object.values(state.memberships).filter((membership) => membership === nationId).length;
}

module.exports = {
  DEFAULT_NATION_ID,
  createHttpError,
  ensureDefaultMembership,
  getNationMemberCount,
  mutateState,
  readState,
};
