"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadGameplayTestApi() {
  global.window = {};
  delete require.cache[require.resolve("../game-data.js")];
  require("../game-data.js");
  const gameData = window.GameData;

  const sandbox = {
    window: { GameData: gameData },
    document: { addEventListener() {}, querySelectorAll() { return []; } },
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
  const testRefCache = Object.create(null);
  function makeTestElement() {
    return {
      hidden: false, disabled: false, open: false, textContent: "", innerHTML: "", value: "",
      style: {}, classList: { toggle() {}, add() {}, remove() {} },
      setAttribute() {}, querySelectorAll() { return []; },
      showModal() { this.open = true; }, close() { this.open = false; }
    };
  }
  Object.setPrototypeOf(refs, new Proxy({}, {
    get(_target, key) {
      if (!testRefCache[key]) testRefCache[key] = makeTestElement();
      return testRefCache[key];
    }
  }));
  window.__gameplayRulesTest = {
    create(mode = "race", count = 2) {
      ui.soundOn = false;
      ui.playMode = "local";
      ui.activeAction = null;
      ui.pushPlayerId = null;
      network.session = null;
      network.room = null;
      state = createGame(mode, Array.from({ length: count }, (_, index) => "玩家 " + (index + 1)));
      state.phase = "acting";
      state.dice = [];
      return state;
    },
    normalize(value) { return normalizeConfirmedState(value); },
    canUseAction(type) { return canUseAction(type); },
    selectAction(type) { return selectAction(type); },
    itemCanUse(itemId) { return canUseItem(itemById(itemId)); },
    useItem(itemId) { return useItem(itemId); },
    swapRotations(room) { return swapRotationChoices(room).map(choice => choice.value); },
    resolvedSwapRotation(room, rotation) { return resolvedSwapRotation(room, rotation); },
    performRoomSwap(sourceIndex, targetIndex, sourceRotation, targetRotation) {
      return performRoomSwap(sourceIndex, targetIndex, sourceRotation, targetRotation);
    },
    activateStudy(indices) { return activateStudyPeek(indices); },
    performStudyPeek(index) { return performPeek(index, ui.activeAction); },
    activeAction() { return ui.activeAction ? JSON.parse(JSON.stringify(ui.activeAction)) : null; },
    enter(playerId, index) { return applyRoomEntry(playerById(playerId), index); },
    resolveCellar(index) { return resolveCellarSwap(index); },
    choose(value) {
      const callback = ui.choiceCallback;
      ui.choiceCallback = null;
      if (callback) callback(value);
    },
    promoteNextForced() { state.forced = null; activateNextForcedEntry(); return state.forced; },
    hasPendingForced() { return hasPendingForcedEntry(); },
    prepareTurn() { return prepareCurrentTurn(); },
    showLocalHandoff() { return showPrivacyHandoff(false); },
    confirmLocalHandoff() { return confirmPrivacyHandoff(); },
    privacyDialogOpen() { return refs.privacyDialog.open; },
    rollInitial() { return rollInitialDice(); },
    renderDiceState() {
      renderDice();
      return { hidden: refs.rollButton.hidden, disabled: refs.rollButton.disabled };
    },
    scheduleLanAutoPrepare() {
      ui.playMode = "lan";
      network.session = { playerId: currentPlayer().id, token: "test-token", roomCode: "TEST1" };
      network.room = { status: "playing", revision: 1 };
      network.online = true;
      scheduleAutoPrepareTurn();
      const scheduled = Boolean(network.autoPrepareTimer);
      clearTimeout(network.autoPrepareTimer);
      network.autoPrepareTimer = null;
      return scheduled;
    },
    prepareLanTurnWithoutSync() {
      const originalQueueLanState = queueLanState;
      queueLanState = () => {};
      try {
        return prepareCurrentTurn();
      } finally {
        queueLanState = originalQueueLanState;
      }
    },
    endTurn() { return endTurn(); }
  };
`;
  const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8").replace(marker, `${testBridge}\n${marker}`);
  vm.runInContext(source, sandbox, { filename: "app.js" });
  return { api: sandbox.window.__gameplayRulesTest, productionBridge: sandbox.window.__escapeRoomGame };
}

function makeRoom(overrides = {}) {
  return {
    uid: `test-${Math.random()}`,
    id: "plain",
    art: "plain",
    name: "测试房间",
    symbol: "",
    baseDoors: [1, 1, 1, 1],
    rotation: 0,
    oriented: true,
    category: "effect",
    searchable: false,
    description: "",
    revealed: true,
    ...overrides
  };
}

function currentPlayer(state) {
  return state.players.find(player => player.id === state.turnOrder[state.turnIndex]);
}

const { api, productionBridge } = loadGameplayTestApi();

test("migrates art-less v1 corridors and rejects corridor searches defensively", () => {
  const state = api.create("race", 2);
  const player = currentPlayer(state);
  delete state.roundEndPending;
  delete state.forcedQueue;
  state.board[0] = makeRoom({
    id: "corridor-2",
    art: undefined,
    name: "转角走廊",
    baseDoors: [1, 1, 0, 0],
    category: "corridor",
    searchable: true
  });
  state.board[1] = makeRoom({ id: "legacy-corridor", art: undefined, name: "未知走廊", category: "corridor", searchable: true });

  api.normalize(state);
  assert.equal(state.roundEndPending, false);
  assert.deepEqual(Array.from(state.forcedQueue), []);
  assert.equal(state.board[0].art, "corridor-corner");
  assert.equal(state.board[0].searchable, false);
  assert.equal(state.board[1].searchable, false);

  player.position = 0;
  state.dice = [{ face: "search", used: false, selected: false, fromBlank: false }];
  state.itemDeck = ["key"];
  const beforeDeck = state.itemDeck.length;
  assert.equal(api.canUseAction("search"), false);
  api.selectAction("search");
  assert.equal(state.dice[0].used, false);
  assert.equal(state.itemDeck.length, beforeDeck);
  assert.deepEqual(Array.from(player.inventory), []);
});

test("basement keeps its direction during swaps in every mode", () => {
  for (const mode of ["race", "classic", "team", "ghost"]) {
    const state = api.create(mode, mode === "team" ? 4 : mode === "ghost" ? 3 : 2);
    const player = currentPlayer(state);
    const basement = makeRoom({ id: "basement", art: "basement", rotation: 2 });
    assert.deepEqual(Array.from(api.swapRotations(basement)), [2], mode);
    assert.equal(api.resolvedSwapRotation(basement, 0), 2, mode);
    state.board[6] = basement;
    state.board[7] = makeRoom({ rotation: 1 });
    player.position = 6;
    state.dice = [{ face: "swap", used: false, selected: false }];
    api.performRoomSwap(6, 7, 0, 3);
    assert.equal(state.board[7].id, "basement", mode);
    assert.equal(state.board[7].rotation, 2, mode);
  }
});

test("study consumes the two explicitly selected dice", () => {
  const state = api.create("race", 2);
  const player = currentPlayer(state);
  player.position = 0;
  state.board[0] = makeRoom({ id: "study", art: "study", name: "偷窥的书房", searchable: true });
  state.board[1].revealed = false;
  state.dice = [
    { face: "move", used: false, selected: false },
    { face: "search", used: true, selected: false },
    { face: "rotate", used: false, selected: false },
    { face: "peek", used: false, selected: false }
  ];

  assert.equal(api.activateStudy([0, 3]), true);
  assert.deepEqual(Array.from(api.activeAction().dieIndices), [0, 3]);
  api.performStudyPeek(1);
  assert.equal(state.dice[0].used, true);
  assert.equal(state.dice[1].used, true);
  assert.equal(state.dice[2].used, false);
  assert.equal(state.dice[3].used, true);
  assert.equal(state.actionsPerformed, 1);
  assert.equal(api.activeAction(), null);
  assert.equal(api.activateStudy([2, 2]), false);
});

test("cellar effects queue in FIFO order while chained cellars stay first", () => {
  const state = api.create("race", 2);
  const [first, second] = state.players;
  state.board[0] = makeRoom({ id: "cellar", art: "cellar", name: "迷幻的酒窖", searchable: false });
  state.board[1] = makeRoom({ id: "cellar", art: "cellar", name: "迷幻的酒窖", searchable: false });
  state.board[2].revealed = false;
  first.position = 0;
  second.position = 1;

  api.enter(first.id, 0);
  api.enter(second.id, 1);
  assert.equal(state.forced.playerId, first.id);
  assert.equal(state.forcedQueue.length, 1);
  assert.equal(state.forcedQueue[0].playerId, second.id);

  state.forced = null;
  first.position = 1;
  api.enter(first.id, 1);
  assert.equal(state.forced.playerId, first.id, "a chained cellar should run before the queued player");
  assert.equal(state.forcedQueue[0].playerId, second.id);

  const promoted = api.promoteNextForced();
  assert.equal(promoted.playerId, second.id);
  assert.equal(state.forcedQueue.length, 0);

  state.forced = null;
  state.forcedQueue = [{ type: "cellar", playerId: second.id, sourceIndex: 1 }];
  const turnIndex = state.turnIndex;
  api.endTurn();
  assert.equal(state.turnIndex, turnIndex, "end turn must wait for every queued forced entry");
});

test("resolving a cellar promotes the next valid queued cellar", () => {
  const state = api.create("race", 2);
  const [first, second] = state.players;
  state.board[0] = makeRoom({ id: "cellar", art: "cellar", name: "迷幻的酒窖" });
  state.board[1] = makeRoom({ id: "cellar", art: "cellar", name: "迷幻的酒窖" });
  state.board[2] = makeRoom({ id: "plain-hidden", revealed: false, oriented: false });
  first.position = 0;
  second.position = 1;
  api.enter(first.id, 0);
  api.enter(second.id, 1);

  api.resolveCellar(2);
  api.choose(0);
  assert.equal(state.board[0].id, "plain-hidden");
  assert.equal(state.board[2].id, "cellar");
  assert.equal(state.forced.playerId, second.id);
  assert.deepEqual(Array.from(state.forcedQueue), []);
});

test("normalization drops stale cellar entries instead of locking the game", () => {
  const state = api.create("race", 2);
  const player = currentPlayer(state);
  state.board[0] = makeRoom({ id: "cellar", art: "cellar", name: "迷幻的酒窖" });
  state.board[2].revealed = false;
  player.position = 0;
  state.forced = { type: "cellar", playerId: "missing-player", sourceIndex: 0 };
  state.forcedQueue = [
    { type: "cellar", playerId: player.id, sourceIndex: 9 },
    { type: "cellar", playerId: player.id, sourceIndex: 0 }
  ];

  api.normalize(state);
  assert.equal(state.forced.playerId, player.id);
  assert.equal(state.forced.sourceIndex, 0);
  assert.deepEqual(Array.from(state.forcedQueue), []);

  player.position = 12;
  api.normalize(state);
  assert.equal(state.forced, null);
  assert.deepEqual(Array.from(state.forcedQueue), []);
  assert.equal(api.hasPendingForced(), false);
});

test("master key cannot leave the kitchen but escape rope remains available", () => {
  const state = api.create("race", 2);
  const player = currentPlayer(state);
  player.position = 6;
  state.board[6] = makeRoom({ id: "kitchen", art: "kitchen", name: "迷失的厨房", uid: "kitchen-test", searchable: true });
  state.board[7].revealed = false;
  player.inventory = ["key", "rope"];

  assert.equal(api.itemCanUse("key"), false);
  assert.equal(api.itemCanUse("rope"), true);
  player.kitchenMoveProgress = 1;
  assert.equal(api.itemCanUse("key"), false);
  api.useItem("key");
  assert.equal(api.activeAction(), null);
  assert.deepEqual(Array.from(player.inventory), ["key", "rope"]);

  player.roomEffectImmunityUid = "kitchen-test";
  assert.equal(api.itemCanUse("key"), true);
});

test("round-end handoff advances the round exactly once", () => {
  const state = api.create("race", 2);
  const survivor = state.players[0];
  const departed = state.players[1];
  departed.alive = false;
  departed.position = null;
  state.turnOrder = [survivor.id];
  state.turnIndex = 0;
  state.phase = "dead";
  state.roundEndPending = true;
  const roundsLeft = state.roundsLeft;
  const roundNumber = state.roundNumber;

  api.endTurn();
  assert.equal(state.roundEndPending, false);
  assert.equal(state.roundsLeft, roundsLeft - 1);
  assert.equal(state.roundNumber, roundNumber + 1);
  assert.equal(state.phase, "handoff");

  api.endTurn();
  assert.equal(state.roundsLeft, roundsLeft - 1);
  assert.equal(state.roundNumber, roundNumber + 1);
});

test("queued cellar effects block turn preparation and dice controls", () => {
  const state = api.create("race", 2);
  const player = currentPlayer(state);
  state.board[0] = makeRoom({ id: "cellar", art: "cellar", name: "迷幻的酒窖" });
  state.board[1].revealed = false;
  player.position = 0;
  state.forced = null;
  state.forcedQueue = [{ type: "cellar", playerId: player.id, sourceIndex: 0 }];
  state.phase = "handoff";

  api.prepareTurn();
  assert.equal(state.phase, "handoff");
  assert.deepEqual(Array.from(state.dice), []);
  assert.equal(api.scheduleLanAutoPrepare(), false);

  state.phase = "awaitingRoll";
  state.turnConfig = { diceCount: 3, maxRerolls: 1, duplicateDeath: false };
  api.rollInitial();
  assert.deepEqual(Array.from(state.dice), []);
  const rollButton = api.renderDiceState();
  assert.equal(rollButton.hidden, false);
  assert.equal(rollButton.disabled, true);
});

test("inactive handoffs advance locally and remain eligible for LAN auto preparation", () => {
  const localState = api.create("race", 3);
  const skipped = currentPlayer(localState);
  const nextId = localState.turnOrder[1];
  skipped.alive = false;
  skipped.position = null;
  localState.phase = "handoff";

  api.showLocalHandoff();
  assert.equal(api.privacyDialogOpen(), true);
  api.confirmLocalHandoff();
  assert.equal(localState.turnOrder[localState.turnIndex], nextId);
  assert.equal(localState.phase, "handoff");
  assert.equal(api.privacyDialogOpen(), true, "the next active player should receive the privacy handoff");
  api.confirmLocalHandoff();
  assert.equal(localState.phase, "awaitingRoll");
  assert.equal(api.privacyDialogOpen(), false);

  const lanState = api.create("race", 3);
  const lanSkipped = currentPlayer(lanState);
  lanSkipped.escaped = true;
  lanSkipped.position = null;
  lanState.phase = "handoff";
  assert.equal(api.scheduleLanAutoPrepare(), true);
  const lanNextId = lanState.turnOrder[1];
  api.prepareLanTurnWithoutSync();
  assert.equal(lanState.turnOrder[lanState.turnIndex], lanNextId);
  assert.equal(lanState.phase, "handoff");
});

test("production build exposes no debug bridge", () => {
  assert.equal(productionBridge, undefined);
});
