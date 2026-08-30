(() => {
  "use strict";

  const {
    ACTIONS, DIE_SETS, MODE_CONFIG, PLAYER_COLORS,
    SPECIAL_ROOMS, CORRIDOR_PATTERNS, ITEMS, RULES
  } = window.GameData;

  const STORAGE_KEY = "escape-room-digital-v1";
  const SOUND_KEY = "escape-room-sound-v1";
  const PROFILE_KEY = "escape-room-profile-v1";
  const SESSION_KEY = "escape-room-lan-session-v1";
  const NETWORK_POLL_MS = 850;
  const SAVE_VERSION = 1;
  const DIRECTIONS = [
    { name: "北", className: "north", dr: -1, dc: 0, opposite: 2 },
    { name: "东", className: "east", dr: 0, dc: 1, opposite: 3 },
    { name: "南", className: "south", dr: 1, dc: 0, opposite: 0 },
    { name: "西", className: "west", dr: 0, dc: -1, opposite: 1 }
  ];

  let state = null;
  let toastTimer = null;
  let audioContext = null;
  let network = {
    room: null,
    session: readLanSession(),
    serverInfo: null,
    serverAvailable: false,
    online: false,
    pollTimer: null,
    pollInFlight: false,
    actionBusy: false,
    syncing: false,
    pendingState: null,
    retryTimer: null,
    autoPrepareTimer: null
  };
  let ui = {
    playMode: "local",
    profile: readUserProfile(),
    profileDraftColor: null,
    selectedMode: "race",
    selectedCount: 2,
    playerNames: [],
    activeAction: null,
    pushPlayerId: null,
    choiceCallback: null,
    choiceCancelable: true,
    soundOn: readSoundPreference(),
    rulesSection: "overview",
    resumeAfterPrivacy: false,
    shownResultKey: null
  };

  const refs = {};

  document.addEventListener("DOMContentLoaded", init);

  function init() {
    for (const id of [
      "setupScreen", "gameScreen", "setupEyebrow", "setupTitle", "connectionSelector", "modeSelector", "countSelector",
      "localPlayersSection", "localPlayerNamesSection", "playerFields", "roundPreview", "lanEntrySection", "lanServerState", "setupProfilePawn",
      "setupProfileName", "editProfileButton", "joinRoomForm", "roomCodeInput", "joinRoomButton", "createRoomButton",
      "localSetupActions", "lanEntryActions", "lobbySection", "lobbyRoomCode", "copyRoomButton", "lanAddressList",
      "lobbySeatCount", "lobbyPlayers", "lobbyMessage", "lobbyActions", "lobbyReadyButton", "startLanGameButton",
      "leaveRoomButton", "userButton", "headerUserColor", "headerUserName", "userDialog", "userForm", "userNameInput",
      "profileColors", "saveUserButton", "cancelUserButton",
      "factPlayers", "factVictory", "startGameButton", "continueButton", "newGameButton", "rulesButton",
      "soundButton", "headerStatus", "modeBadge", "headerRound", "headerRoundsLeft", "turnKicker",
      "turnPlayerName", "roundTrackText", "roundMeterFill", "saveState", "board", "boardHint",
      "currentPawn", "currentPlayerName", "currentStatus", "identityButton", "inspectIdentityButton",
      "diceRack", "rerollCounter", "rollButton", "rerollButton", "cancelActionButton", "actionGrid",
      "specialActions", "actionLimitText", "inventoryTitle", "inventoryList", "itemDeckCount", "endTurnButton", "roster",
      "eventLog", "expandLogButton", "privacyDialog", "privacyTitle", "privacyText", "privacyConfirmButton",
      "identityDialog", "identityOwner", "identityCard", "hideIdentityButton", "peekDialog", "roomPreview", "peekOrientationNote",
      "closePeekButton", "roomDetailDialog", "roomDetailName", "roomDetailPreview", "roomDetailMeta", "roomDetailEffect",
      "closeRoomDetailButton", "choiceDialog", "choiceEyebrow", "choiceTitle", "choiceDescription", "choiceList",
      "choiceCancelButton", "rulesDialog", "rulesTabs", "rulesBody", "closeRulesButton", "logDialog",
      "fullEventLog", "closeLogButton", "resultDialog", "resultSymbol", "resultEyebrow", "resultTitle",
      "resultText", "resultPlayers", "resultNewGameButton", "resultCloseButton", "toast"
    ]) refs[id] = document.getElementById(id);

    bindStaticEvents();
    renderRulesTabs();
    persistUserProfile();
    renderUserProfile();
    renderSetup();
    updateSoundButton();
    refs.continueButton.hidden = !hasSavedGame();
    void initializeLan();
  }

  function bindStaticEvents() {
    refs.connectionSelector.addEventListener("click", event => {
      const button = event.target.closest("[data-play-mode]");
      if (!button || network.room) return;
      ui.playMode = button.dataset.playMode;
      renderSetup();
      if (ui.playMode === "lan") void reconnectLanIfNeeded();
      beep("tick");
    });

    refs.modeSelector.addEventListener("click", event => {
      const button = event.target.closest("[data-mode]");
      if (!button || (network.room && !isRoomHost())) return;
      ui.selectedMode = button.dataset.mode;
      const allowed = MODE_CONFIG[ui.selectedMode].counts;
      if (!allowed.includes(ui.selectedCount)) ui.selectedCount = allowed[0];
      renderSetup();
      if (isLanLobby()) void updateLanConfig();
      beep("tick");
    });

    refs.countSelector.addEventListener("click", event => {
      const button = event.target.closest("[data-count]");
      if (!button || (network.room && !isRoomHost())) return;
      preservePlayerNames();
      ui.selectedCount = Number(button.dataset.count);
      renderSetup();
      if (isLanLobby()) void updateLanConfig();
      beep("tick");
    });

    refs.playerFields.addEventListener("input", preservePlayerNames);
    refs.startGameButton.addEventListener("click", startNewGameFromSetup);
    refs.continueButton.addEventListener("click", continueSavedGame);
    refs.newGameButton.addEventListener("click", requestNewGame);
    refs.resultNewGameButton.addEventListener("click", handleResultNewGame);
    refs.resultCloseButton.addEventListener("click", () => refs.resultDialog.close());
    refs.soundButton.addEventListener("click", toggleSound);
    refs.userButton.addEventListener("click", openUserDialog);
    refs.editProfileButton.addEventListener("click", openUserDialog);
    refs.cancelUserButton.addEventListener("click", () => refs.userDialog.close());
    refs.userForm.addEventListener("submit", saveUserProfile);
    refs.profileColors.addEventListener("click", event => {
      const button = event.target.closest("[data-profile-color]");
      if (!button) return;
      ui.profileDraftColor = button.dataset.profileColor;
      renderProfileColors();
    });
    refs.createRoomButton.addEventListener("click", createLanRoom);
    refs.joinRoomForm.addEventListener("submit", joinLanRoom);
    refs.roomCodeInput.addEventListener("input", () => {
      refs.roomCodeInput.value = refs.roomCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
    });
    refs.lobbyReadyButton.addEventListener("click", toggleLanReady);
    refs.startLanGameButton.addEventListener("click", startLanGame);
    refs.leaveRoomButton.addEventListener("click", () => leaveLanRoom(true));
    refs.copyRoomButton.addEventListener("click", copyRoomInfo);

    refs.rulesButton.addEventListener("click", openRules);
    refs.closeRulesButton.addEventListener("click", () => refs.rulesDialog.close());
    refs.rulesTabs.addEventListener("click", event => {
      const button = event.target.closest("[data-rule-section]");
      if (!button) return;
      ui.rulesSection = button.dataset.ruleSection;
      renderRulesTabs();
    });

    refs.board.addEventListener("click", event => {
      const tile = event.target.closest("[data-index]");
      if (tile) handleBoardClick(Number(tile.dataset.index));
    });
    refs.diceRack.addEventListener("click", event => {
      const die = event.target.closest("[data-die-index]");
      if (die) toggleDieSelection(Number(die.dataset.dieIndex));
    });
    refs.actionGrid.addEventListener("click", event => {
      const button = event.target.closest("[data-action]");
      if (button) selectAction(button.dataset.action);
    });
    refs.specialActions.addEventListener("click", event => {
      const button = event.target.closest("[data-special]");
      if (button) runSpecialAction(button.dataset.special);
    });
    refs.inventoryList.addEventListener("click", event => {
      const button = event.target.closest("[data-item-id]");
      if (button) useItem(button.dataset.itemId);
    });

    refs.rollButton.addEventListener("click", rollInitialDice);
    refs.rerollButton.addEventListener("click", rerollSelectedDice);
    refs.cancelActionButton.addEventListener("click", clearActiveAction);
    refs.endTurnButton.addEventListener("click", endTurn);
    refs.identityButton.addEventListener("click", () => showIdentity(privatePlayer()));
    refs.inspectIdentityButton.addEventListener("click", inspectSameRoomIdentity);

    refs.privacyConfirmButton.addEventListener("click", confirmPrivacyHandoff);
    refs.hideIdentityButton.addEventListener("click", () => refs.identityDialog.close());
    refs.closePeekButton.addEventListener("click", () => refs.peekDialog.close());
    refs.closeRoomDetailButton.addEventListener("click", () => refs.roomDetailDialog.close());
    refs.choiceCancelButton.addEventListener("click", cancelChoice);
    refs.expandLogButton.addEventListener("click", openFullLog);
    refs.closeLogButton.addEventListener("click", () => refs.logDialog.close());

    refs.privacyDialog.addEventListener("cancel", event => event.preventDefault());
    refs.identityDialog.addEventListener("cancel", event => event.preventDefault());
    refs.peekDialog.addEventListener("cancel", event => event.preventDefault());
    refs.choiceDialog.addEventListener("cancel", event => {
      event.preventDefault();
      if (ui.choiceCancelable) cancelChoice();
    });
    window.addEventListener("online", () => {
      if (isLanSession()) {
        network.online = true;
        schedulePoll(0);
        void flushLanState();
      }
    });
    window.addEventListener("offline", () => {
      network.online = false;
      if (state) render();
      else renderSetup();
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && isLanSession()) schedulePoll(0);
    });
  }

  function renderSetup() {
    const config = MODE_CONFIG[ui.selectedMode];
    const inLobby = isLanLobby();
    const host = isRoomHost();
    const controlsLocked = inLobby && (!host || network.actionBusy || !network.online);

    document.querySelectorAll("[data-play-mode]").forEach(button => {
      const selected = button.dataset.playMode === ui.playMode;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    refs.connectionSelector.hidden = inLobby;
    refs.setupEyebrow.textContent = inLobby ? "局域网联机 · 等待开局" : ui.playMode === "lan" ? "局域网联机 · 每台设备一名玩家" : "本地同屏 · 2 至 6 人";
    refs.setupTitle.textContent = inLobby ? `房间 ${network.room.code}` : "选择逃脱方式";

    document.querySelectorAll("[data-mode]").forEach(button => {
      const selected = button.dataset.mode === ui.selectedMode;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
      button.disabled = controlsLocked;
    });

    refs.countSelector.innerHTML = config.counts.map(count => `
      <button class="count-button ${count === ui.selectedCount ? "is-selected" : ""}" type="button"
        data-count="${count}" aria-pressed="${count === ui.selectedCount}" ${controlsLocked ? "disabled" : ""}>${count}</button>
    `).join("");

    const rounds = config.rounds(ui.selectedCount);
    refs.roundPreview.textContent = `${rounds} 回合`;
    refs.factPlayers.textContent = config.playersLabel;
    refs.factVictory.textContent = config.victory;

    const names = [...ui.playerNames];
    refs.playerFields.innerHTML = Array.from({ length: ui.selectedCount }, (_, index) => `
      <label class="player-field">
        <span class="player-color" style="background:${PLAYER_COLORS[index]}" aria-hidden="true"></span>
        <input type="text" maxlength="12" value="${escapeHtml(names[index] || `玩家 ${index + 1}`)}"
          aria-label="玩家 ${index + 1} 名称" data-player-name="${index}">
      </label>
    `).join("");

    refs.localPlayersSection.hidden = ui.playMode !== "local";
    refs.localPlayerNamesSection.hidden = ui.playMode !== "local";
    refs.localSetupActions.hidden = ui.playMode !== "local";
    refs.lanEntrySection.hidden = ui.playMode !== "lan" || inLobby;
    refs.lanEntryActions.hidden = ui.playMode !== "lan" || inLobby;
    refs.lobbySection.hidden = !inLobby;
    refs.lobbyActions.hidden = !inLobby;
    refs.continueButton.hidden = ui.playMode !== "local" || !hasSavedGame();
    refs.createRoomButton.disabled = !network.serverAvailable || !network.online || network.actionBusy;
    refs.joinRoomButton.disabled = !network.serverAvailable || !network.online || network.actionBusy;
    renderLanServerState();
    renderLobby();
  }

  function renderLanServerState() {
    refs.setupProfilePawn.style.background = ui.profile.color;
    refs.setupProfileName.textContent = ui.profile.name;
    refs.lanServerState.classList.toggle("is-online", network.serverAvailable && network.online);
    refs.lanServerState.classList.toggle("is-offline", !network.serverAvailable || !network.online);
    if (network.actionBusy) refs.lanServerState.textContent = "正在连接";
    else if (network.serverAvailable && network.online) refs.lanServerState.textContent = "服务已连接";
    else if (location.protocol === "file:") refs.lanServerState.textContent = "请运行局域网启动器";
    else refs.lanServerState.textContent = "服务连接中断";
  }

  function renderLobby() {
    if (!isLanLobby()) return;
    const room = network.room;
    const me = room.players.find(player => player.id === network.session?.playerId);
    const allowedCounts = MODE_CONFIG[room.config.mode].counts;
    const countSupported = allowedCounts.includes(room.players.length);
    const nonHostPlayers = room.players.filter(player => player.id !== room.hostPlayerId);
    const ready = countSupported && nonHostPlayers.every(player => player.ready);
    refs.lobbyRoomCode.textContent = room.code;
    refs.lobbySeatCount.textContent = `${room.players.length} / ${room.capacity || 6}`;
    refs.lobbyPlayers.innerHTML = room.players.map(player => {
      const host = player.id === room.hostPlayerId ? " · 房主" : "";
      const connection = player.connected ? "在线" : "暂时离线";
      const readyLabel = player.id === room.hostPlayerId ? "房主" : player.ready ? "已准备" : "未准备";
      return `<div class="lobby-player" style="--player-color:${player.color}">
        <span class="pawn-mini" style="background:${player.color}" aria-hidden="true"></span>
        <span><strong>${escapeHtml(player.name)}${player.id === network.session?.playerId ? "（我）" : ""}</strong><small>${connection}${host}</small></span>
        <span class="ready-state ${player.id === room.hostPlayerId || player.ready ? "is-ready" : ""}">${readyLabel}</span>
      </div>`;
    }).join("");
    const addresses = shareableLanAddresses();
    refs.lanAddressList.innerHTML = addresses.map(address => `<code>${escapeHtml(address)}</code>`).join("");
    refs.lobbyReadyButton.textContent = me?.ready ? "取消准备" : "准备";
    refs.lobbyReadyButton.hidden = isRoomHost();
    refs.lobbyReadyButton.disabled = !me || network.actionBusy || !network.online;
    refs.startLanGameButton.hidden = !isRoomHost();
    refs.startLanGameButton.disabled = !ready || network.actionBusy || !network.online;
    refs.leaveRoomButton.disabled = network.actionBusy;
    if (!network.online) refs.lobbyMessage.textContent = "与房间服务的连接已中断。";
    else if (!countSupported) refs.lobbyMessage.textContent = `${MODE_CONFIG[room.config.mode].name}支持 ${MODE_CONFIG[room.config.mode].playersLabel}，当前 ${room.players.length} 人。`;
    else if (!ready) refs.lobbyMessage.textContent = "等待所有玩家准备。";
    else refs.lobbyMessage.textContent = isRoomHost() ? "所有非房主玩家已准备，可以开始。" : "等待房主开始游戏。";
  }

  function readUserProfile() {
    try {
      const saved = JSON.parse(localStorage.getItem(PROFILE_KEY));
      if (saved && typeof saved.name === "string" && /^#[0-9a-f]{6}$/i.test(saved.color)) {
        return { name: saved.name.trim().slice(0, 12) || "玩家", color: saved.color.toLowerCase() };
      }
    } catch (_) {}
    return { name: `玩家 ${randomInt(900) + 100}`, color: PLAYER_COLORS[randomInt(PLAYER_COLORS.length)] };
  }

  function persistUserProfile() {
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(ui.profile)); } catch (_) {}
  }

  function renderUserProfile() {
    refs.headerUserName.textContent = ui.profile.name;
    refs.headerUserColor.style.background = ui.profile.color;
    refs.userButton.setAttribute("aria-label", `用户设置：${ui.profile.name}`);
    refs.setupProfileName.textContent = ui.profile.name;
    refs.setupProfilePawn.style.background = ui.profile.color;
  }

  function openUserDialog() {
    ui.profileDraftColor = ui.profile.color;
    refs.userNameInput.value = ui.profile.name;
    renderProfileColors();
    showModal(refs.userDialog);
    requestAnimationFrame(() => refs.userNameInput.focus());
  }

  function renderProfileColors() {
    refs.profileColors.innerHTML = PLAYER_COLORS.map((color, index) => `
      <button class="profile-color" type="button" style="--profile-color:${color}" data-profile-color="${color}"
        aria-label="颜色 ${index + 1}" aria-pressed="${ui.profileDraftColor === color}"></button>
    `).join("");
  }

  async function saveUserProfile(event) {
    event.preventDefault();
    const name = refs.userNameInput.value.trim().replace(/\s+/g, " ").slice(0, 12);
    if (!name) {
      showToast("用户名不能为空。");
      return;
    }
    const nextProfile = { name, color: ui.profileDraftColor || PLAYER_COLORS[0] };
    if (isLanLobby()) {
      try {
        await runLanAction(async () => {
          const snapshot = await apiPost(`/api/rooms/${network.room.code}/profile`, {
            token: network.session.token,
            baseRevision: network.room.revision,
            ...nextProfile
          });
          applyLanSnapshot(snapshot);
        });
      } catch (_) { return; }
    } else {
      ui.profile = nextProfile;
      persistUserProfile();
      renderUserProfile();
      renderSetup();
    }
    refs.userDialog.close();
  }

  function readLanSession() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY));
      if (saved?.roomCode && saved?.playerId && saved?.token) return saved;
    } catch (_) {}
    return null;
  }

  function persistLanSession() {
    try {
      if (network.session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(network.session));
      else sessionStorage.removeItem(SESSION_KEY);
    } catch (_) {}
  }

  async function initializeLan() {
    if (network.session) {
      ui.playMode = "lan";
      renderSetup();
    }
    const available = await checkLanServer();
    if (!available || !network.session) return;
    await resumeLanSession();
  }

  async function reconnectLanIfNeeded() {
    const available = await checkLanServer();
    if (available && network.session && !network.room) await resumeLanSession();
  }

  async function resumeLanSession() {
    network.pendingState = null;
    network.syncing = false;
    ui.activeAction = null;
    ui.pushPlayerId = null;
    try {
      const snapshot = await apiGet(`/api/rooms/${network.session.roomCode}/snapshot?token=${encodeURIComponent(network.session.token)}`);
      network.online = true;
      applyLanSnapshot(snapshot);
      startLanPolling();
    } catch (error) {
      handleLanError(error, { clearInvalidSession: true });
    }
  }

  async function checkLanServer() {
    if (location.protocol === "file:") {
      network.serverAvailable = false;
      network.online = false;
      renderSetup();
      return false;
    }
    try {
      network.serverInfo = await apiGet("/api/server");
      network.serverAvailable = true;
      network.online = true;
      renderSetup();
      return true;
    } catch (_) {
      network.serverAvailable = false;
      network.online = false;
      renderSetup();
      return false;
    }
  }

  async function createLanRoom() {
    if (!network.serverAvailable || network.actionBusy) return;
    try {
      await runLanAction(async () => {
        const data = await apiPost("/api/rooms", {
          name: ui.profile.name,
          color: ui.profile.color,
          mode: ui.selectedMode
        });
        network.session = data.session;
        persistLanSession();
        applyLanSnapshot(data.snapshot);
        startLanPolling();
        beep("start");
      });
    } catch (_) {}
  }

  async function joinLanRoom(event) {
    event.preventDefault();
    if (!network.serverAvailable || network.actionBusy) return;
    const code = refs.roomCodeInput.value.trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(code)) {
      showToast("请输入 5 位房间码。");
      return;
    }
    try {
      await runLanAction(async () => {
        const data = await apiPost(`/api/rooms/${code}/join`, {
          name: ui.profile.name,
          color: ui.profile.color
        });
        network.session = data.session;
        persistLanSession();
        applyLanSnapshot(data.snapshot);
        startLanPolling();
        beep("start");
      });
    } catch (_) {}
  }

  async function updateLanConfig() {
    if (!isLanLobby() || !isRoomHost() || network.actionBusy) return;
    try {
      await runLanAction(async () => {
        const snapshot = await apiPost(`/api/rooms/${network.room.code}/config`, {
          token: network.session.token,
          baseRevision: network.room.revision,
          mode: ui.selectedMode
        });
        applyLanSnapshot(snapshot);
      });
    } catch (_) {}
  }

  async function toggleLanReady() {
    if (!isLanLobby() || isRoomHost() || network.actionBusy) return;
    const me = network.room.players.find(player => player.id === network.session.playerId);
    if (!me) return;
    try {
      await runLanAction(async () => {
        const snapshot = await apiPost(`/api/rooms/${network.room.code}/ready`, {
          token: network.session.token,
          baseRevision: network.room.revision,
          ready: !me.ready
        });
        applyLanSnapshot(snapshot);
        beep("tick");
      });
    } catch (_) {}
  }

  async function startLanGame() {
    if (!isLanLobby() || !isRoomHost() || network.actionBusy) return;
    const participants = [...network.room.players].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
    const game = createGame(network.room.config.mode, participants);
    state = game;
    logEvent(`${MODE_CONFIG[game.mode].name}开始，顺序为 ${orderNames().join("、")}。`);
    try {
      await runLanAction(async () => {
        const snapshot = await apiPost(`/api/rooms/${network.room.code}/start`, {
          token: network.session.token,
          baseRevision: network.room.revision,
          state: game
        });
        applyLanSnapshot(snapshot);
        beep("start");
      });
    } catch (_) {
      state = null;
      renderSetup();
    }
  }

  async function leaveLanRoom(confirmFirst = false) {
    if (!network.session) return;
    if (confirmFirst && !window.confirm("离开当前局域网房间？")) return;
    const session = network.session;
    stopLanPolling();
    try {
      if (network.room) {
        await apiPost(`/api/rooms/${session.roomCode}/leave`, { token: session.token });
      }
    } catch (_) {}
    clearLanSession();
    closeAllDialogs();
    state = null;
    ui.activeAction = null;
    ui.pushPlayerId = null;
    refs.setupScreen.hidden = false;
    refs.gameScreen.hidden = true;
    refs.newGameButton.hidden = true;
    refs.headerStatus.hidden = true;
    renderSetup();
  }

  function clearLanSession() {
    stopLanPolling();
    network.room = null;
    network.session = null;
    network.pendingState = null;
    network.syncing = false;
    network.actionBusy = false;
    persistLanSession();
  }

  function handleResultNewGame() {
    if (!isLanSession()) {
      resetToSetup();
      return;
    }
    if (network.room?.status === "ended" && isRoomHost()) void returnLanToLobby();
  }

  async function returnLanToLobby() {
    if (!isLanSession() || network.room?.status !== "ended" || !isRoomHost() || network.actionBusy) return;
    try {
      await runLanAction(async () => {
        const snapshot = await apiPost(`/api/rooms/${network.room.code}/restart`, {
          token: network.session.token,
          baseRevision: network.room.revision
        });
        applyLanSnapshot(snapshot);
        showToast("已返回大厅，玩家席位已保留。");
        beep("start");
      });
    } catch (_) {}
  }

  async function copyRoomInfo() {
    if (!network.room) return;
    const addresses = shareableLanAddresses();
    const message = [`极速逃脱房间码：${network.room.code}`, ...addresses].join("\n");
    try {
      await navigator.clipboard.writeText(message);
      showToast("房间信息已复制。");
    } catch (_) {
      showToast("浏览器未允许复制，请手动记录房间码。");
    }
  }

  function shareableLanAddresses() {
    const values = [];
    if (location.protocol.startsWith("http") && !["localhost", "127.0.0.1"].includes(location.hostname)) values.push(location.origin);
    for (const address of network.serverInfo?.addresses || []) {
      if (!/\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(address)) values.push(address);
    }
    if (!values.length && location.protocol.startsWith("http")) values.push(location.origin);
    return [...new Set(values)];
  }

  function isLanSession() {
    return ui.playMode === "lan" && Boolean(network.session);
  }

  function isLanLobby() {
    return isLanSession() && network.room?.status === "lobby";
  }

  function isLanGame() {
    return isLanSession() && Boolean(state) && ["playing", "ended"].includes(network.room?.status);
  }

  function isRoomHost() {
    return Boolean(network.room && network.session && network.room.hostPlayerId === network.session.playerId);
  }

  function privatePlayer() {
    return isLanGame() ? playerById(network.session.playerId) : currentPlayer();
  }

  function canControlTurn() {
    if (!isLanGame()) return true;
    return network.online && !network.syncing && !network.pendingState && network.room.status === "playing" &&
      currentPlayer()?.id === network.session.playerId;
  }

  async function runLanAction(callback) {
    if (network.actionBusy) return;
    network.actionBusy = true;
    renderSetup();
    try {
      const result = await callback();
      network.online = true;
      return result;
    } catch (error) {
      handleLanError(error, { clearInvalidSession: true });
      throw error;
    } finally {
      network.actionBusy = false;
      if (state) render();
      else renderSetup();
      scheduleAutoPrepareTurn();
    }
  }

  async function apiGet(pathname) {
    return apiRequest(pathname, { method: "GET" });
  }

  async function apiPost(pathname, body) {
    return apiRequest(pathname, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
  }

  async function apiRequest(pathname, options) {
    const response = await fetch(pathname, { ...options, cache: "no-store" });
    let data = null;
    try { data = await response.json(); } catch (_) {}
    if (!response.ok) {
      const error = new Error(data?.error?.message || `网络请求失败（${response.status}）`);
      error.status = response.status;
      error.code = data?.error?.code;
      error.data = data;
      throw error;
    }
    return data;
  }

  function handleLanError(error, options = {}) {
    if (error?.data?.snapshot) applyLanSnapshot(error.data.snapshot);
    if (error?.status) {
      network.online = true;
      showToast(error.message);
      if (options.clearInvalidSession && error.code === "invalid_session") {
        clearLanSession();
        state = null;
        refs.setupScreen.hidden = false;
        refs.gameScreen.hidden = true;
      }
    } else {
      network.online = false;
      showToast("局域网连接中断，正在重试。");
    }
    if (state) render();
    else renderSetup();
  }

  function applyLanSnapshot(snapshot, options = {}) {
    if (!snapshot?.room || !network.session) return;
    const previousRevision = network.room?.revision ?? -1;
    const previousHostPlayerId = network.room?.hostPlayerId || null;
    const wasInGame = Boolean(state) || ["playing", "ended"].includes(network.room?.status);
    if (snapshot.room.revision < previousRevision) return;
    const remoteAdvance = snapshot.room.revision > previousRevision;
    network.room = snapshot.room;
    network.online = true;
    ui.selectedMode = snapshot.room.config.mode;
    if (MODE_CONFIG[ui.selectedMode].counts.includes(snapshot.room.players.length)) {
      ui.selectedCount = snapshot.room.players.length;
    }
    const me = snapshot.room.players.find(player => player.id === network.session.playerId);
    if (me && (ui.profile.name !== me.name || ui.profile.color !== me.color)) {
      ui.profile = { name: me.name, color: me.color };
      persistUserProfile();
      renderUserProfile();
    }

    if (snapshot.state && snapshot.room.status !== "lobby") {
      if (!options.preserveLocalState && (remoteAdvance || !state)) {
        state = normalizeConfirmedState(JSON.parse(JSON.stringify(snapshot.state)));
        ui.activeAction = null;
        ui.pushPlayerId = null;
        if (refs.choiceDialog.open) refs.choiceDialog.close();
      }
      refs.setupScreen.hidden = true;
      refs.gameScreen.hidden = false;
      refs.newGameButton.hidden = false;
      refs.newGameButton.textContent = "离开";
      refs.headerStatus.hidden = false;
      render();
      if (state?.phase === "ended" && currentResultKey() !== ui.shownResultKey) openResultDialog();
      scheduleAutoPrepareTurn();
    } else {
      network.pendingState = null;
      network.syncing = false;
      state = null;
      ui.activeAction = null;
      ui.pushPlayerId = null;
      if (wasInGame) closeAllDialogs();
      refs.setupScreen.hidden = false;
      refs.gameScreen.hidden = true;
      refs.newGameButton.hidden = true;
      refs.headerStatus.hidden = true;
      renderSetup();
    }
    if (previousHostPlayerId && previousHostPlayerId !== snapshot.room.hostPlayerId && isRoomHost()) {
      showToast("原房主已离开，你现在是房主。");
    }
  }

  function startLanPolling() {
    schedulePoll(NETWORK_POLL_MS);
  }

  function stopLanPolling() {
    clearTimeout(network.pollTimer);
    clearTimeout(network.retryTimer);
    clearTimeout(network.autoPrepareTimer);
    network.pollTimer = null;
    network.retryTimer = null;
    network.autoPrepareTimer = null;
  }

  function schedulePoll(delay = NETWORK_POLL_MS) {
    if (!network.session) return;
    clearTimeout(network.pollTimer);
    network.pollTimer = setTimeout(pollLanRoom, delay);
  }

  async function pollLanRoom() {
    if (!network.session) return;
    if (network.pollInFlight || network.actionBusy || network.syncing || network.pendingState) {
      schedulePoll();
      return;
    }
    network.pollInFlight = true;
    try {
      const snapshot = await apiGet(`/api/rooms/${network.session.roomCode}/snapshot?token=${encodeURIComponent(network.session.token)}`);
      applyLanSnapshot(snapshot);
    } catch (error) {
      handleLanError(error, { clearInvalidSession: true });
    } finally {
      network.pollInFlight = false;
      schedulePoll(document.hidden ? 2200 : NETWORK_POLL_MS);
    }
  }

  function queueLanState() {
    if (!state || !isLanSession()) return;
    network.pendingState = JSON.parse(JSON.stringify(state));
    void flushLanState();
  }

  async function flushLanState() {
    if (network.syncing || !network.pendingState || !network.room || !network.session) return;
    network.syncing = true;
    render();
    try {
      while (network.pendingState) {
        const outgoing = network.pendingState;
        network.pendingState = null;
        try {
          const snapshot = await apiPost(`/api/rooms/${network.room.code}/state`, {
            token: network.session.token,
            baseRevision: network.room.revision,
            state: outgoing
          });
          network.online = true;
          applyLanSnapshot(snapshot, { preserveLocalState: Boolean(network.pendingState) });
        } catch (error) {
          if (error.code === "revision_conflict" && error.data?.snapshot) {
            network.pendingState = null;
            applyLanSnapshot(error.data.snapshot);
            showToast("已载入房间中的最新状态。");
          } else if (!error.status) {
            network.pendingState = null;
            network.online = false;
            showToast("操作尚未确认，正在载入服务器状态。");
            schedulePoll(0);
          } else {
            network.pendingState = null;
            handleLanError(error, { clearInvalidSession: true });
          }
          break;
        }
      }
    } finally {
      network.syncing = false;
      render();
      schedulePoll();
      scheduleAutoPrepareTurn();
    }
  }

  function scheduleAutoPrepareTurn() {
    clearTimeout(network.autoPrepareTimer);
    network.autoPrepareTimer = null;
    if (!isLanGame() || state.phase !== "handoff" || hasPendingForcedEntry() || currentPlayer()?.id !== network.session.playerId) return;
    network.autoPrepareTimer = setTimeout(() => {
      network.autoPrepareTimer = null;
      if (isLanGame() && state.phase === "handoff" && !hasPendingForcedEntry() && canControlTurn()) prepareCurrentTurn();
    }, 80);
  }

  function preservePlayerNames() {
    ui.playerNames = Array.from(refs.playerFields.querySelectorAll("[data-player-name]"), input => input.value.trim());
  }

  function startNewGameFromSetup() {
    preservePlayerNames();
    const names = Array.from({ length: ui.selectedCount }, (_, index) => ui.playerNames[index] || `玩家 ${index + 1}`);
    state = createGame(ui.selectedMode, names);
    ui.activeAction = null;
    ui.pushPlayerId = null;
    refs.setupScreen.hidden = true;
    refs.gameScreen.hidden = false;
    refs.newGameButton.hidden = false;
    refs.headerStatus.hidden = false;
    logEvent(`${MODE_CONFIG[state.mode].name}开始，顺序为 ${orderNames().join("、")}。`);
    commit();
    showPrivacyHandoff(false);
    beep("start");
  }

  function createGame(mode, participants) {
    const maxRounds = MODE_CONFIG[mode].rounds(participants.length);
    const players = participants.map((participant, index) => ({
      id: typeof participant === "string" ? `p${index + 1}` : participant.id,
      name: typeof participant === "string" ? participant : participant.name,
      color: typeof participant === "string" ? PLAYER_COLORS[index] : participant.color,
      position: 12,
      alive: true,
      escaped: false,
      identity: null,
      identityPublic: mode === "race" || mode === "classic",
      inventory: [],
      treasureClaimed: false,
      treasureDeadline: null,
      kitchenMoveProgress: 0,
      nextTurnEffect: null,
      inspectedRound: 0,
      wardActive: false,
      suspendedRound: null,
      roomEffectImmunityUid: null,
      extraActionsPending: 0
    }));

    assignIdentities(players, mode);
    const turnOrder = shuffle(players.map(player => player.id));
    const availableItems = mode === "classic" ? ITEMS : ITEMS.filter(item => item.set === "digital");
    return {
      version: SAVE_VERSION,
      mode,
      maxRounds,
      roundsLeft: maxRounds,
      roundNumber: 1,
      board: createBoard(),
      players,
      itemDeck: shuffle(availableItems.map(item => item.id)),
      itemDiscard: [],
      turnOrder,
      turnIndex: 0,
      phase: "handoff",
      dice: [],
      rerollsUsed: 0,
      turnConfig: null,
      actionsPerformed: 0,
      turnStartedOnExit: false,
      isExtraAction: false,
      escapeLock: null,
      exitRevealed: false,
      ghostRevealed: false,
      forced: null,
      forcedQueue: [],
      roundEndPending: false,
      logs: [],
      result: null,
      soundOn: ui.soundOn,
      updatedAt: Date.now()
    };
  }

  function assignIdentities(players, mode) {
    if (mode === "race" || mode === "classic") {
      players.forEach(player => { player.identity = { role: "escapee", label: "逃脱者", team: null }; });
      return;
    }
    if (mode === "team") {
      const half = players.length / 2;
      const cards = shuffle([
        ...Array.from({ length: half }, (_, index) => ({ role: "team", team: "A", label: `A 组逃脱者 ${index + 1}` })),
        ...Array.from({ length: half }, (_, index) => ({ role: "team", team: "B", label: `B 组逃脱者 ${index + 1}` }))
      ]);
      players.forEach((player, index) => { player.identity = cards[index]; });
      return;
    }
    const cards = shuffle([
      { role: "ghost", team: null, label: "内鬼" },
      ...Array.from({ length: players.length - 1 }, () => ({ role: "escapee", team: null, label: "逃脱者" }))
    ]);
    players.forEach((player, index) => { player.identity = cards[index]; });
  }

  function createBoard() {
    const pool = createRoomPool();
    const innerPositions = [];
    const outerPositions = [];
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 5; col++) {
        const index = row * 5 + col;
        const distance = Math.max(Math.abs(row - 2), Math.abs(col - 2));
        if (distance === 1) innerPositions.push(index);
        if (distance === 2) outerPositions.push(index);
      }
    }
    const shuffledPool = shuffle(pool);
    const innerRooms = shuffledPool.splice(0, 8);
    const outerRooms = shuffle([...shuffledPool.splice(0, 15), makeRoom({
      id: "exit", art: "exit", name: "出口", symbol: "⇱", doors: [1, 0, 0, 0], category: "exit", searchable: false,
      description: "从这里完成逃脱。"
    })]);
    const board = Array(25).fill(null);
    board[12] = makeRoom({ id: "lobby", art: "lobby", name: "正厅", symbol: "◎", doors: [1, 1, 1, 1], category: "lobby", searchable: false, description: "所有玩家的起点。" }, true);
    innerPositions.forEach((position, index) => { board[position] = innerRooms[index]; });
    outerPositions.forEach((position, index) => { board[position] = outerRooms[index]; });
    return board;
  }

  function createRoomPool() {
    const effects = SPECIAL_ROOMS.flatMap(room => Array.from(
      { length: room.copies },
      () => makeRoom({ ...room, category: "effect" })
    ));
    const corridors = CORRIDOR_PATTERNS.flatMap((pattern, patternIndex) => Array.from(
      { length: pattern.copies },
      (_, copyIndex) => makeRoom({
        ...pattern,
        id: `corridor-${patternIndex + 1}-${copyIndex + 1}`,
        category: "corridor",
        description: "没有特殊效果。"
      })
    ));
    return [...effects, ...corridors];
  }

  function makeRoom(definition, revealed = false) {
    return {
      uid: `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
      id: definition.id,
      art: definition.art,
      name: definition.name,
      symbol: definition.symbol,
      baseDoors: [...definition.doors],
      rotation: 0,
      oriented: revealed,
      category: definition.category,
      searchable: Boolean(definition.searchable),
      description: definition.description,
      revealed
    };
  }

  function makeDestroyedSpace() {
    return {
      uid: `void-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
      id: "void",
      art: "void",
      name: "炸毁空格",
      symbol: "",
      baseDoors: [0, 0, 0, 0],
      rotation: 0,
      oriented: true,
      category: "void",
      searchable: false,
      description: "该房间已被炸毁，永久不能进入或交互。",
      revealed: true,
      destroyed: true
    };
  }

  function continueSavedGame() {
    const saved = readSavedGame();
    if (!saved) {
      refs.continueButton.hidden = true;
      showToast("没有可继续的存档。");
      return;
    }
    ui.playMode = "local";
    state = saved;
    ui.soundOn = state.soundOn !== false;
    ui.activeAction = null;
    ui.pushPlayerId = null;
    refs.setupScreen.hidden = true;
    refs.gameScreen.hidden = false;
    refs.newGameButton.hidden = false;
    refs.newGameButton.textContent = "新游戏";
    refs.headerStatus.hidden = false;
    refs.resultNewGameButton.textContent = "再来一局";
    render();
    if (state.phase !== "ended") showPrivacyHandoff(true);
    else openResultDialog();
  }

  function requestNewGame() {
    if (isLanSession()) {
      void leaveLanRoom(true);
      return;
    }
    if (!state || window.confirm("结束当前游戏并返回设置？当前存档会被覆盖。")) resetToSetup();
  }

  function resetToSetup() {
    closeAllDialogs();
    state = null;
    ui.activeAction = null;
    ui.pushPlayerId = null;
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    refs.setupScreen.hidden = false;
    refs.gameScreen.hidden = true;
    refs.newGameButton.hidden = true;
    refs.newGameButton.textContent = "新游戏";
    refs.headerStatus.hidden = true;
    refs.resultNewGameButton.textContent = "再来一局";
    refs.continueButton.hidden = !hasSavedGame();
    renderSetup();
  }

  function showPrivacyHandoff(resume) {
    if (isLanGame()) {
      scheduleAutoPrepareTurn();
      return;
    }
    if (!state || state.phase === "ended") return;
    const player = currentPlayer();
    if (!player) return;
    ui.resumeAfterPrivacy = resume;
    refs.privacyTitle.textContent = `请交给${player.name}`;
    refs.privacyText.textContent = resume ? "确认其他玩家移开视线后，继续未完成的回合。" : "确认其他玩家移开视线后，开始你的回合。";
    refs.privacyConfirmButton.textContent = `我是${player.name}`;
    showModal(refs.privacyDialog);
  }

  function confirmPrivacyHandoff() {
    refs.privacyDialog.close();
    if (state.phase === "handoff") prepareCurrentTurn();
    else render();
  }

  function prepareCurrentTurn(options = {}) {
    if (!state || hasPendingForcedEntry()) return;
    if (isLanGame() && !canControlTurn()) return;
    const player = currentPlayer();
    if (!player || !player.alive || player.escaped) {
      endTurn();
      return;
    }
    const extraAction = Boolean(options.extraAction);
    if (!extraAction && state.escapeLock?.playerId === player.id && state.roundNumber >= state.escapeLock.expiresRound) {
      state.escapeLock = null;
      logEvent(`${player.name}的门锁效果结束。`);
    }
    if (!extraAction && player.suspendedRound === state.roundNumber) {
      state.phase = "skipped";
      state.dice = [];
      state.turnConfig = null;
      state.actionsPerformed = 0;
      state.isExtraAction = false;
      logEvent(`${player.name}受到迷魂喷雾影响，本回合暂停行动。`);
      commit();
      return;
    }
    let maxRerolls = 1;
    let diceCount = 3;
    let duplicateDeath = false;
    const effect = extraAction ? null : player.nextTurnEffect;
    if (effect === "lounge") {
      maxRerolls = 0;
      duplicateDeath = true;
    } else if (effect === "dining") {
      maxRerolls = 0;
    } else if (effect === "gameroom") {
      maxRerolls = 2;
    }
    if (player.identity.role === "ghost" && state.ghostRevealed && effect !== "lounge") maxRerolls = Math.max(maxRerolls, 2);
    if (!extraAction) player.nextTurnEffect = null;
    if (extraAction) maxRerolls = 0;
    state.turnConfig = { maxRerolls, diceCount, duplicateDeath };
    state.rerollsUsed = 0;
    state.dice = [];
    state.actionsPerformed = 0;
    state.turnStartedOnExit = roomAt(player.position)?.id === "exit";
    state.isExtraAction = extraAction;
    state.phase = "awaitingRoll";
    logEvent(extraAction ? `${player.name}开始能量饮料提供的额外行动。` : `轮到${player.name}行动。`);
    commit();
  }

  function rollInitialDice() {
    if (!state || state.phase !== "awaitingRoll" || hasPendingForcedEntry() || !canControlTurn()) return;
    const count = state.turnConfig?.diceCount || 3;
    state.dice = Array.from({ length: count }, (_, index) => makeDie(index));
    state.phase = "acting";
    state.rerollsUsed = 0;
    logEvent(`${currentPlayer().name}掷出：${state.dice.map(die => ACTIONS[die.face].name).join("、")}。`);
    beep("roll");
    if (state.turnConfig?.duplicateDeath && hasDuplicateDice()) {
      killPlayer(currentPlayer(), "宰客的客厅出现了相同指令");
    }
    commit();
  }

  function makeDie(index) {
    const faces = DIE_SETS[index % DIE_SETS.length];
    return { face: faces[randomInt(faces.length)], used: false, selected: false, fromBlank: false };
  }

  function toggleDieSelection(index) {
    if (!canReroll()) return;
    const die = state.dice[index];
    if (!die || die.used) return;
    die.selected = !die.selected;
    renderDice();
  }

  function canReroll() {
    return Boolean(canControlTurn() && state && state.phase === "acting" && state.actionsPerformed === 0 &&
      !hasPendingForcedEntry() && state.dice.every(die => !die.used) &&
      state.rerollsUsed < (state.turnConfig?.maxRerolls ?? 1));
  }

  function rerollSelectedDice() {
    if (!canReroll()) return;
    const selected = state.dice.map((die, index) => die.selected ? index : -1).filter(index => index >= 0);
    if (!selected.length) {
      showToast("先点选要重掷的骰子。");
      return;
    }
    selected.forEach(index => { state.dice[index] = makeDie(index); });
    state.rerollsUsed++;
    logEvent(`${currentPlayer().name}重掷 ${selected.length} 枚骰子：${state.dice.map(die => ACTIONS[die.face].name).join("、")}。`);
    beep("roll");
    if (state.turnConfig?.duplicateDeath && hasDuplicateDice()) killPlayer(currentPlayer(), "宰客的客厅出现了相同指令");
    commit();
  }

  function hasDuplicateDice() {
    const faces = state.dice.map(die => die.face);
    return new Set(faces).size !== faces.length;
  }

  function selectAction(type) {
    if (!canUseAction(type)) return;
    beep("tick");
    const player = currentPlayer();
    const room = roomAt(player.position);
    if (type === "move" && room?.id === "kitchen" && !ignoresCurrentRoomEffect(player) && player.kitchenMoveProgress < 1) {
      consumeDiceCommands("move", 1);
      player.kitchenMoveProgress = 1;
      logEvent(`${player.name}为离开迷失的厨房累计了一个移动（1 / 2）。`);
      afterAction();
      return;
    }
    if (type === "search") {
      if (!isSearchableRoom(room)) return;
      consumeDiceCommands("search", 1);
      drawItem(currentPlayer(), false);
      afterAction();
      return;
    }
    if (type === "push") {
      choosePlayerToPush();
      return;
    }
    ui.activeAction = { source: "dice", type };
    ui.pushPlayerId = null;
    render();
  }

  function canUseAction(type) {
    if (!canActNow()) return false;
    const player = currentPlayer();
    const room = roomAt(player.position);
    if (room?.id === "track" && !ignoresCurrentRoomEffect(player) && type !== "move") return false;
    if (availableDiceCount(type) < 1) return false;
    if (type === "peek") return (room?.id !== "avroom" || ignoresCurrentRoomEffect(player)) && adjacentIndices(player.position).some(index => !state.board[index].revealed);
    if (type === "move") {
      if (room?.id === "kitchen" && !ignoresCurrentRoomEffect(player) && player.kitchenMoveProgress < 1) return true;
      return validMoveTargets(player).length > 0;
    }
    if (type === "search") return isSearchableRoom(room) && state.itemDeck.length > 0;
    if (type === "rotate") return rotatableIndices().length > 0;
    if (type === "push") return state.roundNumber > 1 && pushablePlayers().length > 0;
    if (type === "swap") return swappableIndices(player).length > 0;
    return false;
  }

  function canActNow() {
    if (!canControlTurn() || !state || state.phase !== "acting" || hasPendingForcedEntry() || state.result) return false;
    const player = currentPlayer();
    if (!player?.alive || player.escaped) return false;
    return roomAt(player.position)?.id !== "toilet" || ignoresCurrentRoomEffect(player) || state.actionsPerformed < 1;
  }

  function choosePlayerToPush() {
    const choices = pushablePlayers().map(player => ({
      label: player.name,
      detail: "与当前玩家位于同一房间",
      value: player.id
    }));
    openChoice({
      eyebrow: "推人",
      title: "选择要推动的玩家",
      description: "选定玩家后，再在棋盘上选择目标房间。",
      choices,
      onChoose: playerId => {
        ui.pushPlayerId = playerId;
        ui.activeAction = { source: "dice", type: "push" };
        render();
      }
    });
  }

  function pushablePlayers() {
    const player = currentPlayer();
    return state.players.filter(other => other.id !== player.id && other.alive && !other.escaped &&
      other.position === player.position && validMoveTargets(other, { forPush: true }).length > 0);
  }

  function handleBoardClick(index) {
    if (!state) return;
    if (!state.forced && !ui.activeAction) {
      if (state.board[index]?.revealed && !isDestroyedSpace(state.board[index])) showRoomDetails(index);
      return;
    }
    if (state.result || !canControlTurn()) return;
    if (state.forced?.type === "cellar") {
      resolveCellarSwap(index);
      return;
    }
    if (!ui.activeAction) return;
    const targets = targetIndices();
    if (!targets.includes(index)) return;
    const action = ui.activeAction;
    if (action.type === "peek" || action.type === "studyPeek" || action.type === "item-flashlight") {
      performPeek(index, action);
    } else if (["move", "item-key", "item-rope", "item-spray", "item-bomb", "item-detector"].includes(action.type)) {
      beginMove(index, action);
    } else if (action.type === "rotate" || action.type === "item-crowbar") {
      chooseRoomRotation(index, action);
    } else if (action.type === "push") {
      beginPush(index);
    } else if (action.type === "swap") {
      chooseSwapRotations(index);
    }
  }

  function targetIndices() {
    if (!state || !canControlTurn()) return [];
    if (state.forced?.type === "cellar") return state.board.map((room, index) => !room.revealed && index !== state.forced.sourceIndex ? index : -1).filter(index => index >= 0);
    if (!ui.activeAction) return [];
    const player = currentPlayer();
    const type = ui.activeAction.type;
    if (type === "peek") return adjacentIndices(player.position).filter(index => !state.board[index].revealed);
    if (type === "studyPeek" || type === "item-flashlight") return state.board.map((room, index) => !room.revealed ? index : -1).filter(index => index >= 0);
    if (type === "move") return validMoveTargets(player);
    if (["item-spray", "item-bomb", "item-detector"].includes(type)) return validMoveTargets(player);
    if (type === "item-key") {
      if (roomAt(player.position)?.id === "kitchen" && !ignoresCurrentRoomEffect(player)) return [];
      const adjacent = adjacentIndices(player.position).filter(index => !isDestroyedSpace(state.board[index]));
      return roomAt(player.position)?.id === "track" && !ignoresCurrentRoomEffect(player) ? adjacent.filter(index => !isOccupied(index, player.id)) : adjacent;
    }
    if (type === "item-rope") return validMoveTargets(player, { ignoreKitchen: true });
    if (type === "rotate" || type === "item-crowbar") return rotatableIndices();
    if (type === "push") {
      const pushed = playerById(ui.pushPlayerId);
      return pushed ? validMoveTargets(pushed, { forPush: true }) : [];
    }
    if (type === "swap") return swappableIndices(player);
    return [];
  }

  function performPeek(index, action) {
    const room = state.board[index];
    if (action.source === "dice") consumeDiceCommands("peek", 1);
    if (action.type === "studyPeek" && !consumeSelectedCommands(action.dieIndices)) {
      clearActiveAction();
      return;
    }
    if (action.source === "item") consumeItem(currentPlayer(), action.itemId);
    logEvent(`${currentPlayer().name}窥视了一个未翻开的房间。`);
    showRoomPreview(room);
    ui.activeAction = null;
    afterAction();
  }

  function beginMove(index, action) {
    const player = currentPlayer();
    const room = state.board[index];
    const ignoreDoors = action.type === "item-key";
    if (!room.revealed) {
      const directionFromOrigin = directionBetween(index, player.position);
      const requiredDoor = ignoreDoors || directionFromOrigin == null ? null : directionFromOrigin;
      chooseRevealRotation(index, requiredDoor, () => performMove(player, index, action));
      return;
    }
    performMove(player, index, action);
  }

  function performMove(player, targetIndex, action) {
    const fromIndex = player.position;
    const fromRoom = state.board[fromIndex];
    const targetRoom = state.board[targetIndex];
    const timedMoveItem = ["item-spray", "item-bomb", "item-detector"].includes(action.type);
    if (action.source === "dice") {
      consumeDiceCommands("move", 1);
    } else if (timedMoveItem) {
      consumeDiceCommands("move", 1);
      consumeItem(player, action.itemId);
    } else {
      consumeItem(player, action.itemId);
    }
    if (fromRoom.id === "kitchen") player.kitchenMoveProgress = 0;
    if (player.roomEffectImmunityUid === fromRoom.uid) player.roomEffectImmunityUid = null;
    if (action.type === "item-detector") player.roomEffectImmunityUid = targetRoom.uid;
    if (action.type === "item-spray") {
      const affected = state.players.filter(other => other.id !== player.id && other.alive && !other.escaped && other.position === targetIndex);
      affected.forEach(other => { other.suspendedRound = state.roundNumber; });
      if (affected.length) logEvent(`${affected.map(other => other.name).join("、")}受到迷魂喷雾影响，本回合暂停行动。`);
    }
    player.position = targetIndex;
    if (fromRoom.id === "storage") player.treasureDeadline = null;
    logEvent(`${player.name}移动到${targetRoom.name}。`);
    if (action.type === "item-bomb") {
      state.board[fromIndex] = makeDestroyedSpace();
      logEvent(`${player.name}用炸弹摧毁了${fromRoom.name}，该网格永久封闭。`);
    } else {
      cleanupVacatedBasement(fromIndex);
    }
    ui.activeAction = null;
    applyRoomEntry(player, targetIndex);
    afterAction();
  }

  function beginPush(index) {
    const pushed = playerById(ui.pushPlayerId);
    if (!pushed) return;
    const room = state.board[index];
    if (!room.revealed) {
      const requiredDoor = directionBetween(index, pushed.position);
      chooseRevealRotation(index, requiredDoor, () => performPush(pushed, index));
      return;
    }
    performPush(pushed, index);
  }

  function performPush(pushed, targetIndex) {
    const fromIndex = pushed.position;
    const fromRoom = state.board[fromIndex];
    consumeDiceCommands("push", 1);
    if (fromRoom.id === "kitchen") pushed.kitchenMoveProgress = 0;
    if (pushed.roomEffectImmunityUid === fromRoom.uid) pushed.roomEffectImmunityUid = null;
    pushed.position = targetIndex;
    if (fromRoom.id === "storage") pushed.treasureDeadline = null;
    logEvent(`${currentPlayer().name}把${pushed.name}推到${state.board[targetIndex].name}。`);
    cleanupVacatedBasement(fromIndex);
    ui.activeAction = null;
    ui.pushPlayerId = null;
    applyRoomEntry(pushed, targetIndex);
    afterAction();
  }

  function chooseRevealRotation(index, requiredDoor, callback) {
    const room = state.board[index];
    const validRotations = [0, 1, 2, 3].filter(rotation => requiredDoor == null || rotatedDoors(room.baseDoors, rotation)[requiredDoor]);
    openChoice({
      eyebrow: "翻开房间",
      title: room.name,
      description: requiredDoor == null ? "选择放置方向。" : `选择一个能从${DIRECTIONS[requiredDoor].name}侧进入的方向。`,
      choices: roomRotationChoices(room, validRotations),
      cancelable: false,
      onChoose: rotation => {
        room.rotation = Number(rotation);
        room.oriented = true;
        revealRoom(index);
        callback();
      }
    });
  }

  function chooseRoomRotation(index, action) {
    const room = state.board[index];
    openChoice({
      eyebrow: action.source === "item" ? "使用道具" : "转向",
      title: `改变${room.name}的方向`,
      description: "选择新的房门朝向。",
      choices: roomRotationChoices(room),
      onChoose: rotation => {
        room.rotation = Number(rotation);
        room.oriented = true;
        if (action.source === "dice") consumeDiceCommands("rotate", 1);
        else consumeItem(currentPlayer(), action.itemId);
        logEvent(`${currentPlayer().name}改变了${room.name}的方向。`);
        ui.activeAction = null;
        afterAction();
      }
    });
  }

  function chooseSwapRotations(targetIndex) {
    const sourceIndex = currentPlayer().position;
    const sourceRoom = state.board[sourceIndex];
    const targetRoom = state.board[targetIndex];
    openChoice({
      eyebrow: "交换房间",
      title: `设置${sourceRoom.name}的方向`,
      description: "房间交换后使用这个方向。",
      choices: swapRotationChoices(sourceRoom),
      onChoose: sourceRotation => {
        if (!targetRoom.revealed) {
          performRoomSwap(sourceIndex, targetIndex, Number(sourceRotation), null);
          return;
        }
        openChoice({
          eyebrow: "交换房间",
          title: `设置${targetRoom.name}的方向`,
          description: "这是交换后第二个房间的方向。",
          choices: swapRotationChoices(targetRoom),
          onChoose: targetRotation => performRoomSwap(sourceIndex, targetIndex, Number(sourceRotation), Number(targetRotation))
        });
      }
    });
  }

  function performRoomSwap(sourceIndex, targetIndex, sourceRotation, targetRotation) {
    const sourceRoom = state.board[sourceIndex];
    const targetRoom = state.board[targetIndex];
    sourceRoom.rotation = resolvedSwapRotation(sourceRoom, sourceRotation);
    sourceRoom.oriented = true;
    if (targetRotation != null) {
      targetRoom.rotation = resolvedSwapRotation(targetRoom, targetRotation);
      targetRoom.oriented = true;
    }
    state.board[sourceIndex] = targetRoom;
    state.board[targetIndex] = sourceRoom;
    state.players.forEach(player => {
      if (player.position === sourceIndex) player.position = targetIndex;
      else if (player.position === targetIndex) player.position = sourceIndex;
    });
    consumeDiceCommands("swap", 1);
    logEvent(`${currentPlayer().name}交换了两个相邻房间。`);
    ui.activeAction = null;
    afterAction();
  }

  function swapRotationChoices(room) {
    if (room.id === "basement") return roomRotationChoices(room, [room.rotation]);
    return roomRotationChoices(room);
  }

  function resolvedSwapRotation(room, requestedRotation) {
    return room.id === "basement" ? room.rotation : Number(requestedRotation);
  }

  function resolveCellarSwap(targetIndex) {
    const forced = state.forced;
    if (!forced) return;
    if (!isValidForcedEntry(forced)) {
      state.forced = null;
      activateNextForcedEntry();
      commit();
      return;
    }
    if (!targetIndices().includes(targetIndex)) return;
    const player = playerById(forced.playerId);
    const sourceIndex = forced.sourceIndex;
    const hiddenRoom = state.board[targetIndex];
    openChoice({
      eyebrow: "迷幻酒窖",
      title: `翻开${hiddenRoom.name}`,
      description: "这是房间首次翻开，请确定它的朝向。",
      choices: roomRotationChoices(hiddenRoom),
      cancelable: false,
      onChoose: rotation => {
        hiddenRoom.rotation = Number(rotation);
        hiddenRoom.oriented = true;
        revealRoom(targetIndex);
        const cellar = state.board[sourceIndex];
        state.board[sourceIndex] = hiddenRoom;
        state.board[targetIndex] = cellar;
        state.forced = null;
        logEvent(`${player.name}触发迷幻酒窖，换来了${hiddenRoom.name}。`);
        applyRoomEntry(player, sourceIndex);
        activateNextForcedEntry();
        commit();
      }
    });
  }

  function applyRoomEntry(player, index) {
    if (!player.alive || player.escaped) return;
    const room = state.board[index];
    const protectedFromRoom = ignoresCurrentRoomEffect(player);
    if (!protectedFromRoom && room.id === "bathroom") {
      const count = player.inventory.length;
      if (count) {
        state.itemDeck.push(...player.inventory);
        player.inventory = [];
        state.itemDeck = shuffle(state.itemDeck);
        logEvent(`${player.name}在净身的浴室失去了 ${count} 张道具。`);
      }
    } else if (!protectedFromRoom && room.id === "bedroom" && player.inventory.length) {
      killPlayer(player, "携带道具进入长眠的睡房");
    } else if (!protectedFromRoom && room.id === "storage" && !player.treasureClaimed) {
      player.treasureClaimed = true;
      player.treasureDeadline = state.roundNumber + 1;
      drawItem(player, true);
      logEvent(`${player.name}必须在第 ${player.treasureDeadline} 回合结束前离开宝藏的杂物间。`);
    } else if (!protectedFromRoom && room.id === "cellar") {
      const hiddenTargets = state.board.some((candidate, candidateIndex) => !candidate.revealed && candidateIndex !== index);
      if (hiddenTargets) {
        enqueueForcedEntry({ type: "cellar", playerId: player.id, sourceIndex: index });
        logEvent(`${player.name}必须为迷幻酒窖选择一个未翻房间。`);
      }
    }
    if (room.id === "exit") {
      if (state.mode === "team") player.identityPublic = true;
      if (state.mode === "classic" && player.inventory.includes("escape-key")) {
        if (isEscapeLocked()) {
          logEvent(`${player.name}携带钥匙抵达出口，但门锁阻止了逃脱。`);
        } else {
          completeSoloEscape(player, "使用钥匙抵达出口后立即逃脱。", "钥匙逃脱");
          return;
        }
      }
      evaluateWin();
    }
  }

  function enqueueForcedEntry(entry) {
    if (!Array.isArray(state.forcedQueue)) state.forcedQueue = [];
    if (!state.forced) state.forced = entry;
    else state.forcedQueue.push(entry);
  }

  function activateNextForcedEntry() {
    if (!Array.isArray(state.forcedQueue)) state.forcedQueue = [];
    while (!state.forced && state.forcedQueue.length) {
      const next = state.forcedQueue.shift();
      if (isValidForcedEntry(next)) state.forced = next;
    }
  }

  function isValidForcedEntry(entry, gameState = state) {
    if (entry?.type !== "cellar" || typeof entry.playerId !== "string" || !Number.isInteger(entry.sourceIndex) ||
        !Array.isArray(gameState?.board) || !Array.isArray(gameState?.players)) return false;
    const player = gameState.players.find(candidate => candidate?.id === entry.playerId);
    const sourceRoom = gameState.board[entry.sourceIndex];
    return Boolean(player?.alive && !player.escaped && player.position === entry.sourceIndex &&
      sourceRoom?.id === "cellar" && sourceRoom.revealed &&
      gameState.board.some((room, index) => room && !room.revealed && index !== entry.sourceIndex));
  }

  function hasPendingForcedEntry() {
    return Boolean(state?.forced || state?.forcedQueue?.length);
  }

  function revealRoom(index) {
    const room = state.board[index];
    if (room.revealed) return;
    if (!room.oriented) {
      room.rotation = 0;
      room.oriented = true;
    }
    room.revealed = true;
    logEvent(`${room.name}被翻开。`);
    onRoomRevealed(room);
  }

  function onRoomRevealed(room) {
    if (room.id === "exit" && !state.exitRevealed) {
      state.exitRevealed = true;
      logEvent("出口已经出现！");
      showToast("出口已经出现！");
      beep("reveal");
      revealGhostIfNeeded();
    }
  }

  function cleanupVacatedBasement(index) {
    const room = state.board[index];
    if (room?.id !== "basement") return;
    const occupied = state.players.some(player => player.alive && !player.escaped && player.position === index);
    if (!occupied) {
      room.revealed = false;
      room.oriented = false;
      room.rotation = 0;
      logEvent("消失的地下室无人停留，重新盖回。 ");
    }
  }

  function drawItem(player, treasure) {
    if (!state.itemDeck.length) {
      logEvent(`${player.name}尝试抓取道具，但牌库已空。`);
      return;
    }
    const itemId = state.itemDeck.pop();
    player.inventory.push(itemId);
    logEvent(`${player.name}${treasure ? "从宝藏中" : "搜查并"}获得一张道具。`);
    if (itemId === "escape-key") logEvent(`${player.name}公开了刚刚获得的钥匙。`);
    beep("item");
  }

  function useItem(itemId) {
    const player = currentPlayer();
    const item = itemById(itemId);
    if (!player || !item || !player.inventory.includes(itemId) || !canUseItem(item)) return;
    if (item.kind === "passive") return;
    if (item.id === "compass") {
      const candidates = state.dice.map((die, index) => !die.used && die.face !== "move" ? index : -1).filter(index => index >= 0);
      openChoice({
        eyebrow: "使用道具",
        title: "选择要改变的骰子",
        description: "该骰子将变为移动指令。",
        choices: candidates.map(index => ({ label: `骰子 ${index + 1}：${ACTIONS[state.dice[index].face].name}`, detail: "改为移动", value: index })),
        onChoose: index => {
          state.dice[Number(index)].face = "move";
          state.dice[Number(index)].fromBlank = false;
          consumeItem(player, item.id);
          logEvent(`${player.name}用应急指南针取得了一个移动指令。`);
          afterAction();
        }
      });
      return;
    }
    if (item.id === "radio") {
      const choices = state.players.filter(other => other.id !== player.id && other.alive && !other.escaped).map(other => ({
        label: other.name,
        detail: state.board[other.position].revealed ? state.board[other.position].name : "未翻开的房间",
        value: other.id
      }));
      openChoice({
        eyebrow: "使用道具",
        title: "选择交换位置的玩家",
        description: "两名玩家会立即进入对方所在的房间并结算效果。",
        choices,
        onChoose: otherId => performRadioSwap(player, playerById(otherId), item.id)
      });
      return;
    }
    if (item.id === "dagger") {
      const choices = daggerTargets(player).map(other => ({
        label: other.name,
        detail: "与当前玩家位于同一房间",
        value: other.id
      }));
      openChoice({
        eyebrow: "使用匕首",
        title: "选择一名同房玩家",
        description: "目标将立即进行死亡结算。",
        choices,
        onChoose: otherId => {
          const target = playerById(otherId);
          consumeItem(player, item.id);
          logEvent(`${player.name}对${target?.name || "一名玩家"}使用了匕首。`);
          killPlayer(target, `被${player.name}使用匕首攻击`);
          afterAction();
        }
      });
      return;
    }
    if (item.id === "energy-drink") {
      consumeItem(player, item.id);
      player.extraActionsPending++;
      logEvent(`${player.name}获得了一次不可重投的额外行动。`);
      afterAction();
      return;
    }
    if (item.id === "door-lock") {
      consumeItem(player, item.id);
      state.escapeLock = { playerId: player.id, expiresRound: state.roundNumber + 1 };
      logEvent(`${player.name}使用门锁，所有玩家暂时不能逃脱。`);
      afterAction();
      return;
    }
    ui.activeAction = { source: "item", type: `item-${item.id}`, itemId: item.id };
    render();
  }

  function canUseItem(item) {
    if (!canActNow()) return false;
    const player = currentPlayer();
    const room = roomAt(player.position);
    if (item.id === "compass") return state.dice.some(die => !die.used && die.face !== "move");
    if (item.id === "flashlight") return (room?.id !== "avroom" || ignoresCurrentRoomEffect(player)) && state.board.some(candidate => !candidate.revealed);
    if (item.id === "key") {
      if (room?.id === "kitchen" && !ignoresCurrentRoomEffect(player)) return false;
      return adjacentIndices(player.position).some(index => !isDestroyedSpace(state.board[index]) &&
        (room?.id !== "track" || ignoresCurrentRoomEffect(player) || !isOccupied(index, player.id)));
    }
    if (item.id === "crowbar") return rotatableIndices().length > 0;
    if (item.id === "rope") return validMoveTargets(player, { ignoreKitchen: true }).length > 0;
    if (["spray", "bomb", "detector"].includes(item.id)) return canUseTimedMoveItem(player, item.id);
    if (item.id === "dagger") return daggerTargets(player).length > 0;
    if (item.id === "energy-drink" || item.id === "door-lock") return true;
    if (item.kind === "passive") return false;
    if (item.id === "radio") return state.players.some(other => other.id !== player.id && other.alive && !other.escaped);
    return false;
  }

  function consumeItem(player, itemId, countAsAction = true) {
    const index = player.inventory.indexOf(itemId);
    if (index >= 0) player.inventory.splice(index, 1);
    state.itemDiscard.push(itemId);
    if (countAsAction) state.actionsPerformed++;
    logEvent(`${player.name}使用了${itemById(itemId).name}。`);
  }

  function canUseTimedMoveItem(player, itemId) {
    const room = roomAt(player.position);
    if (availableDiceCount("move") < 1 || !validMoveTargets(player).length) return false;
    if (room?.id === "toilet" && !ignoresCurrentRoomEffect(player)) return false;
    if (room?.id === "kitchen" && !ignoresCurrentRoomEffect(player) && player.kitchenMoveProgress < 1) return false;
    if (itemId === "bomb" && (room?.id === "lobby" || room?.id === "exit" || isOccupied(player.position, player.id))) return false;
    return true;
  }

  function daggerTargets(player) {
    return state.players.filter(other => other.id !== player.id && other.alive && !other.escaped && other.position === player.position);
  }

  function performRadioSwap(player, other, itemId) {
    if (!other) return;
    const firstPosition = player.position;
    const secondPosition = other.position;
    const firstRoom = state.board[firstPosition];
    const secondRoom = state.board[secondPosition];
    if (firstRoom.id === "kitchen") player.kitchenMoveProgress = 0;
    if (secondRoom.id === "kitchen") other.kitchenMoveProgress = 0;
    if (player.roomEffectImmunityUid === firstRoom.uid) player.roomEffectImmunityUid = null;
    if (other.roomEffectImmunityUid === secondRoom.uid) other.roomEffectImmunityUid = null;
    player.position = secondPosition;
    other.position = firstPosition;
    if (firstRoom.id === "storage") player.treasureDeadline = null;
    if (secondRoom.id === "storage") other.treasureDeadline = null;
    consumeItem(player, itemId);
    logEvent(`${player.name}与${other.name}交换了位置。`);
    cleanupVacatedBasement(firstPosition);
    cleanupVacatedBasement(secondPosition);
    applyRoomEntry(player, player.position);
    applyRoomEntry(other, other.position);
    afterAction();
  }

  function runSpecialAction(type) {
    if (type === "blank") chooseGhostBlank();
    else if (type === "study") {
      chooseStudyCommands();
    } else if (type === "escape") attemptEscape();
  }

  function chooseStudyCommands() {
    if (!canStartStudyPeek()) return;
    openChoice({
      eyebrow: "偷窥的书房",
      title: "选择第一个要取消的指令",
      description: "被选中的两个骰子会在完成窥视时一并消耗。",
      choices: studyCommandChoices(),
      onChoose: firstIndex => {
        const first = Number(firstIndex);
        if (!isUnusedDie(first)) return;
        openChoice({
          eyebrow: "偷窥的书房",
          title: "选择第二个要取消的指令",
          description: "确认后，再选择一个未翻开的房间进行窥视。",
          choices: studyCommandChoices([first]),
          onChoose: secondIndex => {
            const dieIndices = [first, Number(secondIndex)];
            if (activateStudyPeek(dieIndices)) render();
          }
        });
      }
    });
  }

  function canStartStudyPeek(dieIndices = null) {
    const player = currentPlayer();
    if (!canActNow() || roomAt(player?.position)?.id !== "study" || ignoresCurrentRoomEffect(player)) return false;
    if (!state.board.some(room => !room.revealed)) return false;
    if (!dieIndices) return unusedDiceCount() >= 2;
    return dieIndices.length === 2 && new Set(dieIndices).size === 2 && dieIndices.every(isUnusedDie);
  }

  function activateStudyPeek(dieIndices) {
    if (!canStartStudyPeek(dieIndices)) return false;
    ui.activeAction = { source: "special", type: "studyPeek", dieIndices: [...dieIndices] };
    return true;
  }

  function studyCommandChoices(excludedIndices = []) {
    const excluded = new Set(excludedIndices);
    return state.dice.map((die, index) => !die.used && !excluded.has(index) ? {
      label: `骰子 ${index + 1}：${ACTIONS[die.face].name}`,
      detail: "取消这个尚未执行的指令",
      value: index
    } : null).filter(Boolean);
  }

  function isUnusedDie(index) {
    return Number.isInteger(index) && Boolean(state.dice[index] && !state.dice[index].used);
  }

  function chooseGhostBlank() {
    const blankIndex = state.dice.findIndex(die => !die.used && die.face === "blank");
    if (blankIndex < 0 || !isRevealedGhost(currentPlayer())) return;
    const choices = ["peek", "move", "search", "rotate", "push", "swap"].map(type => ({
      label: `${ACTIONS[type].symbol} ${ACTIONS[type].name}`,
      detail: ACTIONS[type].help,
      value: type
    }));
    openChoice({
      eyebrow: "内鬼特权",
      title: "指定空白指令",
      description: "把一个空白面改为任意行动指令。",
      choices,
      onChoose: type => {
        state.dice[blankIndex].face = type;
        state.dice[blankIndex].fromBlank = true;
        logEvent(`内鬼把空白指定为${ACTIONS[type].name}。`);
        commit();
      }
    });
  }

  function canAttemptEscape() {
    if (!canActNow()) return false;
    const player = currentPlayer();
    if (roomAt(player.position)?.id !== "exit" || !state.turnStartedOnExit || availableDiceCount("move") < 2 || isEscapeLocked()) return false;
    if (state.mode === "race" || state.mode === "classic") return true;
    if (state.mode === "ghost") return player.identity.role === "escapee";
    if (state.mode === "team") {
      const team = player.identity.team;
      return teamDeaths(team) > 0 && livingTeamPlayers(team).every(member => roomAt(member.position)?.id === "exit");
    }
    return false;
  }

  function attemptEscape() {
    if (!canAttemptEscape()) return;
    const player = currentPlayer();
    consumeDiceCommands("move", 2);
    if (state.mode === "team") {
      const team = player.identity.team;
      livingTeamPlayers(team).forEach(member => { member.escaped = true; member.position = null; member.identityPublic = true; });
      endGame({
        symbol: "⌁", eyebrow: "团队逃脱", title: `${team} 组获胜`,
        text: `${team} 组的存活成员全部抵达出口并完成逃脱。`, winnerIds: teamPlayers(team).map(member => member.id)
      });
      return;
    }
    if (state.mode === "race" || state.mode === "classic") {
      completeSoloEscape(player, "消耗两个移动指令完成逃脱。", state.mode === "classic" ? "经典胜利" : "竞速胜利");
    } else {
      player.escaped = true;
      player.position = null;
      player.identityPublic = true;
      logEvent(`${player.name}成功逃脱！`);
      evaluateWin();
      if (!state.result) {
        state.phase = "dead";
        commit();
      }
    }
  }

  function completeSoloEscape(player, text, eyebrow) {
    player.escaped = true;
    player.position = null;
    player.identityPublic = true;
    logEvent(`${player.name}成功逃脱！`);
    endGame({ symbol: "↗", eyebrow, title: `${player.name}成功逃脱`, text, winnerIds: [player.id] });
  }

  function isEscapeLocked() {
    return Boolean(state.escapeLock);
  }

  function inspectSameRoomIdentity() {
    const player = currentPlayer();
    if (!canControlTurn() || state.mode !== "team" || player.inspectedRound === state.roundNumber) return;
    const choices = state.players.filter(other => other.id !== player.id && other.alive && !other.escaped && other.position === player.position).map(other => ({
      label: other.name,
      detail: "身份只向当前玩家展示",
      value: other.id
    }));
    if (!choices.length) return;
    openChoice({
      eyebrow: "团队模式",
      title: "查验同房玩家",
      description: "本回合只能查验一次。",
      choices,
      onChoose: playerId => {
        player.inspectedRound = state.roundNumber;
        showIdentity(playerById(playerId), `${player.name}正在查验`);
        commit();
      }
    });
  }

  function consumeDiceCommands(type, count) {
    let remaining = count;
    for (const die of state.dice) {
      if (!die.used && die.face === type && remaining > 0) {
        die.used = true;
        die.selected = false;
        remaining--;
      }
    }
    state.actionsPerformed++;
  }

  function consumeSelectedCommands(indices) {
    if (!Array.isArray(indices) || indices.length !== 2 || new Set(indices).size !== 2 || !indices.every(isUnusedDie)) return false;
    indices.forEach(index => {
      state.dice[index].used = true;
      state.dice[index].selected = false;
    });
    state.actionsPerformed++;
    return true;
  }

  function afterAction() {
    ui.activeAction = null;
    ui.pushPlayerId = null;
    evaluateWin();
    commit();
  }

  function endTurn() {
    if (!state || !canControlTurn() || state.result || state.phase === "awaitingRoll" || hasPendingForcedEntry()) return;
    const endingPlayer = currentPlayer();
    if (state.phase === "handoff" && endingPlayer?.alive && !endingPlayer.escaped) return;
    if (state.roundEndPending) {
      if (!isValidRoundEndPendingState(state)) {
        state.roundEndPending = false;
      } else {
        state.roundEndPending = false;
        clearActiveAction(false);
        finishRound();
        return;
      }
    }
    clearActiveAction(false);
    if (endingPlayer?.alive && !endingPlayer.escaped && state.phase !== "dead" && state.phase !== "skipped" && endingPlayer.extraActionsPending > 0) {
      endingPlayer.extraActionsPending--;
      prepareCurrentTurn({ extraAction: true });
      return;
    }
    state.isExtraAction = false;
    let next = state.turnIndex + 1;
    while (next < state.turnOrder.length) {
      const candidate = playerById(state.turnOrder[next]);
      if (candidate?.alive && !candidate.escaped) break;
      next++;
    }
    if (next < state.turnOrder.length) {
      state.turnIndex = next;
      state.phase = "handoff";
      state.dice = [];
      state.turnConfig = null;
      commit();
      if (isLanGame()) scheduleAutoPrepareTurn();
      else showPrivacyHandoff(false);
    } else {
      finishRound();
    }
  }

  function isValidRoundEndPendingState(gameState) {
    return Boolean(gameState?.roundEndPending === true && gameState.phase === "dead" &&
      Array.isArray(gameState.dice) && gameState.dice.length === 0 && gameState.turnConfig == null &&
      Number.isInteger(gameState.turnIndex) && gameState.turnIndex >= 0 && gameState.turnIndex < gameState.turnOrder?.length);
  }

  function finishRound() {
    logEvent(`第 ${state.roundNumber} 回合结束。`);
    const activePlayers = state.players.filter(player => player.alive && !player.escaped);
    activePlayers.forEach(player => {
      const room = roomAt(player.position);
      if (!room) return;
      if (!ignoresCurrentRoomEffect(player) && room.id === "lounge") player.nextTurnEffect = "lounge";
      else if (!ignoresCurrentRoomEffect(player) && room.id === "dining") player.nextTurnEffect = "dining";
      else if (!ignoresCurrentRoomEffect(player) && room.id === "gameroom") player.nextTurnEffect = "gameroom";
      if (!ignoresCurrentRoomEffect(player) && room.id === "storage" && player.treasureDeadline != null && state.roundNumber >= player.treasureDeadline) {
        killPlayer(player, "未能及时离开宝藏的杂物间");
      }
    });
    state.players.forEach(player => {
      if (player.suspendedRound === state.roundNumber) player.suspendedRound = null;
    });
    if (evaluateWin()) {
      commit();
      return;
    }
    state.roundsLeft--;
    if (state.roundsLeft <= 0) {
      resolveTimeLimit();
      return;
    }
    state.roundNumber++;
    revealGhostIfNeeded();
    state.turnOrder = shuffle(state.players.filter(player => player.alive && !player.escaped).map(player => player.id));
    state.turnIndex = 0;
    state.phase = "handoff";
    state.dice = [];
    state.turnConfig = null;
    logEvent(`第 ${state.roundNumber} 回合顺序：${orderNames().join("、")}。`);
    commit();
    if (isLanGame()) scheduleAutoPrepareTurn();
    else showPrivacyHandoff(false);
  }

  function killPlayer(player, reason) {
    if (!player?.alive || player.escaped) return false;
    const heldWard = player.inventory.indexOf("ward");
    if (heldWard >= 0) {
      consumeItem(player, "ward", false);
      player.wardActive = false;
      logEvent(`${player.name}持有的护身符自动抵消了死亡效果。`);
      showToast(`${player.name}被护身符救下。`);
      beep("item");
      return false;
    }
    if (player.wardActive) {
      player.wardActive = false;
      logEvent(`${player.name}的护身符抵消了死亡效果。`);
      showToast(`${player.name}被护身符救下。`);
      beep("item");
      return false;
    }
    const oldPosition = player.position;
    if (state.mode === "classic") {
      if (player.inventory.length) {
        state.itemDeck.push(...player.inventory);
        state.itemDeck = shuffle(state.itemDeck);
        player.inventory = [];
      }
      player.treasureDeadline = null;
      player.kitchenMoveProgress = 0;
      player.nextTurnEffect = null;
      player.suspendedRound = null;
      player.roomEffectImmunityUid = null;
      player.extraActionsPending = 0;
      player.wardActive = false;
      if (state.escapeLock?.playerId === player.id) state.escapeLock = null;
      player.position = state.board.findIndex(room => room.id === "lobby");
      logEvent(`${player.name}死亡：${reason}，随后在正厅重生。`);
      showToast(`${player.name}在正厅重生。`);
      beep("danger");
      cleanupVacatedBasement(oldPosition);
      if (currentPlayer()?.id === player.id) state.phase = "dead";
      return true;
    }
    player.alive = false;
    player.position = null;
    player.identityPublic = true;
    if (player.inventory.length) {
      state.itemDeck.push(...player.inventory);
      state.itemDeck = shuffle(state.itemDeck);
      player.inventory = [];
    }
    player.treasureDeadline = null;
    player.kitchenMoveProgress = 0;
    logEvent(`${player.name}死亡：${reason}。`);
    showToast(`${player.name}死亡。`);
    beep("danger");
    cleanupVacatedBasement(oldPosition);
    if (currentPlayer()?.id === player.id) state.phase = "dead";
    evaluateWin();
    return true;
  }

  function evaluateWin() {
    if (!state || state.result) return Boolean(state?.result);
    if (state.mode === "race" && state.players.every(player => !player.alive || player.escaped)) {
      endGame({ symbol: "0", eyebrow: "全员离场", title: "没有赢家", text: "所有逃脱者都已死亡。", winnerIds: [] });
      return true;
    }
    if (state.mode === "team") {
      const aEliminated = teamPlayers("A").every(player => !player.alive);
      const bEliminated = teamPlayers("B").every(player => !player.alive);
      if (aEliminated && bEliminated) {
        endGame({ symbol: "0", eyebrow: "全员死亡", title: "没有赢家", text: "A、B 两组均无人存活。", winnerIds: [] });
        return true;
      }
      for (const team of ["A", "B"]) {
        if (teamPlayers(team).every(player => !player.alive)) {
          const other = team === "A" ? "B" : "A";
          endGame({ symbol: "⌁", eyebrow: "团队胜利", title: `${other} 组获胜`, text: `${team} 组全员死亡。`, winnerIds: teamPlayers(other).map(player => player.id) });
          return true;
        }
      }
      for (const team of ["A", "B"]) {
        if (teamDeaths(team) === 0 && teamPlayers(team).every(player => roomAt(player.position)?.id === "exit")) {
          teamPlayers(team).forEach(player => { player.escaped = true; player.position = null; player.identityPublic = true; });
          endGame({ symbol: "⌁", eyebrow: "团队逃脱", title: `${team} 组获胜`, text: `${team} 组全员平安抵达出口。`, winnerIds: teamPlayers(team).map(player => player.id) });
          return true;
        }
      }
    }
    if (state.mode === "ghost") {
      const ghost = state.players.find(player => player.identity.role === "ghost");
      const escapees = state.players.filter(player => player.identity.role === "escapee");
      const deadEscapees = escapees.filter(player => !player.alive).length;
      if (ghost && !ghost.alive) {
        endGame({ symbol: "↗", eyebrow: "逃脱阵营胜利", title: "内鬼已死亡", text: "内鬼无法再阻止逃脱。", winnerIds: escapees.map(player => player.id) });
        return true;
      }
      if (deadEscapees >= 2) {
        endGame({ symbol: "◒", eyebrow: "内鬼胜利", title: "两名逃脱者死亡", text: "逃脱阵营伤亡过重，内鬼完成了目标。", winnerIds: ghost ? [ghost.id] : [] });
        return true;
      }
      const livingEscapees = escapees.filter(player => player.alive);
      if (livingEscapees.length && livingEscapees.every(player => player.escaped)) {
        endGame({ symbol: "↗", eyebrow: "逃脱阵营胜利", title: "存活成员全部逃脱", text: "内鬼没能阻止逃脱者离开。", winnerIds: escapees.map(player => player.id) });
        return true;
      }
    }
    return false;
  }

  function resolveTimeLimit() {
    state.roundsLeft = 0;
    if (state.mode === "team") {
      const atExit = team => teamPlayers(team).filter(player => player.alive && roomAt(player.position)?.id === "exit").length;
      const a = atExit("A");
      const b = atExit("B");
      if (a !== b) {
        const winner = a > b ? "A" : "B";
        endGame({ symbol: "⌁", eyebrow: "时间结束", title: `${winner} 组获胜`, text: `出口人数：A 组 ${a} 人，B 组 ${b} 人。`, winnerIds: teamPlayers(winner).map(player => player.id) });
      } else {
        endGame({ symbol: "0", eyebrow: "时间结束", title: "没有赢家", text: `两队到达出口的人数相同（${a} 人）。`, winnerIds: [] });
      }
    } else if (state.mode === "ghost") {
      const ghost = state.players.find(player => player.identity.role === "ghost");
      endGame({ symbol: "◒", eyebrow: "内鬼胜利", title: "倒计时归零", text: "仍有存活的逃脱者未能离开。", winnerIds: ghost ? [ghost.id] : [] });
    } else {
      endGame({ symbol: "0", eyebrow: "时间结束", title: "全员逃脱失败", text: "倒计时归零，出口没能救下任何人。", winnerIds: [] });
    }
  }

  function endGame(result) {
    if (state.result) return;
    state.result = result;
    state.phase = "ended";
    state.forced = null;
    state.forcedQueue = [];
    state.roundEndPending = false;
    state.players.forEach(player => { player.identityPublic = true; });
    logEvent(`游戏结束：${result.title}。`);
    commit();
    openResultDialog();
    beep(result.winnerIds.length ? "win" : "danger");
  }

  function revealGhostIfNeeded() {
    if (state.mode !== "ghost" || state.ghostRevealed || (!state.exitRevealed && state.roundsLeft > 4)) return;
    state.ghostRevealed = true;
    const ghost = state.players.find(player => player.identity.role === "ghost");
    if (ghost) ghost.identityPublic = true;
    if (ghost?.id === currentPlayer()?.id && state.turnConfig && !state.turnConfig.duplicateDeath) {
      state.turnConfig.maxRerolls = Math.max(state.turnConfig.maxRerolls, 2);
    }
    logEvent(`${ghost?.name || "内鬼"}公开了内鬼身份，并获得强化能力。`);
    showToast(`${ghost?.name || "一名玩家"}是内鬼！`);
    beep("danger");
  }

  function validMoveTargets(player, options = {}) {
    if (!player || player.position == null) return [];
    const originIndex = player.position;
    const origin = state.board[originIndex];
    if (isDestroyedSpace(origin)) return [];
    const originDoors = actualDoors(origin);
    const targets = [];
    for (const targetIndex of adjacentIndices(originIndex)) {
      const direction = directionBetween(originIndex, targetIndex);
      const target = state.board[targetIndex];
      if (isDestroyedSpace(target)) continue;
      if (!originDoors[direction]) continue;
      if (target.revealed && !actualDoors(target)[DIRECTIONS[direction].opposite]) continue;
      if (origin.id === "track" && !ignoresCurrentRoomEffect(player) && isOccupied(targetIndex, player.id)) continue;
      targets.push(targetIndex);
    }
    if (origin.id === "lobby") {
      const courtyard = state.board.findIndex(room => room.id === "courtyard" && room.revealed);
      if (courtyard >= 0) targets.push(courtyard);
    } else if (origin.id === "courtyard" && !ignoresCurrentRoomEffect(player)) {
      const lobby = state.board.findIndex(room => room.id === "lobby");
      if (lobby >= 0) targets.push(lobby);
    }
    return [...new Set(targets)];
  }

  function rotatableIndices() {
    return state.board.map((room, index) => {
      if (!room.revealed || room.id === "basement" || isDestroyedSpace(room)) return -1;
      if (state.mode === "classic" && room.id === "lobby") return -1;
      return index;
    }).filter(index => index >= 0);
  }

  function swappableIndices(player) {
    const source = roomAt(player?.position);
    if (!source || isDestroyedSpace(source) || (state.mode === "classic" && source.id === "lobby")) return [];
    return adjacentIndices(player.position).filter(index => {
      const target = state.board[index];
      return !isDestroyedSpace(target) && !(state.mode === "classic" && target.id === "lobby");
    });
  }

  function isDestroyedSpace(room) {
    return room?.id === "void" || room?.destroyed === true;
  }

  function ignoresCurrentRoomEffect(player) {
    const room = roomAt(player?.position);
    return Boolean(room && player?.roomEffectImmunityUid && player.roomEffectImmunityUid === room.uid);
  }

  function adjacentIndices(index) {
    const row = Math.floor(index / 5);
    const col = index % 5;
    return DIRECTIONS.map(direction => ({ row: row + direction.dr, col: col + direction.dc }))
      .filter(cell => cell.row >= 0 && cell.row < 5 && cell.col >= 0 && cell.col < 5)
      .map(cell => cell.row * 5 + cell.col);
  }

  function directionBetween(fromIndex, toIndex) {
    const fromRow = Math.floor(fromIndex / 5);
    const fromCol = fromIndex % 5;
    const toRow = Math.floor(toIndex / 5);
    const toCol = toIndex % 5;
    return DIRECTIONS.findIndex(direction => fromRow + direction.dr === toRow && fromCol + direction.dc === toCol);
  }

  function actualDoors(room) { return rotatedDoors(room.baseDoors, room.rotation); }
  function rotatedDoors(baseDoors, rotation) {
    return baseDoors.map((_, index) => baseDoors[(index - rotation + 4) % 4]);
  }

  function doorSummary(room, rotation) {
    const doors = rotatedDoors(room.baseDoors, rotation).map((open, index) => open ? DIRECTIONS[index].name : null).filter(Boolean);
    return `房门：${doors.join("、")}`;
  }

  function rotationLabel(rotation) {
    return rotation === 0 ? "方向 1（原图）" : `方向 ${rotation + 1}（顺时针 ${rotation * 90}°）`;
  }

  function roomRotationChoices(room, rotations = [0, 1, 2, 3], options = {}) {
    return rotations.map(rotation => ({
      label: rotationLabel(rotation),
      detail: options.hidden ? "房间仍保持未翻开" : doorSummary(room, rotation),
      value: rotation,
      roomPreview: { room, rotation, hidden: Boolean(options.hidden) }
    }));
  }

  function roomRotationPreviewMarkup({ room, rotation, hidden }) {
    const doors = hidden ? [0, 0, 0, 0] : rotatedDoors(room.baseDoors, rotation);
    const directionLabels = DIRECTIONS.map((direction, index) => `
      <span class="preview-direction ${direction.className} ${doors[index] ? "is-open" : ""}">${direction.name}</span>
    `).join("");
    const doorMarkup = doors.map((open, index) => open ? `<span class="door ${DIRECTIONS[index].className}"></span>` : "").join("");
    const roomClass = hidden ? "is-hidden" : `room-${String(room.category).replace(/[^a-z-]/g, "")}`;
    const content = hidden ? `
      <span class="preview-hidden-mark">?</span><span class="preview-rotation">${rotation * 90}°</span>
    ` : `
      ${roomArtMarkup(room, rotation)}
      <span class="room-caption preview-room-caption">
        <span class="room-symbol" aria-hidden="true">${room.symbol}</span>
        <span class="room-name">${escapeHtml(room.name)}</span>
      </span>
    `;
    return `<span class="rotation-preview" aria-hidden="true">${directionLabels}<span class="preview-room ${roomClass}">${doorMarkup}${content}</span></span>`;
  }

  function roomArtMarkup(room, rotation) {
    const value = Number(rotation);
    const normalized = Number.isInteger(value) ? ((value % 4) + 4) % 4 : 0;
    return `<span class="room-art-layer room-art-${roomArtKey(room)}" style="--room-angle:${normalized * 90}deg" aria-hidden="true"></span>`;
  }

  function roomArtKey(room) {
    const legacyCorridorArt = {
      "笔直走廊": "corridor-straight",
      "转角走廊": "corridor-corner",
      "岔路走廊": "corridor-junction"
    };
    const key = room.art || legacyCorridorArt[room.name] || room.id || "lobby";
    return String(key).replace(/[^a-z0-9-]/gi, "") || "lobby";
  }

  function isCorridorRoom(room) {
    if (!room) return false;
    return room.category === "corridor" || /^corridor-/i.test(String(room.id || "")) ||
      CORRIDOR_PATTERNS.some(pattern => pattern.art === room.art || pattern.name === room.name);
  }

  function corridorDefinition(room) {
    if (!isCorridorRoom(room)) return null;
    const directMatch = CORRIDOR_PATTERNS.find(pattern => pattern.art === room.art || pattern.name === room.name ||
      (Array.isArray(room.baseDoors) && pattern.doors.every((door, index) => Number(room.baseDoors[index]) === door)));
    if (directMatch) return directMatch;
    const legacyId = String(room.id || "").match(/^corridor-(\d+)$/i);
    if (legacyId) return CORRIDOR_PATTERNS[(Number(legacyId[1]) - 1) % CORRIDOR_PATTERNS.length] || null;
    const currentId = String(room.id || "").match(/^corridor-(\d+)-\d+$/i);
    if (currentId) return CORRIDOR_PATTERNS[Number(currentId[1]) - 1] || null;
    return null;
  }

  function isSearchableRoom(room) {
    return Boolean(room?.searchable && !isCorridorRoom(room));
  }

  function availableDiceCount(type) { return state?.dice.filter(die => !die.used && die.face === type).length || 0; }
  function unusedDiceCount() { return state?.dice.filter(die => !die.used).length || 0; }
  function isOccupied(index, exceptPlayerId = null) {
    return state.players.some(player => player.id !== exceptPlayerId && player.alive && !player.escaped && player.position === index);
  }

  function currentPlayer() {
    if (!state?.turnOrder?.length) return null;
    return playerById(state.turnOrder[state.turnIndex]);
  }
  function playerById(id) { return state?.players.find(player => player.id === id) || null; }
  function roomAt(index) { return index == null ? null : state?.board[index] || null; }
  function itemById(id) { return ITEMS.find(item => item.id === id); }
  function teamPlayers(team) { return state.players.filter(player => player.identity.team === team); }
  function livingTeamPlayers(team) { return teamPlayers(team).filter(player => player.alive && !player.escaped); }
  function teamDeaths(team) { return teamPlayers(team).filter(player => !player.alive).length; }
  function isRevealedGhost(player) { return player?.identity.role === "ghost" && state.ghostRevealed; }
  function orderNames() { return state.turnOrder.map(id => playerById(id)?.name).filter(Boolean); }

  function clearActiveAction(renderNow = true) {
    ui.activeAction = null;
    ui.pushPlayerId = null;
    if (renderNow) render();
  }

  function commit() {
    if (state) {
      state.updatedAt = Date.now();
      if (isLanSession()) queueLanState();
      else {
        state.soundOn = ui.soundOn;
        saveGame();
      }
    }
    render();
  }

  function render() {
    if (!state) return;
    const player = currentPlayer();
    refs.modeBadge.textContent = MODE_CONFIG[state.mode].name;
    refs.headerRound.textContent = state.roundNumber;
    refs.headerRoundsLeft.textContent = state.roundsLeft;
    refs.turnPlayerName.textContent = player?.name || "游戏结束";
    refs.turnKicker.textContent = state.phase === "ended" ? "结果" : "轮到";
    refs.roundTrackText.textContent = `${state.roundsLeft} / ${state.maxRounds}`;
    refs.roundMeterFill.style.width = `${Math.max(0, state.roundsLeft / state.maxRounds * 100)}%`;
    if (isLanSession()) {
      if (!network.online) refs.saveState.textContent = "连接中断 · 正在重试";
      else if (network.syncing || network.pendingState) refs.saveState.textContent = "正在同步";
      else refs.saveState.textContent = "局域网已同步";
    } else refs.saveState.textContent = "已自动保存";
    renderBoard();
    renderCurrentPlayer();
    renderDice();
    renderActions();
    renderInventory();
    renderRoster();
    renderLogs();
    updateSoundButton();
    if (state.phase === "ended") updateResultAction();
  }

  function renderBoard() {
    const targets = new Set(targetIndices());
    const currentPosition = currentPlayer()?.position;
    refs.board.classList.toggle("is-selecting", Boolean(state.forced || ui.activeAction));
    refs.board.innerHTML = state.board.map((room, index) => roomMarkup(room, index, {
      target: targets.has(index),
      current: index === currentPosition
    })).join("");
    if (isLanGame() && !canControlTurn() && state.phase !== "ended") refs.boardHint.textContent = currentPlayer()?.id === network.session.playerId ? "正在同步本回合状态。" : `等待${currentPlayer()?.name || "其他玩家"}行动。`;
    else if (state.forced?.type === "cellar") refs.boardHint.textContent = "迷幻酒窖：选择任意一个未翻开的房间进行交换。";
    else if (ui.activeAction) refs.boardHint.textContent = actionHint(ui.activeAction.type);
    else if (state.phase === "awaitingRoll") refs.boardHint.textContent = "掷骰子后选择行动。";
    else if (state.roundEndPending) refs.boardHint.textContent = "本轮最后一名行动者已离开，结束本回合后继续。";
    else if (state.phase === "dead") refs.boardHint.textContent = state.mode === "classic" ? "当前玩家已经在正厅重生，结束本次行动继续。" : "当前玩家已离场，结束回合继续。";
    else if (state.phase === "skipped") refs.boardHint.textContent = "当前玩家受迷魂喷雾影响，本回合暂停行动。";
    else refs.boardHint.textContent = "可按任意顺序执行指令，也可以直接结束回合。";
  }

  function roomMarkup(room, index, options = {}) {
    if (isDestroyedSpace(room)) {
      return `<button class="room-tile room-void is-revealed" type="button" role="gridcell" data-index="${index}" aria-label="炸毁空格，不可进入"><span class="void-mark" aria-hidden="true">×</span></button>`;
    }
    const players = state.players.filter(player => player.alive && !player.escaped && player.position === index);
    const activePlayerId = state.phase === "ended" ? null : currentPlayer()?.id;
    const classes = ["room-tile", `room-${room.category}`];
    if (!room.revealed) classes.push("is-hidden");
    else classes.push("is-revealed");
    if (options.target) classes.push("is-target");
    if (options.current) classes.push("is-current");
    const doors = room.revealed ? actualDoors(room).map((open, direction) => open ? `<span class="door ${DIRECTIONS[direction].className}"></span>` : "").join("") : "";
    const pawnStack = players.length ? `<span class="pawn-stack">${players.map(player => `<span class="pawn-mini ${player.id === activePlayerId ? "is-active-turn" : ""}" style="background:${player.color}" aria-label="${escapeHtml(player.name)}"></span>`).join("")}</span>` : "";
    const content = room.revealed ? `
      <span class="room-interior">
        ${roomArtMarkup(room, room.rotation)}
        <span class="room-caption">
          <span class="room-symbol" aria-hidden="true">${room.symbol}</span>
          <span class="room-name">${escapeHtml(room.name)}</span>
        </span>
      </span>
      ${room.searchable ? '<span class="search-mark" aria-label="可搜查">⌕</span>' : ""}
      ${index >= 0 ? '<span class="room-info-mark" aria-hidden="true">i</span>' : ""}
    ` : "";
    const label = room.revealed ? `${room.name}${room.searchable ? "，可搜查" : ""}，点击查看详情` : "未翻开的房间";
    return `<button class="${classes.join(" ")}" type="button" role="gridcell" data-index="${index}" aria-label="${escapeHtml(label)}${options.target ? "，可选择" : ""}">${doors}${content}${pawnStack}</button>`;
  }

  function actionHint(type) {
    if (type === "peek") return "选择一个相邻未翻开的房间进行窥视。";
    if (type === "move") return "选择一个相通的房间移动。";
    if (type === "rotate" || type === "item-crowbar") return "选择一个已翻开的房间改变方向。";
    if (type === "push") return `选择${playerById(ui.pushPlayerId)?.name || "玩家"}要被推入的房间。`;
    if (type === "swap") return "选择一个相邻房间交换位置。";
    if (type === "studyPeek" || type === "item-flashlight") return "选择任意一个未翻开的房间进行窥视。";
    if (type === "item-key") return "选择任意相邻房间移动，无视房门。";
    if (type === "item-rope") return "选择一个相通房间立即移动。";
    if (type === "item-spray") return "选择一个相通房间移动，并对目标房间使用迷魂喷雾。";
    if (type === "item-bomb") return "选择一个相通房间移动，随后炸毁原房间。";
    if (type === "item-detector") return "选择一个相通房间移动，并免疫目标房间效果。";
    return "在棋盘上选择目标。";
  }

  function renderCurrentPlayer() {
    const player = currentPlayer();
    const owner = privatePlayer();
    if (!player) return;
    refs.currentPawn.style.background = player.color;
    refs.currentPlayerName.textContent = player.name;
    refs.currentStatus.textContent = player.alive ? (player.escaped ? "已逃脱" : roomAt(player.position)?.name || "离场") : "已死亡";
    refs.identityButton.hidden = state.mode === "race" || state.mode === "classic" || !owner;
    refs.identityButton.textContent = isLanGame() ? "查看我的身份" : "私下查看身份";
    refs.identityButton.disabled = !owner;
    const inspectable = state.mode === "team" && player.alive && !player.escaped && player.inspectedRound !== state.roundNumber &&
      canControlTurn() && state.players.some(other => other.id !== player.id && other.alive && !other.escaped && other.position === player.position);
    refs.inspectIdentityButton.hidden = state.mode !== "team";
    refs.inspectIdentityButton.disabled = !inspectable || state.phase === "ended";
  }

  function renderDice() {
    if (!state.dice.length) {
      const count = state.turnConfig?.diceCount || 3;
      refs.diceRack.innerHTML = Array.from({ length: count }, (_, index) => `<span class="die" aria-hidden="true"><span class="die-placeholder">骰子 ${index + 1}</span></span>`).join("");
    } else {
      refs.diceRack.innerHTML = state.dice.map((die, index) => {
        const action = ACTIONS[die.face];
        return `<button class="die ${die.selected ? "is-selected" : ""} ${die.used ? "is-used" : ""}" type="button" data-die-index="${index}" ${canReroll() && !die.used ? "" : "disabled"}
          aria-pressed="${die.selected}" aria-label="骰子 ${index + 1}：${action.name}${die.used ? "，已使用" : ""}">
          <span class="die-index">${index + 1}</span><span><span class="die-symbol" aria-hidden="true">${action.symbol}</span><span class="die-label">${action.name}</span></span>
        </button>`;
      }).join("");
    }
    const max = state.turnConfig?.maxRerolls ?? 1;
    const left = Math.max(0, max - state.rerollsUsed);
    refs.rerollCounter.textContent = state.turnConfig ? `可重掷 ${left} 次` : "等待开始";
    refs.rollButton.hidden = state.phase !== "awaitingRoll";
    refs.rollButton.disabled = !canControlTurn() || hasPendingForcedEntry();
    refs.rerollButton.hidden = state.phase !== "acting" || !canReroll();
    refs.rerollButton.disabled = !state.dice.some(die => die.selected);
    refs.cancelActionButton.hidden = !ui.activeAction || !canControlTurn();
  }

  function renderActions() {
    const types = ["peek", "move", "search", "rotate", "push", "swap"];
    refs.actionGrid.innerHTML = types.map(type => {
      const action = ACTIONS[type];
      const count = availableDiceCount(type);
      const enabled = canUseAction(type);
      return `<button class="action-button ${ui.activeAction?.type === type ? "is-active" : ""}" type="button" data-action="${type}" ${enabled ? "" : "disabled"}
        title="${action.help}"><span class="action-symbol" aria-hidden="true">${action.symbol}</span><span class="action-name">${action.name}</span>${count ? `<span class="action-count">${count}</span>` : ""}</button>`;
    }).join("");
    const player = currentPlayer();
    const room = roomAt(player?.position);
    if (ignoresCurrentRoomEffect(player)) refs.actionLimitText.textContent = "探测器生效";
    else if (room?.id === "toilet") refs.actionLimitText.textContent = `已行动 ${state.actionsPerformed} / 1`;
    else if (room?.id === "kitchen") refs.actionLimitText.textContent = `离开进度 ${player.kitchenMoveProgress || 0} / 2`;
    else if (isEscapeLocked()) refs.actionLimitText.textContent = "门锁生效";
    else refs.actionLimitText.textContent = "";
    renderSpecialActions();
    refs.endTurnButton.disabled = !canControlTurn() || state.phase === "awaitingRoll" || state.phase === "handoff" || hasPendingForcedEntry() || state.phase === "ended";
    refs.endTurnButton.textContent = state.roundEndPending ? "结束本回合" : state.phase === "dead" || state.phase === "skipped" ? "继续" : "结束回合";
  }

  function renderSpecialActions() {
    const player = currentPlayer();
    const buttons = [];
    if (isRevealedGhost(player) && availableDiceCount("blank") > 0 && canActNow()) {
      buttons.push(`<button class="special-action" type="button" data-special="blank">内鬼：指定一个空白指令</button>`);
    }
    if (canActNow() && !ignoresCurrentRoomEffect(player) && roomAt(player?.position)?.id === "study" && unusedDiceCount() >= 2 && state.board.some(room => !room.revealed)) {
      buttons.push(`<button class="special-action" type="button" data-special="study">书房：取消两个指令，窥视任意房间</button>`);
    }
    if (canAttemptEscape()) {
      const label = state.mode === "team" ? "带领存活队员逃脱" : "消耗两个移动，完成逃脱";
      buttons.push(`<button class="special-action" type="button" data-special="escape">${label}</button>`);
    }
    refs.specialActions.innerHTML = buttons.join("");
  }

  function renderInventory() {
    const player = privatePlayer();
    refs.inventoryTitle.textContent = isLanGame() ? "我的道具" : "道具";
    refs.itemDeckCount.textContent = `牌库 ${state.itemDeck.length}`;
    if (!player?.inventory.length) {
      refs.inventoryList.innerHTML = '<div class="inventory-empty">没有道具</div>';
      return;
    }
    refs.inventoryList.innerHTML = player.inventory.map(itemId => {
      const item = itemById(itemId);
      if (!item) return "";
      const passive = item.kind === "passive";
      return `<div class="item-card"><span class="item-symbol" aria-hidden="true">${item.symbol}</span><span><strong>${item.name}</strong><small>${item.description}</small></span>
        <button class="item-use" type="button" data-item-id="${item.id}" ${canUseItem(item) ? "" : "disabled"}>${passive ? "自动" : "使用"}</button></div>`;
    }).join("");
  }

  function renderRoster() {
    const current = currentPlayer();
    refs.roster.innerHTML = state.players.map(player => {
      const orderIndex = state.turnOrder.indexOf(player.id);
      const location = player.escaped ? "已逃脱" : !player.alive ? "已死亡" : roomAt(player.position)?.revealed ? roomAt(player.position).name : "未翻房间";
      const identity = player.identityPublic ? ` · ${player.identity.label}` : " · 身份隐藏";
      const publicKey = player.inventory.includes("escape-key") ? " · 持有钥匙" : "";
      const suspended = player.suspendedRound === state.roundNumber ? " · 已暂停" : "";
      return `<div class="player-card ${player.id === current?.id ? "is-current" : ""} ${!player.alive || player.escaped ? "is-out" : ""}" style="--player-color:${player.color}">
        <span class="pawn-mini" style="background:${player.color}" aria-hidden="true"></span><span><strong>${escapeHtml(player.name)}</strong><small>${escapeHtml(location + identity + publicKey + suspended)}</small></span>
        <span class="order-number">${orderIndex >= 0 ? orderIndex + 1 : "–"}</span></div>`;
    }).join("");
  }

  function renderLogs() {
    const recent = [...state.logs].slice(-4).reverse();
    refs.eventLog.innerHTML = recent.map(entry => `<li><span class="event-time">R${entry.round}</span>${escapeHtml(entry.text)}</li>`).join("");
  }

  function logEvent(text) {
    if (!state) return;
    state.logs.push({ round: state.roundNumber, text, at: Date.now() });
    if (state.logs.length > 160) state.logs.shift();
  }

  function showIdentity(player, ownerPrefix = null) {
    if (!player) return;
    refs.identityOwner.textContent = ownerPrefix || `${player.name}的身份`;
    const identity = player.identity;
    const symbol = identity.role === "ghost" ? "◒" : identity.team ? identity.team : "↗";
    const description = identity.role === "ghost" ? "阻止逃脱者全员离开，让至少两名逃脱者死亡。" :
      identity.team ? `找到其他 ${identity.team} 组成员，并一起抵达出口。` : "找到出口，准备两个移动指令完成逃脱。";
    refs.identityCard.innerHTML = `<span class="identity-symbol" aria-hidden="true">${symbol}</span><h3>${escapeHtml(identity.label)}</h3><p>${description}</p>`;
    showModal(refs.identityDialog);
  }

  function showRoomPreview(room) {
    const previewRoom = {
      ...room,
      baseDoors: [...room.baseDoors],
      rotation: room.oriented ? room.rotation : 0,
      revealed: true
    };
    refs.roomPreview.innerHTML = roomMarkup(previewRoom, -1, {}).replace('data-index="-1"', "");
    refs.peekOrientationNote.textContent = room.oriented ? doorSummary(room, room.rotation) : "朝向尚未确定，将在首次翻开时选择。";
    showModal(refs.peekDialog);
  }

  function showRoomDetails(index) {
    const room = state?.board[index];
    if (!room?.revealed || isDestroyedSpace(room)) return;
    const previewRoom = { ...room, baseDoors: [...room.baseDoors], revealed: true };
    refs.roomDetailName.textContent = room.name;
    refs.roomDetailPreview.innerHTML = roomMarkup(previewRoom, -1, {}).replace('data-index="-1"', "");
    refs.roomDetailMeta.innerHTML = `
      <span>${escapeHtml(rotationLabel(room.rotation))}</span>
      <span>${escapeHtml(doorSummary(room, room.rotation))}</span>
      <span>${room.searchable ? "可以搜查" : "不可搜查"}</span>
    `;
    refs.roomDetailEffect.textContent = room.description || "没有特殊效果。";
    showModal(refs.roomDetailDialog);
  }

  function openChoice({ eyebrow, title, description, choices, onChoose, cancelable = true }) {
    ui.choiceCallback = onChoose;
    ui.choiceCancelable = cancelable;
    refs.choiceEyebrow.textContent = eyebrow;
    refs.choiceTitle.textContent = title;
    refs.choiceDescription.textContent = description || "";
    refs.choiceCancelButton.hidden = !cancelable;
    refs.choiceList.classList.toggle("has-room-previews", choices.some(choice => choice.roomPreview));
    refs.choiceList.innerHTML = choices.map((choice, index) => {
      const detail = choice.detail ? `<small>${escapeHtml(choice.detail)}</small>` : "";
      if (!choice.roomPreview) return `<button class="choice-button" type="button" data-choice-index="${index}">${escapeHtml(choice.label)}${detail}</button>`;
      return `
        <button class="choice-button has-room-preview" type="button" data-choice-index="${index}">
          ${roomRotationPreviewMarkup(choice.roomPreview)}
          <span class="choice-copy"><strong>${escapeHtml(choice.label)}</strong>${detail}</span>
        </button>
      `;
    }).join("");
    refs.choiceList.onclick = event => {
      const button = event.target.closest("[data-choice-index]");
      if (!button) return;
      const choice = choices[Number(button.dataset.choiceIndex)];
      const callback = ui.choiceCallback;
      ui.choiceCallback = null;
      refs.choiceDialog.close();
      callback(choice.value);
    };
    showModal(refs.choiceDialog);
  }

  function cancelChoice() {
    if (!ui.choiceCancelable) return;
    ui.choiceCallback = null;
    if (refs.choiceDialog.open) refs.choiceDialog.close();
  }

  function openRules() {
    renderRulesTabs();
    showModal(refs.rulesDialog);
  }

  function renderRulesTabs() {
    refs.rulesTabs.innerHTML = Object.entries(RULES).map(([key, section]) => `<button class="rules-tab" type="button" role="tab" data-rule-section="${key}" aria-selected="${ui.rulesSection === key}">${section.label}</button>`).join("");
    const roomGallery = ui.rulesSection === "rooms" ? roomRulesGalleryMarkup() : "";
    refs.rulesBody.innerHTML = `${RULES[ui.rulesSection].html}${roomGallery}`;
  }

  function roomRulesGalleryMarkup() {
    const rooms = [
      { id: "lobby", art: "lobby", name: "正厅", symbol: "◎", doors: [1, 1, 1, 1], category: "lobby", searchable: false, description: "所有玩家的起点。" },
      ...SPECIAL_ROOMS.map(room => ({ ...room, category: "effect" })),
      ...CORRIDOR_PATTERNS.map((room, index) => ({ ...room, id: `gallery-corridor-${index}`, category: "corridor", searchable: false, description: "没有特殊效果。" })),
      { id: "exit", art: "exit", name: "出口", symbol: "⇱", doors: [1, 0, 0, 0], category: "exit", searchable: false, description: "从这里完成逃脱。" }
    ];
    return `<h3 class="room-gallery-title">牌面图鉴</h3><div class="room-gallery">${rooms.map(roomGalleryCardMarkup).join("")}</div>`;
  }

  function roomGalleryCardMarkup(room) {
    const doors = room.doors.map((open, index) => open ? `<span class="door ${DIRECTIONS[index].className}"></span>` : "").join("");
    const roomClass = `room-${String(room.category).replace(/[^a-z-]/g, "")}`;
    return `
      <article class="room-gallery-card">
        <div class="room-tile room-gallery-tile ${roomClass}" aria-label="${escapeHtml(room.name)}">
          ${doors}
          <span class="room-interior">
            ${roomArtMarkup(room, 0)}
            <span class="room-caption">
              <span class="room-symbol" aria-hidden="true">${escapeHtml(room.symbol)}</span>
              <span class="room-name">${escapeHtml(room.name)}</span>
            </span>
          </span>
          ${room.searchable ? '<span class="search-mark" aria-label="可搜查">⌕</span>' : ""}
        </div>
        <p>${escapeHtml(room.description)}</p>
      </article>
    `;
  }

  function openFullLog() {
    refs.fullEventLog.innerHTML = [...state.logs].reverse().map(entry => `<li><span class="event-time">第 ${entry.round} 回合</span>${escapeHtml(entry.text)}</li>`).join("");
    showModal(refs.logDialog);
  }

  function openResultDialog() {
    if (!state?.result) return;
    const result = state.result;
    ui.shownResultKey = currentResultKey();
    refs.resultSymbol.textContent = result.symbol;
    refs.resultEyebrow.textContent = result.eyebrow;
    refs.resultTitle.textContent = result.title;
    refs.resultText.textContent = result.text;
    refs.resultPlayers.innerHTML = result.winnerIds.map(id => {
      const player = playerById(id);
      return player ? `<span class="result-player" style="--player-color:${player.color}">${escapeHtml(player.name)}</span>` : "";
    }).join("");
    updateResultAction();
    showModal(refs.resultDialog);
  }

  function currentResultKey() {
    if (!state?.result) return null;
    return `${state.board?.[12]?.uid || "game"}:${JSON.stringify(state.result)}`;
  }

  function updateResultAction() {
    if (!refs.resultNewGameButton) return;
    if (!isLanSession()) {
      refs.resultNewGameButton.textContent = "再来一局";
      refs.resultNewGameButton.disabled = false;
      return;
    }
    if (network.room?.status !== "ended") {
      refs.resultNewGameButton.textContent = "正在同步结算";
      refs.resultNewGameButton.disabled = true;
      return;
    }
    if (isRoomHost()) {
      refs.resultNewGameButton.textContent = "返回大厅";
      refs.resultNewGameButton.disabled = network.actionBusy || !network.online;
    } else {
      refs.resultNewGameButton.textContent = "等待房主返回大厅";
      refs.resultNewGameButton.disabled = true;
    }
  }

  function showModal(dialog) {
    if (!dialog.open) dialog.showModal();
  }

  function closeAllDialogs() {
    document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
  }

  function saveGame() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      refs.continueButton.hidden = false;
    } catch (_) {
      refs.saveState.textContent = "无法保存";
    }
  }

  function readSavedGame() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (parsed?.version !== SAVE_VERSION || !Array.isArray(parsed.board) || parsed.board.length !== 25) return null;
      return normalizeConfirmedState(parsed);
    } catch (_) { return null; }
  }

  function normalizeConfirmedState(confirmedState) {
    if (!confirmedState?.board) return confirmedState;
    if (typeof confirmedState.isExtraAction !== "boolean") confirmedState.isExtraAction = false;
    if (typeof confirmedState.roundEndPending !== "boolean") confirmedState.roundEndPending = false;
    if (!confirmedState.escapeLock || typeof confirmedState.escapeLock !== "object") confirmedState.escapeLock = null;
    if (!Array.isArray(confirmedState.forcedQueue)) confirmedState.forcedQueue = [];
    confirmedState.players?.forEach(player => {
      if (!Number.isInteger(player.kitchenMoveProgress) || player.kitchenMoveProgress < 0 || player.kitchenMoveProgress > 1) {
        player.kitchenMoveProgress = 0;
      }
      if (!Number.isInteger(player.extraActionsPending) || player.extraActionsPending < 0) player.extraActionsPending = 0;
      if (!Number.isInteger(player.suspendedRound)) player.suspendedRound = null;
      if (typeof player.roomEffectImmunityUid !== "string") player.roomEffectImmunityUid = null;
      if (typeof player.wardActive !== "boolean") player.wardActive = false;
    });
    confirmedState.board.forEach(room => {
      if (!room) return;
      if (isDestroyedSpace(room)) {
        room.id = "void";
        room.art = "void";
        room.name = "炸毁空格";
        room.symbol = "";
        room.baseDoors = [0, 0, 0, 0];
        room.rotation = 0;
        room.oriented = true;
        room.category = "void";
        room.searchable = false;
        room.description = "该房间已被炸毁，永久不能进入或交互。";
        room.revealed = true;
        room.destroyed = true;
        return;
      }
      const corridor = corridorDefinition(room);
      const definition = SPECIAL_ROOMS.find(candidate => candidate.id === room.id) || corridor;
      if (definition) {
        room.art = definition.art;
        room.name = definition.name;
        room.symbol = definition.symbol;
        room.baseDoors = [...definition.doors];
        room.searchable = Boolean(definition.searchable);
        room.description = definition.description || "没有特殊效果。";
      }
      if (corridor || isCorridorRoom(room)) {
        room.category = "corridor";
        room.searchable = false;
      }
      if (typeof room.oriented !== "boolean") room.oriented = Boolean(room.revealed);
      if (!room.oriented) room.rotation = 0;
      else if (!Number.isInteger(Number(room.rotation))) room.rotation = 0;
    });
    const pendingForcedEntries = [confirmedState.forced, ...confirmedState.forcedQueue]
      .filter(entry => isValidForcedEntry(entry, confirmedState));
    confirmedState.forced = pendingForcedEntries.shift() || null;
    confirmedState.forcedQueue = pendingForcedEntries;
    if (confirmedState.roundEndPending && !isValidRoundEndPendingState(confirmedState)) confirmedState.roundEndPending = false;
    return confirmedState;
  }

  function hasSavedGame() { return Boolean(readSavedGame()); }

  function toggleSound() {
    ui.soundOn = !ui.soundOn;
    if (state && !isLanSession()) state.soundOn = ui.soundOn;
    try { localStorage.setItem(SOUND_KEY, String(ui.soundOn)); } catch (_) {}
    updateSoundButton();
    if (ui.soundOn) beep("tick");
  }

  function readSoundPreference() {
    try { return localStorage.getItem(SOUND_KEY) !== "false"; } catch (_) { return true; }
  }

  function updateSoundButton() {
    refs.soundButton.textContent = ui.soundOn ? "◉" : "○";
    refs.soundButton.setAttribute("aria-label", ui.soundOn ? "关闭音效" : "开启音效");
    refs.soundButton.title = ui.soundOn ? "关闭音效" : "开启音效";
  }

  function beep(kind) {
    if (!ui.soundOn) return;
    try {
      audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const settings = {
        tick: [320, .035, .025], roll: [170, .09, .045], reveal: [520, .16, .055],
        item: [660, .11, .045], danger: [110, .22, .07], win: [760, .28, .06], start: [440, .18, .05]
      }[kind] || [300, .05, .03];
      oscillator.frequency.value = settings[0];
      oscillator.type = kind === "danger" ? "sawtooth" : "triangle";
      gain.gain.setValueAtTime(settings[2], audioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(.0001, audioContext.currentTime + settings[1]);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start();
      oscillator.stop(audioContext.currentTime + settings[1]);
    } catch (_) {}
  }

  function showToast(message) {
    clearTimeout(toastTimer);
    refs.toast.textContent = message;
    refs.toast.hidden = false;
    toastTimer = setTimeout(() => { refs.toast.hidden = true; }, 2400);
  }

  function shuffle(values) {
    const result = [...values];
    for (let index = result.length - 1; index > 0; index--) {
      const swapIndex = randomInt(index + 1);
      [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
    }
    return result;
  }

  function randomInt(max) {
    if (window.crypto?.getRandomValues) {
      const value = new Uint32Array(1);
      window.crypto.getRandomValues(value);
      return value[0] % max;
    }
    return Math.floor(Math.random() * max);
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>'"]/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
  }

  // TEST_BRIDGE_INJECTION_POINT
})();
