"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadClassicRulesTestApi() {
  global.window = {};
  delete require.cache[require.resolve("../game-data.js")];
  require("../game-data.js");
  const gameData = window.GameData;

  const sandbox = {
    window: { GameData: gameData },
    document: { addEventListener() {} },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    setTimeout,
    clearTimeout,
    console,
    Math,
    Date,
    JSON,
    Uint32Array
  };
  vm.createContext(sandbox);

  const marker = "  // TEST_BRIDGE_INJECTION_POINT";
  const testBridge = `
  window.__classicRulesTest = {
    create(mode, count) {
      ui.soundOn = false;
      refs.toast = { textContent: "", hidden: true };
      state = createGame(mode, Array.from({ length: count }, (_, index) => \`玩家 \${index + 1}\`));
      return state;
    },
    kill(playerId, reason = "测试死亡") { return killPlayer(playerById(playerId), reason); },
    rotatable() { return rotatableIndices(); },
    swappable(playerId) { return swappableIndices(playerById(playerId)); },
    validMoves(playerId) { return validMoveTargets(playerById(playerId)); },
    destroyedSpace() { return makeDestroyedSpace(); }
  };
`;
  const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8").replace(marker, `${testBridge}\n${marker}`);
  vm.runInContext(source, sandbox, { filename: "app.js" });
  return sandbox.window.__classicRulesTest;
}

test("classic mode uses the combined deck and fixes the lobby", () => {
  const api = loadClassicRulesTestApi();
  const classic = api.create("classic", 2);
  assert.equal(classic.itemDeck.length, 14);
  classic.board.forEach(room => { room.revealed = true; room.oriented = true; });

  const lobbyIndex = classic.board.findIndex(room => room.id === "lobby");
  const basementIndex = classic.board.findIndex(room => room.id === "basement");
  const rotatable = Array.from(api.rotatable());
  assert.equal(lobbyIndex, 12);
  assert.ok(!rotatable.includes(lobbyIndex));
  if (basementIndex >= 0) assert.ok(!rotatable.includes(basementIndex));
  assert.deepEqual(Array.from(api.swappable(classic.players[0].id)), []);

  const race = api.create("race", 2);
  assert.equal(race.itemDeck.length, 7);
});

test("ward triggers automatically before classic death and classic death respawns", () => {
  const api = loadClassicRulesTestApi();
  const state = api.create("classic", 2);
  const player = state.players.find(candidate => candidate.id === state.turnOrder[state.turnIndex]);
  state.phase = "acting";
  state.itemDeck = state.itemDeck.filter(itemId => itemId !== "ward");
  player.inventory = ["ward"];

  assert.equal(api.kill(player.id), false);
  assert.equal(player.alive, true);
  assert.equal(player.position, 12);
  assert.deepEqual(Array.from(player.inventory), []);
  assert.ok(state.itemDiscard.includes("ward"));

  state.itemDeck = state.itemDeck.filter(itemId => itemId !== "compass");
  player.inventory = ["compass"];
  player.kitchenMoveProgress = 1;
  player.nextTurnEffect = "lounge";
  assert.equal(api.kill(player.id), true);
  assert.equal(player.alive, true);
  assert.equal(player.position, 12);
  assert.equal(player.kitchenMoveProgress, 0);
  assert.equal(player.nextTurnEffect, null);
  assert.deepEqual(Array.from(player.inventory), []);
  assert.ok(state.itemDeck.includes("compass"));
  assert.equal(state.phase, "dead");
});

test("destroyed spaces cannot be entered", () => {
  const api = loadClassicRulesTestApi();
  const state = api.create("classic", 2);
  state.board[7] = api.destroyedSpace();
  assert.ok(!Array.from(api.validMoves(state.players[0].id)).includes(7));
});
