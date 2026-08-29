(() => {
  "use strict";

  const ACTIONS = {
    peek: { name: "窥视", symbol: "◉", help: "查看相邻未翻开的房间，再盖回原位" },
    move: { name: "移动", symbol: "↗", help: "移动到相通的房间" },
    search: { name: "搜查", symbol: "⌕", help: "在有搜索标记的房间抓取道具" },
    rotate: { name: "转向", symbol: "↻", help: "改变任一已翻开房间的方向" },
    push: { name: "推人", symbol: "⇥", help: "把同房玩家推到相通房间" },
    swap: { name: "交换", symbol: "⇄", help: "当前房间与相邻房间交换位置" },
    blank: { name: "空白", symbol: "●", help: "没有指令" }
  };

  const DIE_SETS = [
    ["move", "move", "blank", "rotate", "search", "peek"],
    ["push", "move", "push", "peek", "search", "move"],
    ["move", "swap", "peek", "rotate", "search", "move"]
  ];

  const MODE_CONFIG = {
    race: {
      name: "竞速模式",
      counts: [2, 3, 4, 5, 6],
      playersLabel: "2–6 人",
      victory: "首位成功逃脱者",
      rounds: count => count <= 3 ? 12 : 9
    },
    classic: {
      name: "经典模式",
      counts: [2, 3, 4, 5, 6],
      playersLabel: "2–6 人",
      victory: "重生后继续争夺出口",
      rounds: count => count <= 3 ? 12 : 9
    },
    team: {
      name: "团队模式",
      counts: [4, 6],
      playersLabel: "4 或 6 人",
      victory: "率先完成逃脱的队伍",
      rounds: count => count === 4 ? 12 : 9
    },
    ghost: {
      name: "内鬼模式",
      counts: [3, 4, 5, 6],
      playersLabel: "3–6 人",
      victory: "逃脱阵营或内鬼",
      rounds: count => count <= 4 ? 9 : 7
    }
  };

  const PLAYER_COLORS = ["#e45c55", "#61a9a2", "#e7b94e", "#668ac4", "#a37cba", "#82ad72"];

  const SPECIAL_ROOMS = [
    { id: "bathroom", copies: 2, art: "bathroom", name: "净身的浴室", symbol: "♨", doors: [1, 1, 1, 1], searchable: false, description: "进入时，将持有的全部道具放回道具牌库并洗匀。" },
    { id: "lounge", copies: 2, art: "lounge", name: "宰客的客厅", symbol: "▤", doors: [1, 1, 1, 1], searchable: false, description: "若回合结束时仍留在这里，下一次行动只能投掷一次；若投出的三个指令中至少两个相同，则死亡。" },
    { id: "bedroom", copies: 2, art: "bedroom", name: "长眠的睡房", symbol: "▰", doors: [1, 1, 1, 1], searchable: false, description: "进入时，若携带至少一件道具，则死亡。" },
    { id: "courtyard", copies: 1, art: "courtyard", name: "蔚蓝的天井", symbol: "◇", doors: [1, 1, 1, 0], searchable: false, description: "始终与正厅相通，可消耗一个移动在两个房间之间移动，不受地图距离和普通门连接限制。" },
    { id: "kitchen", copies: 1, art: "kitchen", name: "迷失的厨房", symbol: "⌁", doors: [1, 1, 1, 1], searchable: true, description: "离开时需要累计消耗两个移动；进度可跨行动和回合保留，达到两个后清空并移动。" },
    { id: "study", copies: 1, art: "study", name: "偷窥的书房", symbol: "◉", doors: [1, 1, 1, 0], searchable: true, description: "放弃并消耗任意两个尚未执行的骰子指令，可窥视地图上任意一个未翻开的房间。" },
    { id: "avroom", copies: 2, art: "avroom", name: "隔绝的视听室", symbol: "⊘", doors: [1, 1, 1, 1], searchable: true, description: "停留期间不能执行窥视行动。" },
    { id: "dining", copies: 1, art: "dining", name: "猩红的餐厅", symbol: "♜", doors: [1, 1, 1, 1], searchable: true, description: "若回合结束时仍留在这里，下一次行动只能投掷一次，即不能重投。" },
    { id: "basement", copies: 1, art: "basement", name: "消失的地下室", symbol: "▾", doors: [1, 0, 1, 0], searchable: true, description: "不能转向；当房间内没有棋子时，立即变回未翻开状态。" },
    { id: "gameroom", copies: 2, art: "gameroom", name: "任性的游戏室", symbol: "⚄", doors: [1, 1, 0, 1], searchable: true, description: "若回合结束时仍留在这里，下一次行动最多可投掷三次，即最多重投两次。" },
    { id: "toilet", copies: 2, art: "toilet", name: "专心的厕所", symbol: "□", doors: [1, 1, 1, 0], searchable: true, description: "停留期间，本次行动最多只能执行一个行动，使用一件道具也计为一个行动。" },
    { id: "storage", copies: 1, art: "storage", name: "宝藏的杂物间", symbol: "◆", doors: [1, 0, 1, 0], searchable: false, description: "每名玩家首次进入时抽取一张道具，每人整局最多一次；若未在下一个回合结束前离开，则死亡。" },
    { id: "cellar", copies: 2, art: "cellar", name: "迷幻的酒窖", symbol: "⌬", doors: [1, 1, 1, 0], searchable: false, description: "进入时，与任意一个未翻开的房间交换位置；棋子留在原网格，由触发者决定新房间朝向并立即结算效果。" },
    { id: "track", copies: 2, art: "track", name: "专业的田径场", symbol: "≋", doors: [1, 1, 1, 1], searchable: false, description: "停留期间只能执行移动指令，但仍可使用道具；目标房间内已有棋子时不能移动进入。" }
  ];

  const CORRIDOR_PATTERNS = [
    { copies: 2, art: "corridor-straight", name: "笔直走廊", symbol: "│", doors: [1, 0, 1, 0], searchable: false },
    { copies: 2, art: "corridor-corner", name: "转角走廊", symbol: "└", doors: [1, 1, 0, 0], searchable: false },
    { copies: 2, art: "corridor-junction", name: "岔路走廊", symbol: "┬", doors: [1, 1, 0, 1], searchable: false }
  ];

  const DIGITAL_ITEMS = [
    { id: "compass", set: "digital", name: "应急指南针", symbol: "⌖", description: "将一个未使用的指令改为移动。", kind: "instant" },
    { id: "flashlight", set: "digital", name: "强光手电", symbol: "☼", description: "窥视任意一个未翻开的房间。", kind: "target" },
    { id: "key", set: "digital", name: "万能钥匙", symbol: "⚿", description: "移动到任意相邻房间，无视房门。", kind: "target" },
    { id: "crowbar", set: "digital", name: "折叠撬棍", symbol: "⌝", description: "任意改变一个已翻开房间的方向。", kind: "target" },
    { id: "rope", set: "digital", name: "逃生绳", symbol: "∿", description: "立刻移动到一个相通房间；离开厨房无需两个移动指令。", kind: "target" },
    { id: "ward", set: "digital", name: "护身符", symbol: "✥", description: "持有时自动抵消下一次死亡效果，触发后丢弃。", kind: "passive" },
    { id: "radio", set: "digital", name: "对讲机", symbol: "⌁", description: "与任意一名存活且未逃脱的玩家交换位置。", kind: "choice" }
  ];

  const CLASSIC_ITEMS = [
    { id: "spray", set: "classic", name: "迷魂喷雾", symbol: "≋", description: "随移动使用，使目标房间内的其他玩家暂停行动至本回合结束。", kind: "move" },
    { id: "dagger", set: "classic", name: "匕首", symbol: "†", description: "杀死同一房间内的一名其他玩家。", kind: "choice" },
    { id: "escape-key", set: "classic", name: "钥匙", symbol: "⚿", description: "获得时公开；到达出口后立即逃脱，无需消耗两个移动。", kind: "passive" },
    { id: "bomb", set: "classic", name: "炸弹", symbol: "✹", description: "随移动使用，移动后炸毁原房间；正厅、出口及有其他玩家的房间不能炸毁。", kind: "move" },
    { id: "detector", set: "classic", name: "探测器", symbol: "◉", description: "随移动使用，在离开目标房间前不受该房间效果影响。", kind: "move" },
    { id: "energy-drink", set: "classic", name: "能量饮料", symbol: "+", description: "获得一次额外行动；额外行动投掷三颗骰子一次且不能重投。", kind: "instant" },
    { id: "door-lock", set: "classic", name: "门锁", symbol: "⊠", description: "任何玩家都不能逃脱，持续到使用者下一回合的行动开始。", kind: "instant" }
  ];

  const ITEMS = [...DIGITAL_ITEMS, ...CLASSIC_ITEMS];

  const RULES = {
    overview: {
      label: "开始",
      html: `
        <h3>目标与棋盘</h3>
        <p>所有玩家从正厅出发，在回合数用尽前探索 5 × 5 的房间，找到隐藏在最外圈的出口。正厅正面朝上；内圈随机放置 8 个房间；外圈由 15 个随机房间和出口洗匀后组成。</p>
        <p><strong>相邻</strong>只指上下左右紧挨的房间，不包括斜角。<strong>相通</strong>要求两个相邻房间在接触边上都开有房门。</p>
        <h3>每个回合</h3>
        <ol><li>所有仍可行动的玩家随机取得本回合顺序。</li><li>轮到你时同时掷行动骰。可选择任意枚重掷一次，最终结果不能再改。</li><li>三个指令可按任意顺序执行，也可以放弃部分或全部指令。</li><li>所有玩家行动完毕后，剩余回合数减一并重新决定顺序。</li></ol>
        <p class="rule-note">进入一个未翻开的房间时，先翻开，再从能够与来路相通的朝向中选择，然后移动。若能连续移动，每进入一个房间都要先结算该房间效果。</p>`
    },
    actions: {
      label: "指令",
      html: `
        <h3>七种骰子结果</h3>
        <ul>
          <li><strong>窥视：</strong>查看一个相邻未翻开的房间，然后面朝下放回原位。</li>
          <li><strong>移动：</strong>移动到相通房间；目标未翻开时先翻开并选择方向。</li>
          <li><strong>搜查：</strong>所在房间有搜索标记时，从牌库抓取一张道具。</li>
          <li><strong>转向：</strong>任意改变一个已翻开房间的方向。</li>
          <li><strong>推人：</strong>把同房间的一名玩家推到相通房间；第一回合不能推人。</li>
          <li><strong>交换：</strong>当前房间（包括棋子）与一个相邻房间交换位置，放置时可改变两房间方向。</li>
          <li><strong>空白：</strong>没有指令。已公开身份的内鬼可把空白指定为任意指令。</li>
        </ul>
        <p class="rule-note"><strong>骰子 1：</strong>移动、移动、空白、转向、搜查、窥视。<br><strong>骰子 2：</strong>推人、移动、推人、窥视、搜查、移动。<br><strong>骰子 3：</strong>移动、交换、窥视、转向、搜查、移动。</p>
        <h3>逃脱</h3>
        <p>在竞速、经典或内鬼模式中，玩家必须在回合开始时已经位于出口，并拥有两个尚未使用的移动指令，才能完成逃脱。</p>`
    },
    rooms: {
      label: "房间",
      html: `<h3>特殊房间</h3><ul>${SPECIAL_ROOMS.map(room => {
        const doorCount = room.doors.filter(Boolean).length;
        const doorLabel = `${doorCount} 门${doorCount === 2 ? "（相对）" : ""}`;
        return `<li><strong>${room.name}：</strong>${room.copies} 张 · ${doorLabel} · ${room.searchable ? "可搜查" : "不可搜查"}。${room.description}</li>`;
      }).join("")}</ul>`
    },
    modes: {
      label: "模式",
      html: `
        <h3>竞速模式</h3><p>2–3 人进行 12 回合，4–6 人进行 9 回合。第一位在出口消耗两个移动指令完成逃脱的玩家独自获胜；时间结束仍无人逃脱则全员失败。</p>
        <h3>经典模式</h3><p>采用 v0.3 的死亡重生、固定正厅和草案道具规则，同时沿用当前项目的每回合随机行动顺序、一次性支付两个移动完成逃脱、推离出口处理和 22 张效果房间加 6 张走廊的候选牌池。翻房时只展示能与来路相通的朝向。</p><p>死亡会终止当前行动、将持有道具洗回牌库、清除临时状态并在正厅重生，不会淘汰。经典模式将数字版 7 张道具与草案 7 张道具合并为 14 张牌。</p>
        <h3>团队模式</h3><p>4 人进行 12 回合，6 人进行 9 回合。玩家暗中分成数量相同的 A、B 两组。同房玩家每回合可私下查验一次身份；死亡或到达出口时公开身份。</p><p>无人阵亡时，同队全员到达出口即胜。队友阵亡后，所有存活队员都要到达出口，再由其中一人消耗两个移动指令。某队全灭时另一队胜；时间结束时出口人数较多的一队胜，平局无赢家。</p>
        <h3>内鬼模式</h3><p>3–4 人进行 9 回合，5–6 人进行 7 回合。仅一人是内鬼，其他人是逃脱者，同房不能查验身份。出口翻开或剩余回合降至 4 时，内鬼公开身份：最多重掷两次，并可把空白指定为任意指令。</p><p>内鬼死亡，逃脱阵营立即胜利；逃脱者死亡达到 2 人，内鬼立即胜利。存活逃脱者全部成功逃脱时逃脱阵营胜；时间耗尽而仍有存活者未逃脱时内鬼胜。</p>`
    },
    items: {
      label: "道具",
      html: `
        <h3>抓取与使用</h3><p>同时满足“位于带搜索标记的房间”和“拥有搜查指令”时，每个搜查指令可抓一张道具。道具可保密并持有多张，只能在自己的行动阶段使用；使用后弃置。玩家死亡时，未使用的道具洗回牌库。</p>
        <p class="rule-note"><strong>经典模式：</strong>使用下面两组共 14 张道具。其他模式继续使用数字版 7 张道具。护身符与钥匙是被动牌，护身符在即将死亡时自动触发。</p>
        <h3>数字版道具</h3><ul>${DIGITAL_ITEMS.map(item => `<li><strong>${item.name}：</strong>${item.description}</li>`).join("")}</ul>
        <h3>草案道具</h3><ul>${CLASSIC_ITEMS.map(item => `<li><strong>${item.name}：</strong>${item.description}</li>`).join("")}</ul>`
    }
  };

  window.GameData = Object.freeze({ ACTIONS, DIE_SETS, MODE_CONFIG, PLAYER_COLORS, SPECIAL_ROOMS, CORRIDOR_PATTERNS, DIGITAL_ITEMS, CLASSIC_ITEMS, ITEMS, RULES });
})();
