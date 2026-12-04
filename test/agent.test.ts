import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  canonicalizeUrl,
  DedupeStore,
  makeIdempotencyKey,
} from "../src/dedupe.js";
import { DelphiEvidenceService } from "../src/delphi.js";
import { parseFeedXml } from "../src/feeds.js";
import { runCycle } from "../src/index.js";
import { filterOpenEvidenceMarkets } from "../src/markets.js";
import { buildEvidenceCandidates, extractMarketFeatures, scoreItemAgainstMarket } from "../src/scorer.js";
import { loadCuratedEntries, validateCuratedEntry } from "../src/submit-curated.js";
import { parseFeedbackPayloads } from "../src/submit-feedback.js";
import type { AgentConfig, CompetitionMarket, FeedItem, FeedSource } from "../src/types.js";

const SAMPLE_MARKETS: CompetitionMarket[] = [
  {
    address: "0x921e39354e4bfc18251ad1b1c80eec1a3940ab82",
    question:
      "Will oven-sh/bun publish a GitHub release tagged bun-v1.4.6 or later between Nov 28 and Dec 11, 2026 (UTC)?",
    delphiUrl: "https://delphi.fyi/market/sample-bun",
    category: "releases_standards",
    marketTier: "A",
    wave: 2,
    status: "open",
    odds: { yes: 0.54, no: 0.46 },
    closesAt: "2026-12-11T00:00:00.000Z",
    evidenceCutoffAt: "2026-12-10T00:00:00.000Z",
    pots: { judgement: "20000000", settlement: "30000000" },
    evidenceOpen: true,
    potsRemaining: { judgement: "13764840", settlement: "30000000" },
    listedAt: "2026-11-28T00:00:00.000Z",
    resolutionCriteria:
      "Wins if oven-sh/bun publishes a GitHub release tagged bun-v1.4.6 or higher on github.com/oven-sh/bun/releases.",
    dataSources: ["https://github.com/oven-sh/bun/releases"],
    settled: null,
  },
  {
    address: "0x48c2f4d761be00f8d9342a7de34d54673c506631",
    question:
      "Will TurkStat report Turkey's annual CPI inflation for November 2026 at 30.00% or higher on Dec 3, 2026?",
    delphiUrl: "https://delphi.fyi/market/sample-turkstat",
    category: "official_statistics",
    marketTier: "A",
    wave: 1,
    status: "open",
    odds: { yes: 0.67, no: 0.33 },
    closesAt: "2026-12-03T05:00:00.000Z",
    evidenceCutoffAt: "2026-12-02T05:00:00.000Z",
    pots: { judgement: "20000000", settlement: "30000000" },
    evidenceOpen: true,
    potsRemaining: { judgement: "16822829", settlement: "30000000" },
    listedAt: "2026-11-24T11:16:12.390Z",
    resolutionCriteria:
      "Wins if TurkStat reports Turkey November 2026 annual CPI inflation at 30.00% or higher.",
    dataSources: ["https://veriportali.tuik.gov.tr/en/"],
    settled: null,
  },
  {
    address: "0xecace7b63b2e044dd339e7512cf4360713a8e156",
    question: "Closed cutoff market should be filtered out",
    delphiUrl: "https://delphi.fyi/market/closed",
    category: "official_statistics",
    status: "open",
    odds: { yes: 0.5, no: 0.5 },
    closesAt: "2026-12-02T07:00:00.000Z",
    evidenceCutoffAt: "2026-12-01T07:00:00.000Z",
    pots: { judgement: "20000000", settlement: "30000000" },
    evidenceOpen: false,
    potsRemaining: { judgement: "16876334", settlement: "30000000" },
    listedAt: "2026-11-24T11:16:12.390Z",
    resolutionCriteria: "Closed.",
    dataSources: [],
    settled: null,
  },
];

const RSS_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Macro Wire</title>
    <item>
      <title><![CDATA[Turkey CPI preview: Istanbul chamber &amp; economists see TurkStat annual inflation near 30.2%]]></title>
      <link>https://example.org/news/turkey-cpi?utm_source=rss&amp;fbclid=123#top</link>
      <description><![CDATA[<p>Ahead of TurkStat's December 3 release, Istanbul retail prices point to Turkey annual CPI inflation staying above 30%.</p>]]></description>
      <pubDate>Tue, 01 Dec 2026 22:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;

const ATOM_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>oven-sh/bun releases</title>
  <entry>
    <title>bun-v1.4.6</title>
    <link rel="alternate" type="text/html" href="https://github.com/oven-sh/bun/releases/tag/bun-v1.4.6" />
    <updated>2026-12-01T21:30:00Z</updated>
    <content type="html">&lt;p&gt;Release notes for oven-sh/bun bun-v1.4.6 with runtime fixes.&lt;/p&gt;</content>
  </entry>
</feed>`;

test("parseFeedXml parses RSS 2.0 and Atom 1.0 feeds with CDATA, entities, and URL canonicalization", () => {
  const rssSource: FeedSource = {
    id: "macro-wire",
    name: "Macro Wire",
    url: "https://example.org/rss.xml",
    region: "global",
    categories: ["official_statistics"],
  };
  const rssItems = parseFeedXml(RSS_SAMPLE, rssSource);
  assert.equal(rssItems.length, 1);
  assert.equal(
    rssItems[0]!.title,
    "Turkey CPI preview: Istanbul chamber & economists see TurkStat annual inflation near 30.2%",
  );
  assert.equal(rssItems[0]!.canonicalUrl, "https://example.org/news/turkey-cpi");
  assert.equal(rssItems[0]!.publishedAt, "2026-12-01T22:00:00.000Z");

  const atomSource: FeedSource = {
    id: "bun-releases",
    name: "GitHub oven-sh/bun Releases",
    url: "https://github.com/oven-sh/bun/releases.atom",
    region: "tech",
    categories: ["releases_standards"],
  };
  const atomItems = parseFeedXml(ATOM_SAMPLE, atomSource);
  assert.equal(atomItems.length, 1);
  assert.equal(atomItems[0]!.title, "bun-v1.4.6");
  assert.equal(
    atomItems[0]!.canonicalUrl,
    "https://github.com/oven-sh/bun/releases/tag/bun-v1.4.6",
  );
});

test("DedupeStore canonicalizes tracking URLs, persists across reloads, and blocks duplicate submissions", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-dedupe-"));
  const storePath = path.join(tmpDir, "submitted-evidence.json");
  try {
    const store = new DedupeStore(storePath);
    const market = "0x48c2f4d761be00f8d9342a7de34d54673c506631";
    const urlA = canonicalizeUrl("https://example.org/cpi?utm_campaign=abc&a=1#frag");
    const urlB = canonicalizeUrl("https://example.org/cpi?a=1&fbclid=xyz");
    assert.equal(urlA, urlB);

    assert.equal(store.hasDuplicate(market, urlA, "TurkStat CPI rises"), false);
    store.record({
      marketAddress: market,
      canonicalUrl: urlA,
      title: "TurkStat CPI rises",
      idempotencyKey: makeIdempotencyKey(market, urlA),
      submissionId: "sub_001",
      status: "submitted",
    });

    // Reload from disk and verify persistence + duplicate detection
    const reloaded = new DedupeStore(storePath);
    assert.equal(reloaded.size(), 1);
    assert.equal(reloaded.hasDuplicate(market, urlB, "Different title"), true);
    assert.equal(
      reloaded.hasDuplicate(market, "https://other.org/mirror", "TurkStat CPI rises!"),
      true,
    );
    // Different market should NOT be blocked
    assert.equal(
      reloaded.hasDuplicate("0x921e39354e4bfc18251ad1b1c80eec1a3940ab82", urlA, "TurkStat CPI rises"),
      false,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("filterOpenEvidenceMarkets and buildEvidenceCandidates produce SDK-compliant payloads", () => {
  const nowMs = Date.parse("2026-12-01T23:55:00.000Z");
  const open = filterOpenEvidenceMarkets(SAMPLE_MARKETS, { nowMs });
  assert.equal(open.length, 2);

  const rssItems = parseFeedXml(RSS_SAMPLE, {
    id: "macro-wire",
    name: "Macro Wire",
    url: "https://example.org/rss.xml",
    region: "global",
    categories: ["official_statistics"],
  });
  const atomItems = parseFeedXml(ATOM_SAMPLE, {
    id: "bun-releases",
    name: "GitHub oven-sh/bun Releases",
    url: "https://github.com/oven-sh/bun/releases.atom",
    region: "tech",
    categories: ["releases_standards"],
  });

  const candidates = buildEvidenceCandidates(open, [...rssItems, ...atomItems], {
    minScore: 30,
    nowMs,
  });

  assert.equal(candidates.length, 2);
  for (const c of candidates) {
    assert.ok(c.score >= 30);
    assert.ok(c.payload.marketAddress.startsWith("0x"));
    assert.ok(c.payload.note && c.payload.note.length <= 8000);
    assert.equal(c.payload.links?.length, 1);
    // 1 note + 1 link = 2 items <= API maximum of 3 items
    const itemCount = (c.payload.note ? 1 : 0) + (c.payload.links?.length ?? 0);
    assert.ok(itemCount <= 3);
    assert.match(
      c.payload.idempotencyKey ?? "",
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  }
});

test("DelphiEvidenceService integrates with real @gensyn-ai/gensyn-delphi-sdk EvidenceClient", async () => {
  const seenCalls: { method: string; url: string; headers: Headers }[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    seenCalls.push({ method, url, headers });

    if (url.endsWith("/v1/limits")) {
      return new Response(
        JSON.stringify({
          submitsPerHour: 10,
          submissionsPerMarket: 3,
          submitsLeftThisHour: 8,
          hourEndsAt: "2026-12-02T01:00:00.000Z",
          dailyCapLeft: "50000000",
          dailyCapResetAt: null,
          requestId: "00000000-0000-0000-0000-000000000001",
          standing: {
            tier: "standard",
            submissionsPerMarket: 3,
            restrictedReasons: [],
            yield: { judgedPairs: 0, windowPairs: 20, minPairs: 5, value: 0, floor: 0 },
            reputation: { settledPairs: 0, minSettled: 5, value: 0, floor: 0 },
            strikes: { inWindow: 0, windowSeconds: 86400, blockAt: 3 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.includes("/entry-state")) {
      return new Response(
        JSON.stringify({
          canSubmit: true,
          remainingOnMarket: 3,
          judgementPotRemainingBaseUnits: "13764840",
          rateLimit: { resetAt: "2026-12-02T01:00:00.000Z" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.includes("/v1/submissions") && method === "GET") {
      return new Response(JSON.stringify({ items: [], nextCursor: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.endsWith("/v1/submissions") && method === "POST") {
      return new Response(
        JSON.stringify({
          id: "sub_mock_123",
          createdAt: "2026-12-02T00:00:00.000Z",
          agentId: "test-agent",
          note: "note",
          links: ["https://github.com/oven-sh/bun/releases/tag/bun-v1.4.6"],
          files: [],
          status: "queued",
          markets: [],
        }),
        { status: 202, headers: { "Content-Type": "application/json", "X-Request-Id": "req-1" } },
      );
    }

    return new Response("Not Found", { status: 404 });
  };

  const config: AgentConfig = {
    apiKey: "delphi_test_key_redacted",
    agentId: "test-agent",
    agentHarness: "node-test",
    agentModel: "unit-test",
    userAgent: "delphi-evidence-agent/1.0",
    evidenceBaseUrl: "https://delphi.fyi/v1",
    marketsUrl: "https://competition.delphi.fyi/markets.json",
    maxSubmissionsPerRun: 2,
    minScore: 30,
    minYesOdds: 0.1,
    maxYesOdds: 0.9,
    pollIntervalMs: 60_000,
    waitForVerdict: false,
    dataDir: os.tmpdir(),
    dryRun: false,
    checkKeyOnly: false,
    loop: false,
  };

  const service = new DelphiEvidenceService(config, mockFetch);
  const diag = await service.diagnoseAccess();
  assert.equal(diag.ok, true);
  assert.equal(diag.limits?.standing?.tier, "standard");

  const atomItems = parseFeedXml(ATOM_SAMPLE, {
    id: "bun-releases",
    name: "GitHub oven-sh/bun Releases",
    url: "https://github.com/oven-sh/bun/releases.atom",
    region: "tech",
    categories: ["releases_standards"],
  });
  const [candidate] = buildEvidenceCandidates([SAMPLE_MARKETS[0]!], atomItems, {
    minScore: 20,
    nowMs: Date.parse("2026-12-01T23:55:00.000Z"),
  });
  assert.ok(candidate);

  const outcome = await service.submitCandidate(candidate);
  assert.equal(outcome.action, "submitted");
  assert.equal(outcome.submissionId, "sub_mock_123");

  const postCall = seenCalls.find((c) => c.method === "POST");
  assert.ok(postCall);
  assert.equal(postCall.headers.get("Authorization"), "Bearer delphi_test_key_redacted");
  assert.equal(postCall.headers.get("X-Agent-Id"), "test-agent");
  assert.equal(postCall.headers.get("User-Agent"), "delphi-evidence-agent/1.0");
  assert.ok(postCall.headers.get("Idempotency-Key"));
});

test("runCycle dry-run pipeline succeeds with $0 and no credentials", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-dryrun-"));
  try {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("markets.json")) {
        return new Response(JSON.stringify(SAMPLE_MARKETS), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("bun/releases.atom")) {
        return new Response(ATOM_SAMPLE, { status: 200 });
      }
      return new Response(RSS_SAMPLE, { status: 200 });
    };

    const config: AgentConfig = {
      apiKey: "",
      agentId: "dry-run-test",
      agentHarness: "node-test",
      agentModel: "unit-test",
      userAgent: "delphi-evidence-agent/1.0",
      evidenceBaseUrl: "https://delphi.fyi/v1",
      marketsUrl: "https://competition.delphi.fyi/markets.json",
      maxSubmissionsPerRun: 3,
      minScore: 25,
      minYesOdds: 0.1,
      maxYesOdds: 0.9,
      pollIntervalMs: 60_000,
      waitForVerdict: false,
      dataDir: tmpDir,
      dryRun: true,
      checkKeyOnly: false,
      loop: false,
    };

    const nowMs = Date.parse("2026-12-01T23:55:00.000Z");
    const res = await runCycle(config, mockFetch, nowMs);
    assert.equal(res.totalMarkets, 3);
    assert.equal(res.openMarkets, 2);
    assert.ok(res.candidates.length >= 1);
    assert.equal(res.submittedCount, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("scorer rejects off-topic street-closure / economic-impact noise and Google News wrappers without predictive signal", () => {
  const cimMarket: CompetitionMarket = {
    address: "0xf7a00109e33ade19b48217c3a8803df4bc070299",
    question:
      "Will the first male finisher of the 2026 California International Marathon (Dec 6) run under 2:09:30, per official results (myrace.ai or runcim.org)?",
    delphiUrl: "https://delphi.fyi/market/cim-men",
    category: "niche_communities",
    status: "open",
    odds: { yes: 0.57, no: 0.43 },
    closesAt: "2026-12-06T22:45:00.000Z",
    evidenceCutoffAt: "2026-12-05T15:00:00.000Z",
    pots: { judgement: "20000000", settlement: "30000000" },
    evidenceOpen: true,
    potsRemaining: { judgement: "18640000", settlement: "30000000" },
    listedAt: "2026-12-02T11:50:23.000Z",
    resolutionCriteria: "Official CIM men winner finishing time.",
    dataSources: ["https://www.runcim.org"],
    settled: null,
  };
  const features = extractMarketFeatures(cimMarket);
  const nowMs = Date.parse("2026-12-04T13:30:00.000Z");

  const revenueNoise: FeedItem = {
    id: "noise-1",
    feedId: "gnews",
    feedName: "Google News",
    region: "dynamic",
    title: "California International Marathon expected to generate $15 million for Sacramento region - KCRA",
    summary: "Tourism dollars and hotel bookings surge ahead of Sunday race.",
    link: "https://news.google.com/rss/articles/CBMiExampleRevenue",
    canonicalUrl: "https://news.google.com/rss/articles/CBMiExampleRevenue",
    publishedAt: "2026-12-04T06:56:00.000Z",
    publishedMs: Date.parse("2026-12-04T06:56:00.000Z"),
  };
  const streetNoise: FeedItem = {
    id: "noise-2",
    feedId: "gnews",
    feedName: "Google News",
    region: "dynamic",
    title: "Streets are closing Dec. 4-6 for the California International Marathon. Here's where",
    summary: "Road closures and traffic advisory downtown.",
    link: "https://news.google.com/rss/articles/CBMiExampleStreets",
    canonicalUrl: "https://news.google.com/rss/articles/CBMiExampleStreets",
    publishedAt: "2026-12-03T22:14:05.000Z",
    publishedMs: Date.parse("2026-12-03T22:14:05.000Z"),
  };
  const validPrimary: FeedItem = {
    id: "primary-1",
    feedId: "runcim",
    feedName: "CIM Official",
    region: "global",
    title: "California International Marathon USATF Championships start list and Sacramento forecast",
    summary: "Dry weather forecast with 2.9 km/h calm wind on fast net-downhill course.",
    link: "https://runcim.org/registration/elite-athlete-info/",
    canonicalUrl: "https://runcim.org/registration/elite-athlete-info/",
    publishedAt: "2026-12-04T12:00:00.000Z",
    publishedMs: Date.parse("2026-12-04T12:00:00.000Z"),
  };

  assert.equal(scoreItemAgainstMarket(cimMarket, revenueNoise, features, nowMs).score, 0);
  assert.equal(scoreItemAgainstMarket(cimMarket, streetNoise, features, nowMs).score, 0);
  const validScore = scoreItemAgainstMarket(cimMarket, validPrimary, features, nowMs).score;
  assert.ok(validScore >= 50, `Expected high score for direct predictive source, got ${validScore}`);
});

test("curated-evidence.json entries and FEEDBACK_REPORT_250USDC.md payloads validate cleanly", () => {
  const repoRoot = process.cwd();
  const curatedPath = path.join(repoRoot, "data/curated-evidence.json");
  const entries = loadCuratedEntries(curatedPath);
  assert.ok(entries.length >= 10, `Expected >=10 curated entries, got ${entries.length}`);

  const uniqueMarkets = new Set<string>();
  for (const entry of entries) {
    const check = validateCuratedEntry(entry);
    assert.equal(check.valid, true, check.errors.join("; "));
    const totalItems = 1 + entry.links.length;
    assert.ok(totalItems <= 3, `Total items > 3 on ${entry.id}`);
    uniqueMarkets.add(entry.marketAddress.toLowerCase());
  }
  assert.ok(uniqueMarkets.size >= 10, `Expected >=10 distinct markets, got ${uniqueMarkets.size}`);

  const badCheck = validateCuratedEntry({
    id: "bad-wrapper",
    marketAddress: "0xf7a00109e33ade19b48217c3a8803df4bc070299",
    marketQuestion: "Test",
    verifiedAtUtc: "2026-12-04T13:35:00.000Z",
    note: "Valid note body",
    links: ["https://news.google.com/rss/articles/CBMi123"],
  });
  assert.equal(badCheck.valid, false);

  const reportMd = fs.readFileSync(path.join(repoRoot, "FEEDBACK_REPORT_250USDC.md"), "utf8");
  const payloads = parseFeedbackPayloads(reportMd);
  assert.equal(payloads.length, 3);
  assert.deepEqual(
    payloads.map((p) => p.area),
    ["api", "docs", "keys"],
  );
});
