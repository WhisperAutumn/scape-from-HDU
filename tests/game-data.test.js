"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

global.window = {};
require("../game-data.js");

const { DIE_SETS, MODE_CONFIG, SPECIAL_ROOMS, CORRIDOR_PATTERNS, DIGITAL_ITEMS, CLASSIC_ITEMS, ITEMS } = window.GameData;

test("uses the confirmed six faces for each die", () => {
  assert.deepEqual(DIE_SETS, [
    ["move", "move", "blank", "rotate", "search", "peek"],
    ["push", "move", "push", "peek", "search", "move"],
    ["move", "swap", "peek", "rotate", "search", "move"]
  ]);
});

test("uses the confirmed room counts, doors, and search marks", () => {
  const expected = {
    storage: [1, 2, false], kitchen: [1, 4, true], study: [1, 3, true], dining: [1, 4, true],
    basement: [1, 2, true], courtyard: [1, 3, false], bedroom: [2, 4, false], bathroom: [2, 4, false],
    toilet: [2, 3, true], cellar: [2, 3, false], avroom: [2, 4, true], lounge: [2, 4, false],
    track: [2, 4, false], gameroom: [2, 3, true]
  };

  for (const room of SPECIAL_ROOMS) {
    const [copies, doorCount, searchable] = expected[room.id];
    assert.equal(room.copies, copies, `${room.id} copies`);
    assert.equal(room.doors.reduce((sum, door) => sum + door, 0), doorCount, `${room.id} doors`);
    assert.equal(room.searchable, searchable, `${room.id} searchable`);
  }

  assert.equal(SPECIAL_ROOMS.reduce((sum, room) => sum + room.copies, 0), 22);
  assert.equal(CORRIDOR_PATTERNS.reduce((sum, room) => sum + room.copies, 0), 6);
  assert.ok(CORRIDOR_PATTERNS.every(room => room.searchable === false));
});

test("defines classic mode and combines both item sets", () => {
  assert.deepEqual(MODE_CONFIG.classic.counts, [2, 3, 4, 5, 6]);
  assert.equal(MODE_CONFIG.classic.rounds(2), 12);
  assert.equal(MODE_CONFIG.classic.rounds(6), 9);
  assert.equal(DIGITAL_ITEMS.length, 7);
  assert.equal(CLASSIC_ITEMS.length, 7);
  assert.equal(ITEMS.length, 14);
  assert.equal(new Set(ITEMS.map(item => item.id)).size, 14);
  assert.equal(ITEMS.find(item => item.id === "ward").kind, "passive");
  assert.equal(ITEMS.find(item => item.id === "escape-key").kind, "passive");
});
