import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProviderAd } from "@rci/reddit-provider";
import { adSearchPlan, hostOf, isOwnAd, keepAd } from "./ads.js";

const ad = (o: Partial<ProviderAd>): ProviderAd => ({
  providerAdId: "t3_x", campaignId: null, advertiser: null, advertiserId: null, adType: null, title: "Some ad", outboundUrl: null, domain: null,
  callToAction: null, postType: null, language: null, placement: null, mediaUrl: null, thumbnailUrl: null, permalink: null, subreddits: [],
  createdAt: null, firstSeenAt: null, lastSeenAt: null, sightings: 1, ...o,
});
const venice = adSearchPlan({ company_name: "venice.ai", brand_aliases: [], website: null });

test("search plan: name, name without .ai, and the domain derived from the name", () => {
  assert.deepEqual(venice.queries.map((q) => q.label), ["name “venice.ai”", "name “venice”", "website venice.ai"]);
  const plan = adSearchPlan({ company_name: "Notion", brand_aliases: ["Notion Labs"], website: "https://www.notion.so/product" });
  assert.deepEqual(plan.queries.map((q) => q.label), ["name “Notion”", "name “Notion Labs”", "website notion.so"]);
});

test("hostOf strips scheme and www", () => {
  assert.equal(hostOf("https://www.Venice.ai/x"), "venice.ai");
  assert.equal(hostOf("venice.ai"), "venice.ai");
  assert.equal(hostOf(""), null);
});

test("own ads: company domain or advertiser account named after it", () => {
  assert.equal(isOwnAd(ad({ domain: "venice.ai" }), venice), true);
  assert.equal(isOwnAd(ad({ domain: "app.venice.ai" }), venice), true);
  assert.equal(isOwnAd(ad({ advertiser: "venice_ai" }), venice), true);
  assert.equal(isOwnAd(ad({ advertiser: "Venice-AI-Official" }), venice), true);
  assert.equal(isOwnAd(ad({ advertiser: "venice_travel", domain: "venicetravel.com" }), venice), false);
  assert.equal(isOwnAd(ad({ domain: "notvenice.ai" }), venice), false);
});

test("fuzzy results are dropped unless they name the company or are its own", () => {
  assert.equal(keepAd(ad({ title: "Cheap flights to Venice, Italy", advertiser: "tripfinder", domain: "tripfinder.com" }), venice), false);
  assert.equal(keepAd(ad({ title: "Alternative to Venice AI — try ours", advertiser: "rival", domain: "rival.ai" }), venice), true);
  assert.equal(keepAd(ad({ title: "Your prompts are private", domain: "venice.ai" }), venice), true);
});
