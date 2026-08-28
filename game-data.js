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
    ["move", "move", "peek", "rotate", "push", "blank"],
    ["move", "search", "peek", "swap", "push", "blank"],
    ["move", "search", "rotate", "swap", "peek", "blank"]
  ];

  const MODE_CONFIG = {
    race: {
      name: "竞速模式",
      counts: [2, 3, 4, 5, 6],
      playersLabel: "2–6 人",
      victory: "首位成功逃脱者",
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
    { id: "bathroom", art: "bathroom", name: "净身的浴室", symbol: "♨", doors: [1, 0, 1, 0], searchable: true, description: "把所有道具放回牌库洗匀。" },
    { id: "lounge", art: "lounge", name: "牢客的客厅", symbol: "▤", doors: [1, 1, 0, 0], searchable: false, description: "若回合结束时仍留在这里，下回合只能掷一次骰子。若出现两个相同的指令，则死亡。" },
    { id: "bedroom", art: "bedroom", name: "长眠的睡房", symbol: "▰", doors: [1, 0, 0, 1], searchable: true, description: "若携带着道具，则死亡。" },
    { id: "courtyard", art: "courtyard", name: "蔚蓝的天井", symbol: "◇", doors: [1, 1, 1, 0], searchable: false, description: "正厅与这里相通，可在这两个房间内任意移动。" },
    { id: "kitchen", art: "kitchen", name: "迷失的厨房", symbol: "⌁", doors: [1, 0, 1, 0], searchable: true, description: "消耗两个移动才能离开这里。" },
    { id: "study", art: "study", name: "偷窥的书房", symbol: "◉", doors: [1, 1, 0, 0], searchable: true, description: "取消两个指令，可窥视任一个未翻开的房间。" },
    { id: "avroom", art: "avroom", name: "隔绝的视听室", symbol: "⊘", doors: [1, 0, 0, 1], searchable: false, description: "窥视行动无效。" },
    { id: "dining", art: "dining", name: "猩红的餐厅", symbol: "♜", doors: [1, 1, 1, 0], searchable: true, description: "若回合结束时仍留在这里，则下回合只能掷一次骰子。" },
    { id: "basement", art: "basement", name: "消失的地下室", symbol: "▾", doors: [1, 0, 1, 0], searchable: false, description: "这房间不能转向。当这里没人时，变回未翻开的状态。" },
    { id: "gameroom", art: "gameroom", name: "任性的游戏房", symbol: "⚄", doors: [1, 1, 0, 1], searchable: false, description: "若回合结束时仍留在这里，则下回合最多可掷三次骰子。" },
    { id: "toilet", art: "toilet", name: "专心的厕所", symbol: "□", doors: [1, 0, 0, 1], searchable: false, description: "在此停留时，只能执行一个行动（包括使用道具）。" },
    { id: "storage", art: "storage", name: "宝藏的杂物间", symbol: "◆", doors: [1, 1, 0, 0], searchable: false, description: "抓取一张道具牌，每人只能抓取一次。下回合结束前不离开则被杀死。" },
    { id: "cellar", art: "cellar", name: "迷幻的酒窖", symbol: "⌬", doors: [1, 1, 0, 0], searchable: true, description: "与任一个未翻开的房间交换位置。然后棋子放在原位置并执行新房间的效果。" },
    { id: "track", art: "track", name: "专业的田径场", symbol: "≋", doors: [1, 0, 1, 0], searchable: false, description: "除移动指令外，其它指令不能执行。且如果目标房间有人，则不能移动到该房间。" }
  ];

  const CORRIDOR_PATTERNS = [
    { art: "corridor-straight", name: "笔直走廊", symbol: "│", doors: [1, 0, 1, 0] },
    { art: "corridor-corner", name: "转角走廊", symbol: "└", doors: [1, 1, 0, 0] },
    { art: "corridor-junction", name: "岔路走廊", symbol: "┬", doors: [1, 1, 0, 1] }
  ];

  const ITEMS = [
    { id: "compass", name: "应急指南针", symbol: "⌖", description: "将一个未使用的指令改为移动。", kind: "instant" },
    { id: "flashlight", name: "强光手电", symbol: "☼", description: "窥视任意一个未翻开的房间。", kind: "target" },
    { id: "key", name: "万能钥匙", symbol: "⚿", description: "移动到任意相邻房间，无视房门。", kind: "target" },
    { id: "crowbar", name: "折叠撬棍", symbol: "⌝", description: "任意改变一个已翻开房间的方向。", kind: "target" },
    { id: "rope", name: "逃生绳", symbol: "∿", description: "立刻移动到一个相通房间；离开厨房无需两个移动指令。", kind: "target" },
    { id: "ward", name: "护身符", symbol: "✥", description: "抵消下一次死亡效果，触发后丢弃。", kind: "instant" },
    { id: "radio", name: "对讲机", symbol: "⌁", description: "与任意一名存活且未逃脱的玩家交换位置。", kind: "choice" }
  ];

  const RULES = {
    overview: {
      label: "开始",
      html: `
        <h3>目标与棋盘</h3>
        <p>所有玩家从正厅出发，在回合数用尽前探索 5 × 5 的房间，找到隐藏在最外圈的出口。正厅正面朝上；内圈随机放置 8 个房间；外圈由 15 个随机房间和出口洗匀后组成。</p>
        <p><strong>相邻</strong>只指上下左右紧挨的房间，不包括斜角。<strong>相通</strong>要求两个相邻房间在接触边上都开有房门。</p>
        <h3>每个回合</h3>
        <ol><li>所有仍可行动的玩家随机取得本回合顺序。</li><li>轮到你时同时掷行动骰。可选择任意枚重掷一次，最终结果不能再改。</li><li>三个指令可按任意顺序执行，也可以放弃部分或全部指令。</li><li>所有玩家行动完毕后，剩余回合数减一并重新决定顺序。</li></ol>
        <p class="rule-note">进入一个未翻开的房间时，先翻开，再自由选择它的方向，然后移动。若能连续移动，每进入一个房间都要先结算该房间效果。</p>`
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
        <p class="rule-note"><strong>数字版骰面：</strong>规则照片展示了三枚需贴贴纸的骰子，但没有拍清每枚骰子的完整贴纸分配。电子版分别采用“移动/移动/窥视/转向/推人/空白”、“移动/搜查/窥视/交换/推人/空白”、“移动/搜查/转向/交换/窥视/空白”，保留全部七种指令并维持移动指令的基础可用率。</p>
        <h3>逃脱</h3>
        <p>在竞速或内鬼模式中，玩家必须在回合开始时已经位于出口，并拥有两个尚未使用的移动指令，才能完成逃脱。</p>`
    },
    rooms: {
      label: "房间",
      html: `<h3>特殊房间</h3><ul>${SPECIAL_ROOMS.map(room => `<li><strong>${room.name}：</strong>${room.description}</li>`).join("")}</ul>`
    },
    modes: {
      label: "模式",
      html: `
        <h3>竞速模式</h3><p>2–3 人进行 12 回合，4–6 人进行 9 回合。第一位在出口消耗两个移动指令完成逃脱的玩家独自获胜；时间结束仍无人逃脱则全员失败。</p>
        <h3>团队模式</h3><p>4 人进行 12 回合，6 人进行 9 回合。玩家暗中分成数量相同的 A、B 两组。同房玩家每回合可私下查验一次身份；死亡或到达出口时公开身份。</p><p>无人阵亡时，同队全员到达出口即胜。队友阵亡后，所有存活队员都要到达出口，再由其中一人消耗两个移动指令。某队全灭时另一队胜；时间结束时出口人数较多的一队胜，平局无赢家。</p>
        <h3>内鬼模式</h3><p>3–4 人进行 9 回合，5–6 人进行 7 回合。仅一人是内鬼，其他人是逃脱者，同房不能查验身份。出口翻开或剩余回合降至 4 时，内鬼公开身份：最多重掷两次，并可把空白指定为任意指令。</p><p>内鬼死亡，逃脱阵营立即胜利；逃脱者死亡达到 2 人，内鬼立即胜利。存活逃脱者全部成功逃脱时逃脱阵营胜；时间耗尽而仍有存活者未逃脱时内鬼胜。</p>`
    },
    items: {
      label: "道具",
      html: `
        <h3>抓取与使用</h3><p>同时满足“位于带搜索标记的房间”和“拥有搜查指令”时，每个搜查指令可抓一张道具。道具可保密并持有多张，只能在自己的行动阶段使用；使用后弃置。玩家死亡时，未使用的道具洗回牌库。</p>
        <p class="rule-note"><strong>数字版补充：</strong>用户提供的规则照片只展示了 7 张道具牌的数量与通用机制，没有拍到卡面正文。为保证电子版可完整游玩，以下 7 张采用数字版专用效果，不冒充原版卡面文字。</p>
        <ul>${ITEMS.map(item => `<li><strong>${item.name}：</strong>${item.description}</li>`).join("")}</ul>`
    }
  };

  window.GameData = Object.freeze({ ACTIONS, DIE_SETS, MODE_CONFIG, PLAYER_COLORS, SPECIAL_ROOMS, CORRIDOR_PATTERNS, ITEMS, RULES });
})();
