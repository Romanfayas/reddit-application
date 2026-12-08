import { test } from "node:test";
import assert from "node:assert/strict";
import { mentionsAny } from "./match.js";

const terms = ["guardianlink"];
test("matches real mentions in any spacing/case/punctuation", () => {
  for (const t of ["Pump update and guardian link 3", "Dear NFT Enthusiast! Is anyone aware of Guardian Link's Legitimacy framework?",
    "We raised $12M — GuardianLink", "Visit us- https://www.guardianlink.io", "Guardian-Link marketplace"]) {
    assert.equal(mentionsAny(t, terms), true, t);
  }
});
test("rejects Reddit's fuzzy matches", () => {
  for (const t of ["How can i delink guardian from my SBI account?", "First Guardian-linked firm sues victim to avoid paying compensation",
    "Guardian transferring money out of account", "The FIX is in? guardian removes comment/link which shows", "Holy fucking shit indeed"]) {
    assert.equal(mentionsAny(t, terms), false, t);
  }
});
test("multi-word terms and r/ prefixes", () => {
  assert.equal(mentionsAny("I love Acme Software support", ["Acme Software"]), true);
  assert.equal(mentionsAny("acme is ok, software is bad", ["Acme Software"]), false);
  assert.equal(mentionsAny("posted in guardianlink today", ["r/guardianlink"]), true);
});

test("feature terms: plurals, numbers and units", () => {
  assert.equal(mentionsAny("Curved displays are a gimmick", ["curved display"]), true);
  assert.equal(mentionsAny("the new 200 MP camera on iPhone 20", ["200MP camera"]), true);
  assert.equal(mentionsAny("a curved monitor display", ["curved display"]), false);
});
