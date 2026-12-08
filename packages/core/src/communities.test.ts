import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldAutoFollow } from "./communities.js";

test("auto-follow only small, known-size, exact-name communities", () => {
  assert.equal(shouldAutoFollow({ subscribers: null, weeklyVisitors: 1, over18: false }, true), true);          // r/guardianlink
  assert.equal(shouldAutoFollow({ subscribers: null, weeklyVisitors: 782_593, over18: false }, true), false);   // r/apple
  assert.equal(shouldAutoFollow({ subscribers: null, weeklyVisitors: 208_201, over18: false }, true), false);   // r/duolingo
  assert.equal(shouldAutoFollow({ subscribers: null, weeklyVisitors: null, over18: false }, true), false);      // unknown size
  assert.equal(shouldAutoFollow({ subscribers: 1_000, weeklyVisitors: null, over18: true }, true), false);      // NSFW
  assert.equal(shouldAutoFollow({ subscribers: 1_000, weeklyVisitors: 5, over18: false }, false), false);      // related only
});
