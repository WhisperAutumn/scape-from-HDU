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
    mode: "race"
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
    mode: "race"
  });
  assert.equal(guestConfig.response.status, 403);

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

  const nextRoundAfterDeath = makeState(players);
  nextRoundAfterDeath.players = nextRoundAfterDeath.players.map((player, index) => ({
    ...player,
    alive: index === 0,
    escaped: false
  }));
  nextRoundAfterDeath.turnOrder = [players[0].id];
  nextRoundAfterDeath.turnIndex = 0;
  nextRoundAfterDeath.phase = "handoff";
  const continuedAfterDeath = await post(`/api/rooms/${code}/state`, {
    token: guest.token,
    baseRevision: advanced.data.room.revision,
    state: nextRoundAfterDeath
  });
  assert.equal(continuedAfterDeath.response.status, 200);
  assert.deepEqual(continuedAfterDeath.data.state.turnOrder, [players[0].id]);

  const endedState = makeState(players);
  endedState.phase = "ended";
  const ended = await post(`/api/rooms/${code}/state`, {
    token: host.token,
    baseRevision: continuedAfterDeath.data.room.revision,
    state: endedState
  });
  assert.equal(ended.response.status, 200);
  assert.equal(ended.data.room.status, "ended");

  const guestRestart = await post(`/api/rooms/${code}/restart`, {
    token: guest.token,
    baseRevision: ended.data.room.revision
  });
  assert.equal(guestRestart.response.status, 403);

  const restarted = await post(`/api/rooms/${code}/restart`, {
    token: host.token,
    baseRevision: ended.data.room.revision
  });
  assert.equal(restarted.response.status, 200);
  assert.equal(restarted.data.room.status, "lobby");
  assert.equal(restarted.data.state, null);
  assert.equal(restarted.data.room.players.length, 2);
  assert.ok(restarted.data.room.players.every(player => player.ready === false));
});

test("validates lobby users and transfers the host", async () => {
  const invalid = await post("/api/rooms", {
    name: "无效配置",
    color: "#e45c55",
    mode: "unknown"
  });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.data.error.code, "invalid_mode");

  const created = await post("/api/rooms", {
    name: "甲",
    color: "#e45c55",
    mode: "race"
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
  assert.equal(snapshot.room.capacity, 6);
  assert.equal(snapshot.room.players.find(player => player.id === guest.playerId).ready, false);
});

test("accepts classic mode LAN rooms", async () => {
  const created = await post("/api/rooms", {
    name: "经典房主",
    color: "#e45c55",
    mode: "classic"
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.snapshot.room.config.mode, "classic");

  const host = created.data.session;
  const joined = await post(`/api/rooms/${host.roomCode}/join`, { name: "经典玩家", color: "#61a9a2" });
  const ready = await post(`/api/rooms/${host.roomCode}/ready`, {
    token: joined.data.session.token,
    baseRevision: joined.data.snapshot.room.revision,
    ready: true
  });
  const started = await post(`/api/rooms/${host.roomCode}/start`, {
    token: host.token,
    baseRevision: ready.data.room.revision,
    state: makeState(ready.data.room.players, "classic")
  });
  assert.equal(started.response.status, 200);
  assert.equal(started.data.state.mode, "classic");
});

test("uses dynamic player counts and only requires non-host players to be ready", async () => {
  const created = await post("/api/rooms", {
    name: "队长",
    color: "#e45c55",
    mode: "team"
  });
  const host = created.data.session;
  const code = host.roomCode;

  const second = await post(`/api/rooms/${code}/join`, { name: "二号", color: "#61a9a2" });
  const third = await post(`/api/rooms/${code}/join`, { name: "三号", color: "#e7b94e" });
  const invalidStart = await post(`/api/rooms/${code}/start`, {
    token: host.token,
    baseRevision: third.data.snapshot.room.revision,
    state: makeState(third.data.snapshot.room.players, "team")
  });
  assert.equal(invalidStart.response.status, 409);
  assert.equal(invalidStart.data.error.code, "invalid_player_count");

  const fourth = await post(`/api/rooms/${code}/join`, { name: "四号", color: "#668ac4" });
  let revision = fourth.data.snapshot.room.revision;
  const sessions = [second.data.session, third.data.session, fourth.data.session];
  for (const session of sessions) {
    const ready = await post(`/api/rooms/${code}/ready`, {
      token: session.token,
      baseRevision: revision,
      ready: true
    });
    assert.equal(ready.response.status, 200);
    revision = ready.data.room.revision;
  }

  const hostReady = await post(`/api/rooms/${code}/ready`, {
    token: host.token,
    baseRevision: revision,
    ready: true
  });
  assert.equal(hostReady.response.status, 409);
  assert.equal(hostReady.data.error.code, "host_does_not_ready");

  const snapshot = await fetch(`${baseUrl}/api/rooms/${code}/snapshot?token=${encodeURIComponent(host.token)}`).then(response => response.json());
  const started = await post(`/api/rooms/${code}/start`, {
    token: host.token,
    baseRevision: snapshot.room.revision,
    state: makeState(snapshot.room.players, "team")
  });
  assert.equal(started.response.status, 200);
  assert.equal(started.data.room.status, "playing");
  assert.equal(started.data.state.players.length, 4);
});
