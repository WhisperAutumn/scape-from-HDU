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
    if (room.status !== "lobby") return sendError(response, 409, "already_started", "这局游戏已经开始。");
    if (room.players.length >= MAX_PLAYERS) return sendError(response, 409, "room_full", "房间已经满员。");
    const body = await readJson(request);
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

  if (action !== "leave" && body.baseRevision != null && Number(body.baseRevision) !== room.revision) {
    sendJson(response, 409, {
      error: { code: "revision_conflict", message: "房间已有更新，已返回最新状态。" },
      snapshot: makeSnapshot(room)
    });
    return;
  }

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
    player.ready = Boolean(body.ready);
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
    validateGameState(body.state, room);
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
    validateGameState(body.state, room);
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
  const mode = typeof input.mode === "string" ? input.mode : "race";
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

function leaveRoom(room, player) {
  for (const [token, playerId] of room.tokens) {
    if (playerId === player.id) room.tokens.delete(token);
  }
  if (room.status === "lobby") {
    room.players = room.players.filter(candidate => candidate.id !== player.id);
  } else {
    player.leftAt = Date.now();
    player.lastSeen = 0;
  }
  if (room.hostPlayerId === player.id) ensureRoomHost(room, player.id);
  if (room.status === "lobby" && room.players.length === 0) rooms.delete(room.code);
  else touchRoom(room);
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

function validateGameState(value, room) {
  if (!value || typeof value !== "object") throw httpError(400, "invalid_state", "游戏状态无效。");
  if (!Array.isArray(value.board) || value.board.length !== 25) throw httpError(400, "invalid_state", "棋盘状态无效。");
  if (!Array.isArray(value.players) || value.players.length !== room.players.length) throw httpError(400, "invalid_state", "玩家状态无效。");
  if (value.mode !== room.config.mode) throw httpError(400, "invalid_state", "游戏模式与房间配置不一致。");
  const expectedIds = new Set(room.players.map(player => player.id));
  const expected = [...expectedIds].sort().join(",");
  const received = value.players.map(player => player?.id).sort().join(",");
  if (expected !== received) throw httpError(400, "invalid_state", "游戏玩家与房间成员不一致。");
  if (!Array.isArray(value.turnOrder)) throw httpError(400, "invalid_state", "回合顺序无效。");
  const turnIds = new Set(value.turnOrder);
  const activeIds = value.players
    .filter(player => player?.alive !== false && !player?.escaped)
    .map(player => player.id);
  if (turnIds.size !== value.turnOrder.length || value.turnOrder.some(id => !expectedIds.has(id)) ||
      activeIds.some(id => !turnIds.has(id))) {
    throw httpError(400, "invalid_state", "回合顺序无效。");
  }
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) > MAX_BODY_BYTES) throw httpError(413, "state_too_large", "游戏状态过大。");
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
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (_) {
    throw httpError(400, "invalid_json", "请求内容不是有效的 JSON。");
  }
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
