"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const net = require("net");
const { spawn } = require("child_process");

const ROOT = __dirname;
const DEFAULT_PORT = 4173;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_PLAYERS = 6;
const ROOM_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const PLAYER_COLORS = ["#e45c55", "#61a9a2", "#e7b94e", "#668ac4", "#a37cba", "#82ad72"];
const MODE_COUNTS = {
  race: [2, 3, 4, 5, 6],
  classic: [2, 3, 4, 5, 6],
  team: [4, 6],
  ghost: [3, 4, 5, 6]
};
const GAME_PHASES = new Set(["handoff", "awaitingRoll", "acting", "dead", "skipped", "ended"]);
const ROOM_CATEGORIES = new Set(["lobby", "exit", "effect", "corridor", "void"]);
const DIE_FACES = new Set(["peek", "move", "search", "rotate", "push", "swap", "blank"]);
const DIGITAL_ITEM_IDS = new Set(["compass", "flashlight", "key", "crowbar", "rope", "ward", "radio"]);
const CLASSIC_ITEM_IDS = new Set([...DIGITAL_ITEM_IDS, "spray", "dagger", "escape-key", "bomb", "detector", "energy-drink", "door-lock"]);
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon"
};
const PUBLIC_FILES = new Set(["index.html", "styles.css", "game-data.js", "app.js"]);
const rooms = new Map();

function createEscapeServer() {
  return http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        await handleApi(request, response, url);
        return;
      }
      await serveStatic(request, response, url.pathname);
    } catch (error) {
      if (!response.headersSent) {
        sendError(
          response,
          error.status || 500,
          error.code || "server_error",
          error.status ? error.message : "服务器处理请求时出错。",
          error.status ? null : error
        );
      }
      else response.end();
    }
  });
}

async function handleApi(request, response, url) {
  const method = request.method || "GET";
  if (method === "GET" && url.pathname === "/api/server") {
    const address = request.socket.localPort || DEFAULT_PORT;
    sendJson(response, 200, {
      ok: true,
      name: os.hostname(),
      port: address,
      addresses: lanAddresses(address)
    });
    return;
  }

  if (method === "POST" && url.pathname === "/api/rooms") {
    const body = await readJson(request);
    const config = normalizeConfig(body);
    const code = createRoomCode();
    const room = {
      code,
      status: "lobby",
      config,
      hostPlayerId: null,
      players: [],
      tokens: new Map(),
      state: null,
      revision: 0,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    const session = addPlayer(room, body);
    room.hostPlayerId = session.playerId;
    touchRoom(room);
    rooms.set(code, room);
    sendJson(response, 201, { session, snapshot: makeSnapshot(room) });
    return;
  }

  const match = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{4,8})\/(join|snapshot|profile|config|ready|start|state|restart|leave)$/i);
  if (!match) {
    sendError(response, 404, "not_found", "接口不存在。");
    return;
  }

  const code = match[1].toUpperCase();
  const action = match[2].toLowerCase();
  const room = rooms.get(code);
  if (!room) {
    sendError(response, 404, "room_not_found", "没有找到这个房间，可能已经关闭。");
    return;
  }

  if (method === "POST" && action === "join") {
    const body = await readJson(request);
    if (rooms.get(code) !== room) return sendError(response, 404, "room_not_found", "没有找到这个房间，可能已经关闭。");
    if (room.status !== "lobby") return sendError(response, 409, "already_started", "这局游戏已经开始。");
    if (room.players.length >= MAX_PLAYERS) return sendError(response, 409, "room_full", "房间已经满员。");
    const session = addPlayer(room, body);
    touchRoom(room);
    sendJson(response, 200, { session, snapshot: makeSnapshot(room) });
    return;
  }

  if (method === "GET" && action === "snapshot") {
    const auth = authenticate(room, url.searchParams.get("token"));
    if (!auth) return sendError(response, 401, "invalid_session", "联机会话已失效，请重新加入。");
    markSeen(auth);
    sendJson(response, 200, makeSnapshot(room));
    return;
  }

  if (method !== "POST") {
    sendError(response, 405, "method_not_allowed", "请求方式不支持。");
    return;
  }

  const body = await readJson(request);
  const player = authenticate(room, body.token);
  if (!player) return sendError(response, 401, "invalid_session", "联机会话已失效，请重新加入。");
  markSeen(player);

  if (action !== "leave" && !requireMatchingRevision(response, body.baseRevision, room)) return;

  if (action === "profile") {
    if (room.status !== "lobby") return sendError(response, 409, "already_started", "开局后不能修改用户资料。");
    player.name = uniqueName(body.name, room.players.filter(candidate => candidate.id !== player.id));
    player.color = allocateColor(body.color, room.players.filter(candidate => candidate.id !== player.id));
    player.ready = false;
    touchRoom(room);
    sendJson(response, 200, makeSnapshot(room));
    return;
  }

  if (action === "config") {
    if (room.status !== "lobby") return sendError(response, 409, "already_started", "游戏已经开始。");
    if (player.id !== room.hostPlayerId) return sendError(response, 403, "host_only", "只有房主可以修改游戏配置。");
    const config = normalizeConfig(body);
    room.config = config;
    room.players.forEach(candidate => { candidate.ready = false; });
    touchRoom(room);
    sendJson(response, 200, makeSnapshot(room));
    return;
  }

  if (action === "ready") {
    if (room.status !== "lobby") return sendError(response, 409, "already_started", "游戏已经开始。");
    if (player.id === room.hostPlayerId) return sendError(response, 409, "host_does_not_ready", "房主无需准备，直接开始游戏即可。");
    if (typeof body.ready !== "boolean") return sendError(response, 400, "invalid_ready", "准备状态必须是布尔值。");
    player.ready = body.ready;
    touchRoom(room);
    sendJson(response, 200, makeSnapshot(room));
    return;
  }

  if (action === "start") {
    if (room.status !== "lobby") return sendError(response, 409, "already_started", "游戏已经开始。");
    if (player.id !== room.hostPlayerId) return sendError(response, 403, "host_only", "只有房主可以开始游戏。");
    if (!MODE_COUNTS[room.config.mode].includes(room.players.length)) {
      return sendError(response, 409, "invalid_player_count", `当前模式不支持 ${room.players.length} 名玩家开局。`);
    }
    if (!room.players.every(candidate => candidate.id === room.hostPlayerId || candidate.ready)) {
      return sendError(response, 409, "not_ready", "还有非房主玩家没有准备。");
    }
    validateGameState(body.state, room, null);
    room.state = cloneJson(body.state);
    room.status = "playing";
    touchRoom(room);
    sendJson(response, 200, makeSnapshot(room));
    return;
  }

  if (action === "state") {
    if (room.status !== "playing") return sendError(response, 409, "not_playing", "房间还没有开始游戏。");
    const currentId = room.state?.turnOrder?.[room.state.turnIndex];
    if (player.id !== currentId) return sendError(response, 403, "not_your_turn", "现在不是你的回合。");
    validateGameState(body.state, room, room.state);
    room.state = cloneJson(body.state);
    if (room.state.phase === "ended") room.status = "ended";
    touchRoom(room);
    sendJson(response, 200, makeSnapshot(room));
    return;
  }

  if (action === "restart") {
    if (room.status !== "ended") return sendError(response, 409, "not_ended", "只能在对局结束后返回大厅。");
    if (player.id !== room.hostPlayerId) return sendError(response, 403, "host_only", "只有房主可以带领玩家返回大厅。");
    room.players = room.players.filter(candidate => !candidate.leftAt);
    room.players.forEach(candidate => { candidate.ready = false; });
    room.state = null;
    room.status = "lobby";
    ensureRoomHost(room);
    touchRoom(room);
    sendJson(response, 200, makeSnapshot(room));
    return;
  }

  if (action === "leave") {
    leaveRoom(room, player);
    sendJson(response, 200, { ok: true });
    return;
  }

  sendError(response, 404, "not_found", "接口不存在。");
}

function normalizeConfig(input) {
  if (typeof input.mode !== "string") throw httpError(400, "invalid_mode", "请选择有效的游戏模式。");
  const mode = input.mode;
  if (!MODE_COUNTS[mode]) throw httpError(400, "invalid_mode", "请选择有效的游戏模式。");
  return { mode };
}

function normalizeName(value) {
  const name = String(value || "").trim().replace(/\s+/g, " ").slice(0, 12);
  if (!name) throw httpError(400, "invalid_name", "用户名不能为空。");
  return name;
}

function normalizeColor(value) {
  const color = String(value || "").trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(color) ? color : null;
}

function allocateColor(requested, players) {
  const used = new Set(players.map(player => player.color.toLowerCase()));
  const preferred = normalizeColor(requested);
  if (preferred && !used.has(preferred)) return preferred;
  return PLAYER_COLORS.find(color => !used.has(color.toLowerCase())) || preferred || PLAYER_COLORS[players.length % PLAYER_COLORS.length];
}

function addPlayer(room, input) {
  const name = uniqueName(input.name, room.players);
  const slot = Array.from({ length: MAX_PLAYERS }, (_, index) => index + 1)
    .find(index => !room.players.some(player => player.id === `p${index}`));
  if (!slot) throw httpError(409, "room_full", "房间已经满员。");
  const id = `p${slot}`;
  const token = crypto.randomBytes(24).toString("base64url");
  const now = Date.now();
  room.players.push({
    id,
    name,
    color: allocateColor(input.color, room.players),
    ready: false,
    joinedAt: now,
    lastSeen: now,
    leftAt: null
  });
  room.players.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
  room.tokens.set(token, id);
  return { roomCode: room.code, playerId: id, token };
}

function uniqueName(value, players) {
  const name = normalizeName(value);
  if (players.some(player => player.name.toLocaleLowerCase("zh-CN") === name.toLocaleLowerCase("zh-CN"))) {
    throw httpError(409, "name_taken", "房间里已经有人使用这个用户名。");
  }
  return name;
}

function authenticate(room, token) {
  if (!token || !room.tokens.has(token)) return null;
  return room.players.find(player => player.id === room.tokens.get(token)) || null;
}

function markSeen(player) {
  player.lastSeen = Date.now();
  player.leftAt = null;
}

function touchRoom(room) {
  room.revision++;
  room.updatedAt = Date.now();
}

function requireMatchingRevision(response, revision, room) {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    sendError(response, 400, "invalid_revision", "请求必须包含有效的房间版本号。");
    return false;
  }
  if (revision !== room.revision) {
    sendJson(response, 409, {
      error: { code: "revision_conflict", message: "房间已有更新，已返回最新状态。" },
      snapshot: makeSnapshot(room)
    });
    return false;
  }
  return true;
}

function leaveRoom(room, player) {
  for (const [token, playerId] of room.tokens) {
    if (playerId === player.id) room.tokens.delete(token);
  }
  if (room.status === "lobby") {
    room.players = room.players.filter(candidate => candidate.id !== player.id);
  } else {
    player.leftAt = Date.now();
    player.lastSeen = 0;
    if (room.status === "playing") removePlayerFromGame(room, player.id);
  }
  if (room.hostPlayerId === player.id) ensureRoomHost(room, player.id);
  if (room.status === "lobby" && room.players.length === 0) rooms.delete(room.code);
  else touchRoom(room);
}

function removePlayerFromGame(room, playerId) {
  const state = room.state;
  if (!state || !Array.isArray(state.players) || !Array.isArray(state.turnOrder)) return;

  const leavingPlayer = state.players.find(candidate => candidate?.id === playerId);
  const previousPosition = leavingPlayer?.position;
  if (leavingPlayer) {
    if (!leavingPlayer.escaped) leavingPlayer.alive = false;
    leavingPlayer.position = null;
    leavingPlayer.identityPublic = true;
    if (Array.isArray(leavingPlayer.inventory)) {
      if (Array.isArray(state.itemDeck) && leavingPlayer.inventory.length) {
        state.itemDeck = state.itemDeck.concat(leavingPlayer.inventory);
        if (state.itemDeck.length <= CLASSIC_ITEM_IDS.size) shuffleInPlace(state.itemDeck);
      }
      leavingPlayer.inventory = [];
    }
  }
  if (state.escapeLock?.playerId === playerId) state.escapeLock = null;
  cleanupVacatedBasement(state, previousPosition);

  const previousOrder = state.turnOrder;
  const previousIndex = Number.isInteger(state.turnIndex) ? state.turnIndex : 0;
  const previousCurrentId = previousOrder[previousIndex];
  const statePlayers = new Map(state.players.map(candidate => [candidate?.id, candidate]));
  const connectedIds = new Set(room.players.filter(candidate => !candidate.leftAt).map(candidate => candidate.id));
  removeDepartingForcedEntries(state, playerId, statePlayers, connectedIds);
  const nextOrder = previousOrder.filter(id => {
    const candidate = statePlayers.get(id);
    return connectedIds.has(id) && candidate?.alive !== false && !candidate?.escaped;
  });
  state.turnOrder = nextOrder;

  const preservedIndex = nextOrder.indexOf(previousCurrentId);
  const nextId = previousOrder.slice(previousIndex + 1).find(id => nextOrder.includes(id));
  state.turnIndex = preservedIndex >= 0 ? preservedIndex : nextId ? nextOrder.indexOf(nextId) : Math.max(0, nextOrder.length - 1);

  const result = evaluateGameResult(state);
  if (result) {
    endRoom(room, state, result);
    return;
  }

  if (!nextOrder.length) {
    endRoom(room, state, {
      symbol: "0",
      eyebrow: "对局结束",
      title: "没有可继续行动的玩家",
      text: "所有仍可行动的玩家都已离开房间。",
      winnerIds: []
    });
    return;
  }

  if (preservedIndex < 0) {
    if (nextId) {
      state.phase = "handoff";
      state.roundEndPending = false;
    } else {
      state.turnIndex = nextOrder.length - 1;
      state.phase = "dead";
      state.roundEndPending = true;
    }
    state.dice = [];
    state.rerollsUsed = 0;
    state.turnConfig = null;
    state.actionsPerformed = 0;
    state.turnStartedOnExit = false;
    state.isExtraAction = false;
  }
  state.updatedAt = Date.now();
}

function cleanupVacatedBasement(state, position) {
  const basement = state.board?.[position];
  if (basement?.id !== "basement") return;
  const occupied = state.players.some(player => player?.alive && !player.escaped && player.position === position);
  if (!occupied) {
    basement.revealed = false;
    basement.oriented = false;
    basement.rotation = 0;
  }
}

function evaluateGameResult(state) {
  if (state.result) return state.result;
  if (state.mode === "race" && state.players.every(player => !player.alive || player.escaped)) {
    return { symbol: "0", eyebrow: "全员离场", title: "没有赢家", text: "所有逃脱者都已死亡。", winnerIds: [] };
  }
  if (state.mode === "team") {
    const teamPlayers = team => state.players.filter(player => player.identity?.team === team);
    const aPlayers = teamPlayers("A");
    const bPlayers = teamPlayers("B");
    const aEliminated = aPlayers.every(player => !player.alive);
    const bEliminated = bPlayers.every(player => !player.alive);
    if (aEliminated && bEliminated) {
      return { symbol: "0", eyebrow: "全员死亡", title: "没有赢家", text: "A、B 两组均无人存活。", winnerIds: [] };
    }
    for (const [team, members, other, opponents] of [["A", aPlayers, "B", bPlayers], ["B", bPlayers, "A", aPlayers]]) {
      if (members.every(player => !player.alive)) {
        return { symbol: "⌁", eyebrow: "团队胜利", title: `${other} 组获胜`, text: `${team} 组全员死亡。`, winnerIds: opponents.map(player => player.id) };
      }
    }
    for (const [team, members] of [["A", aPlayers], ["B", bPlayers]]) {
      const noDeaths = members.every(player => player.alive);
      if (noDeaths && members.every(player => state.board[player.position]?.id === "exit")) {
        members.forEach(player => {
          player.escaped = true;
          player.position = null;
          player.identityPublic = true;
        });
        return { symbol: "⌁", eyebrow: "团队逃脱", title: `${team} 组获胜`, text: `${team} 组全员平安抵达出口。`, winnerIds: members.map(player => player.id) };
      }
    }
  }
  if (state.mode === "ghost") {
    const ghost = state.players.find(player => player.identity?.role === "ghost");
    const escapees = state.players.filter(player => player.identity?.role === "escapee");
    if (ghost && !ghost.alive) {
      return { symbol: "↗", eyebrow: "逃脱阵营胜利", title: "内鬼已死亡", text: "内鬼无法再阻止逃脱。", winnerIds: escapees.map(player => player.id) };
    }
    if (escapees.filter(player => !player.alive).length >= 2) {
      return { symbol: "◒", eyebrow: "内鬼胜利", title: "两名逃脱者死亡", text: "逃脱阵营伤亡过重，内鬼完成了目标。", winnerIds: ghost ? [ghost.id] : [] };
    }
    const livingEscapees = escapees.filter(player => player.alive);
    if (livingEscapees.length && livingEscapees.every(player => player.escaped)) {
      return { symbol: "↗", eyebrow: "逃脱阵营胜利", title: "存活成员全部逃脱", text: "内鬼没能阻止逃脱者离开。", winnerIds: escapees.map(player => player.id) };
    }
  }
  return null;
}

function endRoom(room, state, result) {
  state.result = result;
  state.phase = "ended";
  state.roundEndPending = false;
  state.forced = null;
  state.forcedQueue = [];
  state.players.forEach(player => { player.identityPublic = true; });
  state.updatedAt = Date.now();
  room.status = "ended";
}

function removeDepartingForcedEntries(state, playerId, statePlayers, connectedIds) {
  if (state.forced?.playerId === playerId) state.forced = null;
  state.forcedQueue = Array.isArray(state.forcedQueue)
    ? state.forcedQueue.filter(entry => entry?.playerId !== playerId)
    : [];
  while (!state.forced && state.forcedQueue.length) {
    const next = state.forcedQueue.shift();
    const forcedPlayer = statePlayers.get(next?.playerId);
    const sourceRoom = state.board?.[next?.sourceIndex];
    const hasTarget = state.board?.some((boardRoom, index) => !boardRoom?.revealed && index !== next?.sourceIndex);
    if (next?.type === "cellar" && connectedIds.has(next.playerId) && forcedPlayer?.alive !== false &&
        !forcedPlayer?.escaped && forcedPlayer?.position === next.sourceIndex && sourceRoom?.id === "cellar" && hasTarget) {
      state.forced = next;
    }
  }
}

function shuffleInPlace(values) {
  for (let index = values.length - 1; index > 0; index--) {
    const target = crypto.randomInt(index + 1);
    [values[index], values[target]] = [values[target], values[index]];
  }
}

function ensureRoomHost(room, excludedPlayerId = null) {
  const currentHost = room.players.find(candidate => candidate.id === room.hostPlayerId &&
    candidate.id !== excludedPlayerId && !candidate.leftAt);
  if (currentHost) return currentHost;
  const nextHost = room.players
    .filter(candidate => candidate.id !== excludedPlayerId && !candidate.leftAt)
    .sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id))[0] || null;
  room.hostPlayerId = nextHost?.id || null;
  if (nextHost) nextHost.ready = false;
  return nextHost;
}

function validateGameState(value, room, previousState) {
  if (!isJsonObject(value)) throw httpError(400, "invalid_state", "游戏状态无效。");
  if (!Array.isArray(value.board) || value.board.length !== 25) throw httpError(400, "invalid_state", "棋盘状态无效。");
  if (!Array.isArray(value.players) || value.players.length !== room.players.length) throw httpError(400, "invalid_state", "玩家状态无效。");
  if (value.mode !== room.config.mode) throw httpError(400, "invalid_state", "游戏模式与房间配置不一致。");
  if (!GAME_PHASES.has(value.phase)) throw httpError(400, "invalid_state", "游戏阶段无效。");
  if (typeof value.roundEndPending !== "boolean" || !Number.isSafeInteger(value.roundNumber) || value.roundNumber < 1 ||
      !Number.isSafeInteger(value.roundsLeft) || value.roundsLeft < 0) {
    throw httpError(400, "invalid_state", "回合计数状态无效。");
  }
  if (!previousState && (value.roundEndPending || value.phase !== "handoff")) {
    throw httpError(400, "invalid_state", "新对局必须从回合交接阶段开始。");
  }
  if (!Array.isArray(value.dice) || value.dice.some(die => !isJsonObject(die) || !DIE_FACES.has(die.face) ||
      typeof die.used !== "boolean" || typeof die.selected !== "boolean" || typeof die.fromBlank !== "boolean")) {
    throw httpError(400, "invalid_state", "骰子状态无效。");
  }
  if (value.roundEndPending && (value.phase !== "dead" || value.dice.length !== 0 || value.turnConfig !== null)) {
    throw httpError(400, "invalid_state", "轮末结算状态无效。");
  }
  const allowedItemIds = value.mode === "classic" ? CLASSIC_ITEM_IDS : DIGITAL_ITEM_IDS;
  if (!Array.isArray(value.itemDeck) || value.itemDeck.length > allowedItemIds.size ||
      value.itemDeck.some(itemId => !allowedItemIds.has(itemId)) ||
      !Array.isArray(value.itemDiscard) || value.itemDiscard.length > allowedItemIds.size ||
      value.itemDiscard.some(itemId => !allowedItemIds.has(itemId))) {
    throw httpError(400, "invalid_state", "道具牌库状态无效。");
  }
  if (!Array.isArray(value.logs) || value.logs.some(entry => !isJsonObject(entry) ||
      !Number.isSafeInteger(entry.round) || entry.round < 1 || typeof entry.text !== "string")) {
    throw httpError(400, "invalid_state", "游戏日志状态无效。");
  }

  const roomUids = new Set();
  let lobbyCount = 0;
  let exitCount = 0;
  for (const boardRoom of value.board) {
    if (!isJsonObject(boardRoom) || typeof boardRoom.uid !== "string" || !boardRoom.uid ||
        typeof boardRoom.id !== "string" || !boardRoom.id || !ROOM_CATEGORIES.has(boardRoom.category) ||
        !Array.isArray(boardRoom.baseDoors) || boardRoom.baseDoors.length !== 4 ||
        boardRoom.baseDoors.some(door => door !== 0 && door !== 1) ||
        !Number.isInteger(boardRoom.rotation) || boardRoom.rotation < 0 || boardRoom.rotation > 3 ||
        typeof boardRoom.searchable !== "boolean" || typeof boardRoom.revealed !== "boolean" ||
        typeof boardRoom.oriented !== "boolean") {
      throw httpError(400, "invalid_state", "棋盘房间状态无效。");
    }
    if (roomUids.has(boardRoom.uid)) throw httpError(400, "invalid_state", "棋盘房间状态无效。");
    roomUids.add(boardRoom.uid);
    if (boardRoom.category === "lobby") lobbyCount++;
    if (boardRoom.category === "exit") exitCount++;
    const isCorridor = boardRoom.category === "corridor" || boardRoom.id.toLowerCase().startsWith("corridor-") ||
      (typeof boardRoom.art === "string" && boardRoom.art.toLowerCase().startsWith("corridor-"));
    if (isCorridor && boardRoom.searchable) {
      throw httpError(400, "invalid_state", "走廊不能设为可搜查。");
    }
    if (boardRoom.category === "void" && (!boardRoom.revealed || !boardRoom.oriented || boardRoom.searchable ||
        boardRoom.baseDoors.some(door => door !== 0))) {
      throw httpError(400, "invalid_state", "炸毁房间状态无效。");
    }
  }
  if (lobbyCount !== 1 || exitCount !== 1) throw httpError(400, "invalid_state", "棋盘必须包含唯一的正厅和出口。");

  const expectedIds = new Set(room.players.map(player => player.id));
  const departedIds = new Set(room.players.filter(player => player.leftAt).map(player => player.id));
  const roomPlayers = new Map(room.players.map(player => [player.id, player]));
  const expected = [...expectedIds].sort().join(",");
  const receivedIds = value.players.map(player => player?.id);
  const received = [...receivedIds].sort().join(",");
  if (value.players.some(gamePlayer => !isJsonObject(gamePlayer) || typeof gamePlayer.id !== "string" ||
      typeof gamePlayer.name !== "string" || typeof gamePlayer.color !== "string" ||
      typeof gamePlayer.alive !== "boolean" || typeof gamePlayer.escaped !== "boolean" ||
      typeof gamePlayer.identityPublic !== "boolean" || !isValidIdentity(gamePlayer.identity, value.mode) ||
      !Array.isArray(gamePlayer.inventory) || gamePlayer.inventory.length > allowedItemIds.size ||
      gamePlayer.inventory.some(itemId => !allowedItemIds.has(itemId)) ||
      (gamePlayer.position !== null && (!Number.isInteger(gamePlayer.position) || gamePlayer.position < 0 || gamePlayer.position >= value.board.length)) ||
      (gamePlayer.alive && !gamePlayer.escaped && gamePlayer.position === null) ||
      ((!gamePlayer.alive || gamePlayer.escaped) && gamePlayer.position !== null) ||
      roomPlayers.get(gamePlayer.id)?.name !== gamePlayer.name || roomPlayers.get(gamePlayer.id)?.color !== gamePlayer.color ||
      (departedIds.has(gamePlayer.id) && (gamePlayer.position !== null || (gamePlayer.alive && !gamePlayer.escaped)))) ||
      new Set(receivedIds).size !== receivedIds.length) {
    throw httpError(400, "invalid_state", "玩家状态无效。");
  }
  if (expected !== received) throw httpError(400, "invalid_state", "游戏玩家与房间成员不一致。");
  if (!hasValidIdentityDistribution(value.players, value.mode)) throw httpError(400, "invalid_state", "玩家身份状态无效。");
  if (!hasCompleteItemSet(value, allowedItemIds)) throw httpError(400, "invalid_state", "道具牌组状态无效。");
  const isValidForced = entry => isJsonObject(entry) && entry.type === "cellar" && expectedIds.has(entry.playerId) &&
    !departedIds.has(entry.playerId) && Number.isInteger(entry.sourceIndex) && entry.sourceIndex >= 0 && entry.sourceIndex < value.board.length;
  if ((value.forced !== null && !isValidForced(value.forced)) || !Array.isArray(value.forcedQueue) ||
      value.forcedQueue.some(entry => !isValidForced(entry))) {
    throw httpError(400, "invalid_state", "强制房间流程状态无效。");
  }
  if (value.phase === "ended") {
    if (!isValidResult(value.result, expectedIds)) throw httpError(400, "invalid_state", "游戏结算状态无效。");
  } else if (value.result !== null) {
    throw httpError(400, "invalid_state", "未结束的对局不能包含结算结果。");
  }
  if (!Array.isArray(value.turnOrder) || (value.phase !== "ended" && (!value.turnOrder.length ||
      !Number.isSafeInteger(value.turnIndex) || value.turnIndex < 0 || value.turnIndex >= value.turnOrder.length)) ||
      (value.phase === "ended" && value.turnOrder.length > 0 &&
        (!Number.isSafeInteger(value.turnIndex) || value.turnIndex < 0 || value.turnIndex >= value.turnOrder.length))) {
    throw httpError(400, "invalid_state", "当前回合无效。");
  }
  const turnIds = new Set(value.turnOrder);
  const activeIds = value.players
    .filter(player => player.alive && !player.escaped)
    .map(player => player.id);
  if (turnIds.size !== value.turnOrder.length || value.turnOrder.some(id => !expectedIds.has(id) || departedIds.has(id)) ||
      activeIds.some(id => !turnIds.has(id))) {
    throw httpError(400, "invalid_state", "回合顺序无效。");
  }
  const currentPlayer = value.players.find(gamePlayer => gamePlayer.id === value.turnOrder[value.turnIndex]);
  if (value.phase !== "ended" && (!currentPlayer || (value.phase !== "dead" && (!currentPlayer.alive || currentPlayer.escaped)))) {
    throw httpError(400, "invalid_state", "当前行动玩家无效。");
  }
  validateGameStateTransition(value, previousState);
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) > MAX_BODY_BYTES) throw httpError(413, "state_too_large", "游戏状态过大。");
}

function isValidIdentity(identity, mode) {
  if (!isJsonObject(identity) || typeof identity.label !== "string") return false;
  if (mode === "race" || mode === "classic") return identity.role === "escapee" && identity.team === null;
  if (mode === "team") return identity.role === "team" && (identity.team === "A" || identity.team === "B");
  return mode === "ghost" && (identity.role === "ghost" || identity.role === "escapee") && identity.team === null;
}

function hasValidIdentityDistribution(players, mode) {
  if (mode === "team") {
    return players.filter(player => player.identity.team === "A").length === players.length / 2 &&
      players.filter(player => player.identity.team === "B").length === players.length / 2;
  }
  if (mode === "ghost") return players.filter(player => player.identity.role === "ghost").length === 1;
  return true;
}

function hasCompleteItemSet(state, allowedItemIds) {
  const seen = new Set();
  const collections = [state.itemDeck, state.itemDiscard, ...state.players.map(player => player.inventory)];
  for (const collection of collections) {
    for (const itemId of collection) {
      if (seen.has(itemId)) return false;
      seen.add(itemId);
    }
  }
  return seen.size === allowedItemIds.size && [...allowedItemIds].every(itemId => seen.has(itemId));
}

function isValidResult(result, expectedIds) {
  if (!isJsonObject(result) || typeof result.symbol !== "string" || typeof result.eyebrow !== "string" ||
      typeof result.title !== "string" || typeof result.text !== "string" || !Array.isArray(result.winnerIds)) return false;
  const winnerIds = new Set(result.winnerIds);
  return winnerIds.size === result.winnerIds.length && result.winnerIds.every(id => expectedIds.has(id));
}

function validateGameStateTransition(value, previousState) {
  if (!previousState) return;
  const wasPending = previousState.roundEndPending === true;
  if (!wasPending && value.roundEndPending) {
    throw httpError(400, "invalid_state", "轮末结算只能由玩家离房触发。");
  }
  if (wasPending && value.roundEndPending) {
    const sameController = value.turnOrder[value.turnIndex] ===
      previousState.turnOrder?.[previousState.turnIndex];
    const sameTurnOrder = value.turnIndex === previousState.turnIndex &&
      value.turnOrder.length === previousState.turnOrder?.length &&
      value.turnOrder.every((playerId, index) => playerId === previousState.turnOrder[index]);
    if (value.phase !== "dead" || value.roundNumber !== previousState.roundNumber ||
        value.roundsLeft !== previousState.roundsLeft || !sameController || !sameTurnOrder) {
      throw httpError(400, "invalid_state", "轮末结算状态无效。");
    }
    return;
  }
  if (!wasPending) return;

  if (value.phase === "handoff") {
    const advancedRound = value.roundNumber === previousState.roundNumber + 1 &&
      value.roundsLeft === previousState.roundsLeft - 1 && value.turnIndex === 0;
    if (advancedRound) return;
  } else if (value.phase === "ended" && isJsonObject(value.result) && Array.isArray(value.result.winnerIds)) {
    const endedDuringEffects = value.roundNumber === previousState.roundNumber &&
      value.roundsLeft === previousState.roundsLeft;
    const endedAtTimeLimit = value.roundNumber === previousState.roundNumber && value.roundsLeft === 0 &&
      previousState.roundsLeft === 1;
    if (endedDuringEffects || endedAtTimeLimit) return;
  }
  throw httpError(400, "invalid_state", "轮末结算没有正确推进回合。");
}

function makeSnapshot(room) {
  const now = Date.now();
  return {
    room: {
      code: room.code,
      status: room.status,
      config: { ...room.config },
      capacity: MAX_PLAYERS,
      hostPlayerId: room.hostPlayerId,
      revision: room.revision,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
      players: room.players.map(player => ({
        id: player.id,
        name: player.name,
        color: player.color,
        ready: player.ready,
        connected: !player.leftAt && now - player.lastSeen < 10000
      }))
    },
    state: room.state ? cloneJson(room.state) : null,
    serverTime: now
  };
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw httpError(413, "body_too_large", "请求内容过大。");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!isJsonObject(value)) throw httpError(400, "invalid_body", "请求内容必须是 JSON 对象。");
    return value;
  } catch (_) {
    if (_?.status) throw _;
    throw httpError(400, "invalid_json", "请求内容不是有效的 JSON。");
  }
}

function isJsonObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

async function serveStatic(request, response, pathname) {
  if (request.method !== "GET" && request.method !== "HEAD") return sendError(response, 405, "method_not_allowed", "请求方式不支持。");
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch (_) { return sendError(response, 400, "bad_path", "地址无效。"); }
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const normalized = relative.replace(/\\/g, "/");
  if (!PUBLIC_FILES.has(normalized) && !normalized.startsWith("assets/")) return sendError(response, 404, "not_found", "文件不存在。");
  const filePath = path.resolve(ROOT, normalized);
  const assetsRoot = path.resolve(ROOT, "assets") + path.sep;
  if (filePath !== path.resolve(ROOT, "index.html") && filePath !== path.resolve(ROOT, "styles.css") &&
      filePath !== path.resolve(ROOT, "game-data.js") && filePath !== path.resolve(ROOT, "app.js") && !filePath.startsWith(assetsRoot)) {
    return sendError(response, 403, "forbidden", "不能访问这个文件。");
  }
  let stats;
  try { stats = await fs.promises.stat(filePath); }
  catch (_) { return sendError(response, 404, "not_found", "文件不存在。"); }
  if (!stats.isFile()) return sendError(response, 404, "not_found", "文件不存在。");
  response.writeHead(200, {
    "Content-Type": MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
    "Content-Length": stats.size,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  if (request.method === "HEAD") return response.end();
  fs.createReadStream(filePath).pipe(response);
}

function sendJson(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(body);
}

function sendError(response, status, code, message, cause = null) {
  if (cause && process.env.NODE_ENV !== "test") console.error(cause);
  sendJson(response, status, { error: { code, message } });
}

function httpError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function createRoomCode() {
  for (let attempts = 0; attempts < 100; attempts++) {
    let code = "";
    for (let index = 0; index < 5; index++) code += ROOM_ALPHABET[crypto.randomInt(ROOM_ALPHABET.length)];
    if (!rooms.has(code)) return code;
  }
  throw httpError(503, "room_code_exhausted", "暂时无法创建房间，请稍后再试。");
}

function lanAddresses(port) {
  const addresses = new Set([`http://localhost:${port}`]);
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal && !entry.address.startsWith("169.254.")) {
        addresses.add(`http://${entry.address}:${port}`);
      }
    }
  }
  return [...addresses];
}

function openBrowser(url) {
  if (process.platform !== "win32") return;
  const child = spawn("cmd.exe", ["/c", "start", "", url], {
    detached: true,
    stdio: "ignore",
    windowsHide: true
  });
  child.unref();
}

function parsePort(argv) {
  const inline = argv.find(argument => argument.startsWith("--port="));
  const value = Number(inline ? inline.slice(7) : process.env.PORT || DEFAULT_PORT);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : DEFAULT_PORT;
}

function portIsInUse(port) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const finish = inUse => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(250, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function chooseAvailablePort(startPort) {
  for (let port = startPort; port < Math.min(startPort + 20, 65536); port++) {
    if (!await portIsInUse(port)) return port;
  }
  throw new Error("附近端口均被占用，请使用 --port=端口号 指定其他端口。");
}

function pruneRooms() {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const limit = room.status === "lobby" ? 2 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    if (now - room.updatedAt > limit) rooms.delete(code);
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const requestedPort = parsePort(args);
  const fixedPort = args.some(argument => argument.startsWith("--port=")) || Boolean(process.env.PORT);
  const server = createEscapeServer();
  (async () => {
    const port = fixedPort ? requestedPort : await chooseAvailablePort(requestedPort);
    server.listen(port, "0.0.0.0", () => {
      console.log("\n极速逃脱局域网服务已启动\n");
      for (const address of lanAddresses(port)) console.log(`  ${address}`);
      console.log("\n同一 Wi-Fi / 局域网内的设备打开上面的局域网地址即可加入。\n按 Ctrl+C 可关闭服务。\n");
      if (args.includes("--open")) setTimeout(() => openBrowser(`http://localhost:${port}`), 250);
    });
  })().catch(error => {
    console.error(`\n启动失败：${error.message}\n`);
    process.exitCode = 1;
  });
  setInterval(pruneRooms, 60 * 1000).unref();
}

module.exports = { createEscapeServer, rooms };
