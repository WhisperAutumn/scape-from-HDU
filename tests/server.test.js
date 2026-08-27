"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createEscapeServer, rooms } = require("../server");

let server;
let baseUrl;

test.before(async () => {
  process.env.NODE_ENV = "test";
  server = createEscapeServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  rooms.clear();
  await new Promise(resolve => server.close(resolve));
});

async function post(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  return { response, data };
}

function makeState(players, mode = "race") {
  return {
    version: 1,
    mode,
    board: Array.from({ length: 25 }, (_, index) => ({ id: `room-${index}` })),
    players: players.map(player => ({ id: player.id, name: player.name, color: player.color })),
    turnOrder: players.map(player => player.id),
    turnIndex: 0,
    phase: "awaitingRoll"
  };
}

test("serves the app and exposes LAN server metadata", async () => {
  const page = await fetch(`${baseUrl}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /极速逃脱/);

  const metadata = await fetch(`${baseUrl}/api/server`).then(response => response.json());
  assert.equal(metadata.ok, true);
  assert.ok(metadata.addresses.some(address => address.includes(String(server.address().port))));
});

test("runs a guarded two-player room lifecycle", async () => {
  const created = await post("/api/rooms", {
    name: "房主",
    color: "#e45c55",
    mode: "race",
    playerCount: 2
  });
  assert.equal(created.response.status, 201);
  const host = created.data.session;
  const code = host.roomCode;

  const joined = await post(`/api/rooms/${code}/join`, { name: "队友", color: "#61a9a2" });
  assert.equal(joined.response.status, 200);
  const guest = joined.data.session;
  let revision = joined.data.snapshot.room.revision;

  const guestConfig = await post(`/api/rooms/${code}/config`, {
    token: guest.token,
    baseRevision: revision,
    mode: "race",
    playerCount: 2
  });
  assert.equal(guestConfig.response.status, 403);

  const hostReady = await post(`/api/rooms/${code}/ready`, { token: host.token, baseRevision: revision, ready: true });
  assert.equal(hostReady.response.status, 200);
  revision = hostReady.data.room.revision;

  const guestReady = await post(`/api/rooms/${code}/ready`, { token: guest.token, baseRevision: revision, ready: true });
  assert.equal(guestReady.response.status, 200);
  revision = guestReady.data.room.revision;
  const players = guestReady.data.room.players;

  const started = await post(`/api/rooms/${code}/start`, {
    token: host.token,
    baseRevision: revision,
    state: makeState(players)
  });
  assert.equal(started.response.status, 200);
  assert.equal(started.data.room.status, "playing");
  revision = started.data.room.revision;

  const wrongTurn = await post(`/api/rooms/${code}/state`, {
    token: guest.token,
    baseRevision: revision,
    state: makeState(players)
  });
  assert.equal(wrongTurn.response.status, 403);

  const nextState = makeState(players);
  nextState.turnIndex = 1;
  const advanced = await post(`/api/rooms/${code}/state`, {
    token: host.token,
    baseRevision: revision,
    state: nextState
  });
  assert.equal(advanced.response.status, 200);
  assert.equal(advanced.data.state.turnIndex, 1);

  const stale = await post(`/api/rooms/${code}/state`, {
    token: guest.token,
    baseRevision: revision,
    state: nextState
  });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.data.error.code, "revision_conflict");
});

test("validates lobby users and transfers the host", async () => {
  const invalid = await post("/api/rooms", {
    name: "无效配置",
    color: "#e45c55",
    mode: "team",
    playerCount: 2
  });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.data.error.code, "invalid_count");

  const created = await post("/api/rooms", {
    name: "甲",
    color: "#e45c55",
    mode: "race",
    playerCount: 3
  });
  const host = created.data.session;
  const code = host.roomCode;

  const duplicate = await post(`/api/rooms/${code}/join`, { name: "甲", color: "#61a9a2" });
  assert.equal(duplicate.response.status, 409);
  assert.equal(duplicate.data.error.code, "name_taken");

  const joined = await post(`/api/rooms/${code}/join`, { name: "乙", color: "#61a9a2" });
  const guest = joined.data.session;
  const renamed = await post(`/api/rooms/${code}/profile`, {
    token: guest.token,
    baseRevision: joined.data.snapshot.room.revision,
    name: "丙",
    color: "#668ac4"
  });
  assert.equal(renamed.response.status, 200);
  assert.equal(renamed.data.room.players.find(player => player.id === guest.playerId).name, "丙");

  const left = await post(`/api/rooms/${code}/leave`, { token: host.token });
  assert.equal(left.response.status, 200);
  const snapshotResponse = await fetch(`${baseUrl}/api/rooms/${code}/snapshot?token=${encodeURIComponent(guest.token)}`);
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.room.hostPlayerId, guest.playerId);
});
