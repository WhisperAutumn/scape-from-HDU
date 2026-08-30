"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createEscapeServer, rooms } = require("../server");

const DIGITAL_ITEM_IDS = ["compass", "flashlight", "key", "crowbar", "rope", "ward", "radio"];
const CLASSIC_ITEM_IDS = [...DIGITAL_ITEM_IDS, "spray", "dagger", "escape-key", "bomb", "detector", "energy-drink", "door-lock"];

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

function beginSlowPost(path, body) {
  const serialized = JSON.stringify(body);
  const requestSeen = new Promise(resolve => server.once("request", resolve));
  let finish;
  const result = new Promise((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      path,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(serialized)
      }
    }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        data: JSON.parse(Buffer.concat(chunks).toString("utf8"))
      }));
    });
    request.on("error", reject);
    request.write(serialized.slice(0, 1));
    finish = () => request.end(serialized.slice(1));
  });
  return { requestSeen, finish, result };
}

function makeState(players, mode = "race") {
  const half = players.length / 2;
  return {
    version: 1,
    mode,
    board: Array.from({ length: 25 }, (_, index) => ({
      uid: `room-uid-${index}`,
      id: index === 12 ? "lobby" : index === 24 ? "exit" : `room-${index}`,
      baseDoors: [1, 1, 1, 1],
      rotation: 0,
      oriented: index === 12,
      category: index === 12 ? "lobby" : index === 24 ? "exit" : index === 0 ? "corridor" : "effect",
      searchable: false,
      revealed: index === 12
    })),
    players: players.map((player, index) => ({
      id: player.id,
      name: player.name,
      color: player.color,
      position: 12,
      alive: true,
      escaped: false,
      identity: mode === "team"
        ? { role: "team", team: index < half ? "A" : "B", label: `${index < half ? "A" : "B"} 组逃脱者` }
        : mode === "ghost" && index === 0
          ? { role: "ghost", team: null, label: "内鬼" }
          : { role: "escapee", team: null, label: "逃脱者" },
      identityPublic: mode === "race" || mode === "classic",
      inventory: []
    })),
    itemDeck: [...(mode === "classic" ? CLASSIC_ITEM_IDS : DIGITAL_ITEM_IDS)],
    itemDiscard: [],
    turnOrder: players.map(player => player.id),
    turnIndex: 0,
    phase: "handoff",
    roundNumber: 1,
    roundsLeft: 12,
    roundEndPending: false,
    dice: [],
    forced: null,
    forcedQueue: [],
    logs: [],
    result: null
  };
}

function makeResult(overrides = {}) {
  return {
    symbol: "0",
    eyebrow: "测试结束",
    title: "测试结算",
    text: "测试使用的合法结算状态。",
    winnerIds: [],
    ...overrides
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

async function createStartedRoom(names = ["房主", "玩家二", "玩家三"], mode = "race") {
  const created = await post("/api/rooms", { name: names[0], color: "#e45c55", mode });
  const sessions = [created.data.session];
  let snapshot = created.data.snapshot;
  for (let index = 1; index < names.length; index++) {
    const joined = await post(`/api/rooms/${created.data.session.roomCode}/join`, {
      name: names[index],
      color: ["#61a9a2", "#e7b94e", "#668ac4"][index - 1]
    });
    sessions.push(joined.data.session);
    snapshot = joined.data.snapshot;
  }
  for (const session of sessions.slice(1)) {
    const ready = await post(`/api/rooms/${created.data.session.roomCode}/ready`, {
      token: session.token,
      baseRevision: snapshot.room.revision,
      ready: true
    });
    snapshot = ready.data;
  }
  const state = makeState(snapshot.room.players, mode);
  const started = await post(`/api/rooms/${created.data.session.roomCode}/start`, {
    token: sessions[0].token,
    baseRevision: snapshot.room.revision,
    state
  });
  assert.equal(started.response.status, 200);
  return { code: created.data.session.roomCode, sessions, snapshot: started.data };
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
    escaped: false,
    position: index === 0 ? player.position : null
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
  endedState.result = makeResult();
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

test("does not admit a slow join after the host starts the game", async () => {
  const created = await post("/api/rooms", { name: "竞态房主", color: "#e45c55", mode: "race" });
  const host = created.data.session;
  const joined = await post(`/api/rooms/${host.roomCode}/join`, { name: "已入房玩家", color: "#61a9a2" });
  const ready = await post(`/api/rooms/${host.roomCode}/ready`, {
    token: joined.data.session.token,
    baseRevision: joined.data.snapshot.room.revision,
    ready: true
  });

  const slowJoin = beginSlowPost(`/api/rooms/${host.roomCode}/join`, {
    name: "慢速玩家",
    color: "#e7b94e"
  });
  await slowJoin.requestSeen;
  const started = await post(`/api/rooms/${host.roomCode}/start`, {
    token: host.token,
    baseRevision: ready.data.room.revision,
    state: makeState(ready.data.room.players)
  });
  assert.equal(started.response.status, 200);

  slowJoin.finish();
  const late = await slowJoin.result;
  assert.equal(late.status, 409);
  assert.equal(late.data.error.code, "already_started");

  const snapshot = await fetch(
    `${baseUrl}/api/rooms/${host.roomCode}/snapshot?token=${encodeURIComponent(host.token)}`
  ).then(response => response.json());
  assert.equal(snapshot.room.players.length, 2);
  assert.equal(snapshot.state.players.length, 2);
  const update = await post(`/api/rooms/${host.roomCode}/state`, {
    token: host.token,
    baseRevision: snapshot.room.revision,
    state: snapshot.state
  });
  assert.equal(update.response.status, 200);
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

test("rejects non-object bodies and strictly validates lobby field types", async () => {
  for (const body of [null, [], "room", 1, true]) {
    const invalidBody = await post("/api/rooms", body);
    assert.equal(invalidBody.response.status, 400);
    assert.equal(invalidBody.data.error.code, "invalid_body");
  }

  for (const mode of [null, 1, true, {}, []]) {
    const invalidMode = await post("/api/rooms", { name: "字段测试", color: "#e45c55", mode });
    assert.equal(invalidMode.response.status, 400);
    assert.equal(invalidMode.data.error.code, "invalid_mode");
  }

  const created = await post("/api/rooms", { name: "类型房主", color: "#e45c55", mode: "race" });
  const joined = await post(`/api/rooms/${created.data.session.roomCode}/join`, { name: "类型玩家", color: "#61a9a2" });
  const invalidReady = await post(`/api/rooms/${created.data.session.roomCode}/ready`, {
    token: joined.data.session.token,
    baseRevision: joined.data.snapshot.room.revision,
    ready: "true"
  });
  assert.equal(invalidReady.response.status, 400);
  assert.equal(invalidReady.data.error.code, "invalid_ready");
});

test("requires an exact integer base revision for every authenticated mutation except leave", async () => {
  const created = await post("/api/rooms", { name: "版本房主", color: "#e45c55", mode: "race" });
  const host = created.data.session;
  const code = host.roomCode;
  const joined = await post(`/api/rooms/${code}/join`, { name: "版本玩家", color: "#61a9a2" });
  const guest = joined.data.session;
  const revision = joined.data.snapshot.room.revision;

  const invalidLobbyRequests = [
    ["profile", { token: guest.token, name: "新名字", color: "#668ac4" }],
    ["config", { token: host.token, baseRevision: String(revision), mode: "race" }],
    ["ready", { token: guest.token, baseRevision: 1.5, ready: true }],
    ["start", { token: host.token, baseRevision: -1, state: makeState(joined.data.snapshot.room.players) }]
  ];
  for (const [action, body] of invalidLobbyRequests) {
    const result = await post(`/api/rooms/${code}/${action}`, body);
    assert.equal(result.response.status, 400, action);
    assert.equal(result.data.error.code, "invalid_revision", action);
  }

  const stale = await post(`/api/rooms/${code}/profile`, {
    token: guest.token,
    baseRevision: revision - 1,
    name: "新名字",
    color: "#668ac4"
  });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.data.error.code, "revision_conflict");

  const ready = await post(`/api/rooms/${code}/ready`, { token: guest.token, baseRevision: revision, ready: true });
  const invalidInitialState = makeState(ready.data.room.players);
  invalidInitialState.phase = "acting";
  const invalidStartState = await post(`/api/rooms/${code}/start`, {
    token: host.token,
    baseRevision: ready.data.room.revision,
    state: invalidInitialState
  });
  assert.equal(invalidStartState.response.status, 400);
  assert.equal(invalidStartState.data.error.code, "invalid_state");
  const started = await post(`/api/rooms/${code}/start`, {
    token: host.token,
    baseRevision: ready.data.room.revision,
    state: makeState(ready.data.room.players)
  });
  const missingStateRevision = await post(`/api/rooms/${code}/state`, {
    token: host.token,
    state: makeState(started.data.room.players)
  });
  assert.equal(missingStateRevision.response.status, 400);
  assert.equal(missingStateRevision.data.error.code, "invalid_revision");

  const endedState = makeState(started.data.room.players);
  endedState.phase = "ended";
  endedState.result = makeResult();
  const ended = await post(`/api/rooms/${code}/state`, {
    token: host.token,
    baseRevision: started.data.room.revision,
    state: endedState
  });
  const missingRestartRevision = await post(`/api/rooms/${code}/restart`, { token: host.token });
  assert.equal(missingRestartRevision.response.status, 400);
  assert.equal(missingRestartRevision.data.error.code, "invalid_revision");

  const left = await post(`/api/rooms/${code}/leave`, { token: guest.token });
  assert.equal(left.response.status, 200);
  assert.equal(ended.data.room.status, "ended");
});

test("rejects malformed boards, phases, players, and current turns", async () => {
  const game = await createStartedRoom(["校验房主", "校验玩家"]);
  const [host] = game.sessions;
  const revision = game.snapshot.room.revision;
  const validState = game.snapshot.state;
  const invalidStates = [];

  const invalidTurnIndex = clone(validState);
  invalidTurnIndex.turnIndex = 99;
  invalidStates.push(invalidTurnIndex);

  const invalidPhase = clone(validState);
  invalidPhase.phase = "teleporting";
  invalidStates.push(invalidPhase);

  const nullBoardRoom = clone(validState);
  nullBoardRoom.board[3] = null;
  invalidStates.push(nullBoardRoom);

  const searchableCorridor = clone(validState);
  searchableCorridor.board[0].category = "effect";
  searchableCorridor.board[0].id = "corridor-1-1";
  searchableCorridor.board[0].searchable = true;
  invalidStates.push(searchableCorridor);

  const uppercaseSearchableCorridor = clone(validState);
  uppercaseSearchableCorridor.board[0].category = "effect";
  uppercaseSearchableCorridor.board[0].id = "Corridor-1-1";
  uppercaseSearchableCorridor.board[0].searchable = true;
  invalidStates.push(uppercaseSearchableCorridor);

  const missingExit = clone(validState);
  missingExit.board[24].category = "effect";
  invalidStates.push(missingExit);

  const invalidVoid = clone(validState);
  invalidVoid.board[3].id = "void";
  invalidVoid.board[3].category = "void";
  invalidVoid.board[3].revealed = true;
  invalidVoid.board[3].oriented = true;
  invalidVoid.board[3].searchable = false;
  invalidVoid.board[3].baseDoors = [0, 0, 1, 0];
  invalidStates.push(invalidVoid);

  const duplicatePlayers = clone(validState);
  duplicatePlayers.players[1].id = duplicatePlayers.players[0].id;
  invalidStates.push(duplicatePlayers);

  const inactiveCurrentPlayer = clone(validState);
  inactiveCurrentPlayer.players[0].alive = false;
  inactiveCurrentPlayer.players[0].position = null;
  inactiveCurrentPlayer.phase = "acting";
  invalidStates.push(inactiveCurrentPlayer);

  const forgedRoundEnd = clone(validState);
  forgedRoundEnd.phase = "dead";
  forgedRoundEnd.roundEndPending = true;
  invalidStates.push(forgedRoundEnd);

  const nullDice = clone(validState);
  nullDice.dice = null;
  invalidStates.push(nullDice);

  const invalidDie = clone(validState);
  invalidDie.dice = [{ face: "teleport", used: false, selected: false, fromBlank: false }];
  invalidStates.push(invalidDie);

  const actingWithResult = clone(validState);
  actingWithResult.phase = "acting";
  actingWithResult.result = makeResult();
  invalidStates.push(actingWithResult);

  const endedWithoutResult = clone(validState);
  endedWithoutResult.phase = "ended";
  invalidStates.push(endedWithoutResult);

  const invalidForcedQueue = clone(validState);
  invalidForcedQueue.forcedQueue = [{ type: "cellar", playerId: "missing", sourceIndex: 3 }];
  invalidStates.push(invalidForcedQueue);

  const invalidLogs = clone(validState);
  invalidLogs.logs = [null];
  invalidStates.push(invalidLogs);

  const unknownItem = clone(validState);
  unknownItem.players[0].inventory = ["unknown-item"];
  invalidStates.push(unknownItem);

  const duplicatedItem = clone(validState);
  duplicatedItem.itemDeck[1] = duplicatedItem.itemDeck[0];
  invalidStates.push(duplicatedItem);

  const missingItem = clone(validState);
  missingItem.itemDeck.pop();
  invalidStates.push(missingItem);

  for (const state of invalidStates) {
    const result = await post(`/api/rooms/${game.code}/state`, {
      token: host.token,
      baseRevision: revision,
      state
    });
    assert.equal(result.response.status, 400);
    assert.equal(result.data.error.code, "invalid_state");
  }
});

test("rejects oversized item inventories and completes leave for legacy oversized state", async () => {
  const game = await createStartedRoom(["道具房主", "道具玩家"]);
  const [host, guest] = game.sessions;
  const room = rooms.get(game.code);
  const revision = room.revision;
  const oversizedInventory = Array(150000).fill("key");
  const oversizedState = clone(game.snapshot.state);
  oversizedState.players[0].inventory = oversizedInventory;

  const rejected = await post(`/api/rooms/${game.code}/state`, {
    token: host.token,
    baseRevision: revision,
    state: oversizedState
  });
  assert.equal(rejected.response.status, 400);
  assert.equal(rejected.data.error.code, "invalid_state");
  assert.equal(room.revision, revision);
  assert.equal(room.tokens.has(host.token), true);
  assert.equal(room.players[0].leftAt, null);

  room.state.itemDeck = [];
  room.state.itemDiscard = [];
  room.state.players[0].inventory = oversizedInventory;
  const left = await post(`/api/rooms/${game.code}/leave`, { token: host.token });
  assert.equal(left.response.status, 200);
  assert.equal(room.revision, revision + 1);
  assert.equal(room.tokens.has(host.token), false);
  assert.ok(room.players[0].leftAt);
  assert.equal(room.hostPlayerId, guest.playerId);
  assert.deepEqual(room.state.turnOrder, [guest.playerId]);
  assert.equal(room.state.itemDeck.length, oversizedInventory.length);
});

test("removes a departing current player and lets the next player continue", async () => {
  const game = await createStartedRoom();
  const [host, second, third] = game.sessions;
  assert.equal(game.snapshot.state.turnOrder[game.snapshot.state.turnIndex], host.playerId);

  const lockedState = clone(game.snapshot.state);
  lockedState.phase = "acting";
  lockedState.escapeLock = { playerId: host.playerId, expiresRound: 99 };
  lockedState.itemDeck = [];
  lockedState.itemDiscard = DIGITAL_ITEM_IDS.filter(itemId => itemId !== "key");
  lockedState.players[0].inventory = ["key"];
  lockedState.players[0].position = 6;
  lockedState.players[1].position = 5;
  lockedState.board[5].id = "cellar";
  lockedState.board[5].revealed = true;
  lockedState.board[6].id = "basement";
  lockedState.board[6].searchable = true;
  lockedState.board[6].revealed = true;
  lockedState.board[6].oriented = true;
  lockedState.board[6].rotation = 2;
  lockedState.forced = { type: "cellar", playerId: host.playerId, sourceIndex: 12 };
  lockedState.forcedQueue = [
    { type: "cellar", playerId: host.playerId, sourceIndex: 12 },
    { type: "cellar", playerId: second.playerId, sourceIndex: 5 }
  ];
  const locked = await post(`/api/rooms/${game.code}/state`, {
    token: host.token,
    baseRevision: game.snapshot.room.revision,
    state: lockedState
  });
  assert.equal(locked.response.status, 200);

  const left = await post(`/api/rooms/${game.code}/leave`, { token: host.token });
  assert.equal(left.response.status, 200);

  const snapshotResponse = await fetch(`${baseUrl}/api/rooms/${game.code}/snapshot?token=${encodeURIComponent(second.token)}`);
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.room.hostPlayerId, second.playerId);
  assert.equal(snapshot.room.players.find(player => player.id === host.playerId).connected, false);
  assert.equal(snapshot.state.players.find(player => player.id === host.playerId).alive, false);
  assert.equal(snapshot.state.players.find(player => player.id === host.playerId).position, null);
  assert.equal(snapshot.state.players.find(player => player.id === host.playerId).identityPublic, true);
  assert.deepEqual(snapshot.state.players.find(player => player.id === host.playerId).inventory, []);
  assert.deepEqual(snapshot.state.itemDeck, ["key"]);
  assert.deepEqual(snapshot.state.turnOrder, [second.playerId, third.playerId]);
  assert.equal(snapshot.state.turnOrder[snapshot.state.turnIndex], second.playerId);
  assert.equal(snapshot.state.phase, "handoff");
  assert.equal(snapshot.state.escapeLock, null);
  assert.deepEqual(snapshot.state.forced, { type: "cellar", playerId: second.playerId, sourceIndex: 5 });
  assert.deepEqual(snapshot.state.forcedQueue, []);
  assert.equal(snapshot.state.board[6].revealed, false);
  assert.equal(snapshot.state.board[6].oriented, false);
  assert.equal(snapshot.state.board[6].rotation, 0);

  const resurrectedState = clone(snapshot.state);
  const departedPlayer = resurrectedState.players.find(player => player.id === host.playerId);
  departedPlayer.alive = true;
  departedPlayer.position = 12;
  resurrectedState.turnOrder.unshift(host.playerId);
  resurrectedState.turnIndex = 0;
  const resurrected = await post(`/api/rooms/${game.code}/state`, {
    token: second.token,
    baseRevision: snapshot.room.revision,
    state: resurrectedState
  });
  assert.equal(resurrected.response.status, 400);
  assert.equal(resurrected.data.error.code, "invalid_state");

  const continuedState = clone(snapshot.state);
  continuedState.phase = "awaitingRoll";
  const continued = await post(`/api/rooms/${game.code}/state`, {
    token: second.token,
    baseRevision: snapshot.room.revision,
    state: continuedState
  });
  assert.equal(continued.response.status, 200);
  assert.equal(continued.data.state.turnOrder[continued.data.state.turnIndex], second.playerId);
});

test("preserves the current player when an earlier player in the turn order leaves", async () => {
  const game = await createStartedRoom(["偏移房主", "偏移玩家二", "偏移玩家三"]);
  const [host, second, third] = game.sessions;
  const advancedState = clone(game.snapshot.state);
  advancedState.turnIndex = 2;
  advancedState.phase = "acting";
  const advanced = await post(`/api/rooms/${game.code}/state`, {
    token: host.token,
    baseRevision: game.snapshot.room.revision,
    state: advancedState
  });
  assert.equal(advanced.response.status, 200);

  const left = await post(`/api/rooms/${game.code}/leave`, { token: second.token });
  assert.equal(left.response.status, 200);
  const snapshot = await fetch(
    `${baseUrl}/api/rooms/${game.code}/snapshot?token=${encodeURIComponent(third.token)}`
  ).then(response => response.json());
  assert.deepEqual(snapshot.state.turnOrder, [host.playerId, third.playerId]);
  assert.equal(snapshot.state.turnIndex, 1);
  assert.equal(snapshot.state.turnOrder[snapshot.state.turnIndex], third.playerId);
  assert.equal(snapshot.state.phase, "acting");

  const continued = await post(`/api/rooms/${game.code}/state`, {
    token: third.token,
    baseRevision: snapshot.room.revision,
    state: snapshot.state
  });
  assert.equal(continued.response.status, 200);
});

test("marks the round for completion when its last current player leaves", async () => {
  const game = await createStartedRoom(["收尾房主", "收尾玩家二", "收尾玩家三"]);
  const [host, second, third] = game.sessions;
  const lastPlayerState = clone(game.snapshot.state);
  lastPlayerState.turnIndex = 2;
  lastPlayerState.phase = "acting";
  const advanced = await post(`/api/rooms/${game.code}/state`, {
    token: host.token,
    baseRevision: game.snapshot.room.revision,
    state: lastPlayerState
  });
  assert.equal(advanced.response.status, 200);

  const left = await post(`/api/rooms/${game.code}/leave`, { token: third.token });
  assert.equal(left.response.status, 200);
  const snapshot = await fetch(
    `${baseUrl}/api/rooms/${game.code}/snapshot?token=${encodeURIComponent(second.token)}`
  ).then(response => response.json());
  assert.deepEqual(snapshot.state.turnOrder, [host.playerId, second.playerId]);
  assert.equal(snapshot.state.turnIndex, 1);
  assert.equal(snapshot.state.turnOrder[snapshot.state.turnIndex], second.playerId);
  assert.equal(snapshot.state.phase, "dead");
  assert.equal(snapshot.state.roundEndPending, true);

  const pendingWithDice = clone(snapshot.state);
  pendingWithDice.dice = [{ face: "move", used: false, selected: false, fromBlank: false }];
  const invalidPendingDice = await post(`/api/rooms/${game.code}/state`, {
    token: second.token,
    baseRevision: snapshot.room.revision,
    state: pendingWithDice
  });
  assert.equal(invalidPendingDice.response.status, 400);
  assert.equal(invalidPendingDice.data.error.code, "invalid_state");

  const pendingWithTurnConfig = clone(snapshot.state);
  pendingWithTurnConfig.turnConfig = { maxRerolls: 1, diceCount: 3, duplicateDeath: false };
  const invalidPendingTurnConfig = await post(`/api/rooms/${game.code}/state`, {
    token: second.token,
    baseRevision: snapshot.room.revision,
    state: pendingWithTurnConfig
  });
  assert.equal(invalidPendingTurnConfig.response.status, 400);
  assert.equal(invalidPendingTurnConfig.data.error.code, "invalid_state");

  const reorderedPending = clone(snapshot.state);
  reorderedPending.turnOrder.reverse();
  reorderedPending.turnIndex = reorderedPending.turnOrder.indexOf(second.playerId);
  const invalidReorderedPending = await post(`/api/rooms/${game.code}/state`, {
    token: second.token,
    baseRevision: snapshot.room.revision,
    state: reorderedPending
  });
  assert.equal(invalidReorderedPending.response.status, 400);
  assert.equal(invalidReorderedPending.data.error.code, "invalid_state");

  const incompleteRoundState = clone(snapshot.state);
  incompleteRoundState.turnIndex = 0;
  incompleteRoundState.phase = "handoff";
  incompleteRoundState.roundEndPending = false;
  const incompleteRound = await post(`/api/rooms/${game.code}/state`, {
    token: second.token,
    baseRevision: snapshot.room.revision,
    state: incompleteRoundState
  });
  assert.equal(incompleteRound.response.status, 400);
  assert.equal(incompleteRound.data.error.code, "invalid_state");

  const nextRoundState = clone(snapshot.state);
  nextRoundState.turnIndex = 0;
  nextRoundState.phase = "handoff";
  nextRoundState.roundEndPending = false;
  nextRoundState.roundNumber++;
  nextRoundState.roundsLeft--;
  const completedRound = await post(`/api/rooms/${game.code}/state`, {
    token: second.token,
    baseRevision: snapshot.room.revision,
    state: nextRoundState
  });
  assert.equal(completedRound.response.status, 200);
  assert.equal(completedRound.data.state.roundEndPending, false);
});

test("settles team elimination immediately when the last teammate leaves", async () => {
  const game = await createStartedRoom(["A队一", "A队二", "B队一", "B队二"], "team");
  const [host, departing, firstWinner, secondWinner] = game.sessions;
  const state = clone(game.snapshot.state);
  state.players[0].alive = false;
  state.players[0].position = null;
  state.turnOrder = [departing.playerId, firstWinner.playerId, secondWinner.playerId];
  state.turnIndex = 0;
  state.phase = "acting";
  const prepared = await post(`/api/rooms/${game.code}/state`, {
    token: host.token,
    baseRevision: game.snapshot.room.revision,
    state
  });
  assert.equal(prepared.response.status, 200);

  const left = await post(`/api/rooms/${game.code}/leave`, { token: departing.token });
  assert.equal(left.response.status, 200);
  const snapshot = await fetch(
    `${baseUrl}/api/rooms/${game.code}/snapshot?token=${encodeURIComponent(firstWinner.token)}`
  ).then(response => response.json());
  assert.equal(snapshot.room.status, "ended");
  assert.equal(snapshot.state.phase, "ended");
  assert.equal(snapshot.state.result.title, "B 组获胜");
  assert.equal(snapshot.state.result.text, "A 组全员死亡。");
  assert.deepEqual(snapshot.state.result.winnerIds, [firstWinner.playerId, secondWinner.playerId]);
  assert.ok(snapshot.state.players.every(player => player.identityPublic));
});

test("settles both ghost-mode leave victory conditions immediately", async () => {
  const ghostLeftGame = await createStartedRoom(["内鬼", "逃脱者一", "逃脱者二"], "ghost");
  const [ghost, firstEscapee, secondEscapee] = ghostLeftGame.sessions;
  const ghostLeft = await post(`/api/rooms/${ghostLeftGame.code}/leave`, { token: ghost.token });
  assert.equal(ghostLeft.response.status, 200);
  const escapeeSnapshot = await fetch(
    `${baseUrl}/api/rooms/${ghostLeftGame.code}/snapshot?token=${encodeURIComponent(firstEscapee.token)}`
  ).then(response => response.json());
  assert.equal(escapeeSnapshot.room.status, "ended");
  assert.equal(escapeeSnapshot.state.result.title, "内鬼已死亡");
  assert.deepEqual(escapeeSnapshot.state.result.winnerIds, [firstEscapee.playerId, secondEscapee.playerId]);

  const escapeesLeftGame = await createStartedRoom(["留守内鬼", "离场者一", "离场者二"], "ghost");
  const [remainingGhost, , secondDeparted] = escapeesLeftGame.sessions;
  const oneDeadState = clone(escapeesLeftGame.snapshot.state);
  oneDeadState.players[1].alive = false;
  oneDeadState.players[1].position = null;
  oneDeadState.turnOrder = [remainingGhost.playerId, secondDeparted.playerId];
  oneDeadState.turnIndex = 1;
  oneDeadState.phase = "acting";
  const oneDead = await post(`/api/rooms/${escapeesLeftGame.code}/state`, {
    token: remainingGhost.token,
    baseRevision: escapeesLeftGame.snapshot.room.revision,
    state: oneDeadState
  });
  assert.equal(oneDead.response.status, 200);

  const secondLeft = await post(`/api/rooms/${escapeesLeftGame.code}/leave`, { token: secondDeparted.token });
  assert.equal(secondLeft.response.status, 200);
  const ghostSnapshot = await fetch(
    `${baseUrl}/api/rooms/${escapeesLeftGame.code}/snapshot?token=${encodeURIComponent(remainingGhost.token)}`
  ).then(response => response.json());
  assert.equal(ghostSnapshot.room.status, "ended");
  assert.equal(ghostSnapshot.state.result.title, "两名逃脱者死亡");
  assert.deepEqual(ghostSnapshot.state.result.winnerIds, [remainingGhost.playerId]);
});

test("uses the race result when no connected player can continue", async () => {
  const game = await createStartedRoom(["终局房主", "终局玩家"]);
  const [host, guest] = game.sessions;
  const guestLeft = await post(`/api/rooms/${game.code}/leave`, { token: guest.token });
  assert.equal(guestLeft.response.status, 200);
  const hostLeft = await post(`/api/rooms/${game.code}/leave`, { token: host.token });
  assert.equal(hostLeft.response.status, 200);

  const room = rooms.get(game.code);
  assert.equal(room.status, "ended");
  assert.equal(room.hostPlayerId, null);
  assert.equal(room.state.phase, "ended");
  assert.deepEqual(room.state.turnOrder, []);
  assert.equal(room.state.result.title, "没有赢家");
  assert.equal(room.state.result.text, "所有逃脱者都已死亡。");
});

test("uses the generic result when every classic player leaves", async () => {
  const game = await createStartedRoom(["经典房主", "经典玩家"], "classic");
  const [host, guest] = game.sessions;
  await post(`/api/rooms/${game.code}/leave`, { token: guest.token });
  await post(`/api/rooms/${game.code}/leave`, { token: host.token });
  const room = rooms.get(game.code);
  assert.equal(room.status, "ended");
  assert.equal(room.state.result.title, "没有可继续行动的玩家");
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
