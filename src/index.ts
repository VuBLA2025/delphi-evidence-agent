import path from "node:path";
import { loadConfig } from "./config.js";
import { DedupeStore } from "./dedupe.js";
import { DelphiEvidenceService } from "./delphi.js";
import {
  buildMarketQueryFeeds,
  DEFAULT_FEED_SOURCES,
  fetchAllFeeds,
} from "./feeds.js";
import {
  fetchCompetitionMarkets,
  filterOpenEvidenceMarkets,
  judgementPotUsdc,
} from "./markets.js";
import { buildEvidenceCandidates } from "./scorer.js";
import type { AgentConfig, EvidenceCandidate } from "./types.js";

export interface CycleResult {
  totalMarkets: number;
  openMarkets: number;
  succeededFeeds: number;
  failedFeeds: number;
  fetchedItems: number;
  candidates: EvidenceCandidate[];
  submittedCount: number;
}

export async function runCycle(
  config: AgentConfig,
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<CycleResult> {
  const dedupePath = path.join(config.dataDir, "submitted-evidence.json");
  const dedupeStore = new DedupeStore(dedupePath);

  console.log(
    `[delphi-agent] Mode: ${config.dryRun ? "DRY-RUN ($0, no signing/submission)" : "LIVE (Delphi Evidence API, $0 stake)"}`,
  );
  console.log(`[delphi-agent] Fetching live markets from ${config.marketsUrl} ...`);

  const allMarkets = await fetchCompetitionMarkets(config.marketsUrl, fetchFn);
  const openMarkets = filterOpenEvidenceMarkets(allMarkets, {
    minYesOdds: config.minYesOdds,
    maxYesOdds: config.maxYesOdds,
    nowMs,
  });

  console.log(
    `[delphi-agent] Markets: ${allMarkets.length} total, ${openMarkets.length} eligible open evidence markets (odds ${config.minYesOdds}..${config.maxYesOdds}, pot > 0).`,
  );

  if (openMarkets.length === 0) {
    console.log("[delphi-agent] No eligible open competition markets found right now.");
    return {
      totalMarkets: allMarkets.length,
      openMarkets: 0,
      succeededFeeds: 0,
      failedFeeds: 0,
      fetchedItems: 0,
      candidates: [],
      submittedCount: 0,
    };
  }

  console.log("\n[delphi-agent] Top 5 prioritized open markets:");
  for (const m of openMarkets.slice(0, 5)) {
    console.log(
      `  • ${m.address} | ${m.category} | YES ${(m.odds.yes * 100).toFixed(1)}% | Pot $${judgementPotUsdc(m).toFixed(2)} | Cutoff ${m.evidenceCutoffAt}\n    ${m.question}`,
    );
  }

  // Combine curated global/Asian/tech feeds with dynamic market-targeted Google News RSS feeds
  const dynamicFeeds = buildMarketQueryFeeds(openMarkets, 6);
  const feedSources = [...DEFAULT_FEED_SOURCES, ...dynamicFeeds];
  console.log(
    `\n[delphi-agent] Fetching ${feedSources.length} public RSS/Atom feeds (${DEFAULT_FEED_SOURCES.length} static + ${dynamicFeeds.length} market-targeted)...`,
  );

  const feedSummary = await fetchAllFeeds(feedSources, fetchFn, 6_000);
  console.log(
    `[delphi-agent] Feeds OK: ${feedSummary.succeededFeeds}/${feedSources.length} (${feedSummary.items.length} unique articles; ${feedSummary.failedFeeds.length} timed out/failed).`,
  );

  const candidates = buildEvidenceCandidates(openMarkets, feedSummary.items, {
    minScore: config.minScore,
    maxPerMarket: 2,
    nowMs,
    dedupeStore,
  });

  console.log(
    `[delphi-agent] Scored ${candidates.length} novel candidate evidence item(s) >= minScore (${config.minScore}). Dedupe store size: ${dedupeStore.size()}.`,
  );

  const topCandidates = candidates.slice(0, config.maxSubmissionsPerRun);

  if (config.dryRun) {
    console.log(
      `\n================ DRY-RUN CANDIDATE PAYLOADS (top ${topCandidates.length}) ================`,
    );
    if (topCandidates.length === 0) {
      console.log(
        "No candidates exceeded minScore in this snapshot. Try lowering --min-score (e.g. --min-score 20).",
      );
    }
    for (let i = 0; i < topCandidates.length; i += 1) {
      const c = topCandidates[i]!;
      console.log(
        `\n#${i + 1} [Score ${c.score}/100] Market: ${c.market.question}`,
      );
      console.log(
        `   Address: ${c.market.address} | YES ${(c.market.odds.yes * 100).toFixed(1)}% | Judgement Pot Left: $${judgementPotUsdc(c.market).toFixed(2)}`,
      );
      console.log(
        `   Source:  ${c.item.feedName} (${c.item.region}) | Published: ${c.item.publishedAt ?? "unknown"}`,
      );
      console.log(
        `   Factors: entity=${c.breakdown.entityOverlap}, domain=${c.breakdown.domainMatch}, recency=${c.breakdown.recencyBonus}, marketVal=${c.breakdown.marketValueBonus} | terms=[${c.breakdown.matchedTerms.join(", ")}]`,
      );
      console.log("   SDK SubmitEvidenceParams (DRY-RUN, NOT SENT):");
      console.log(
        JSON.stringify(c.payload, null, 2)
          .split("\n")
          .map((line) => `     ${line}`)
          .join("\n"),
      );
    }
    console.log(
      "\n[delphi-agent] Dry-run complete. Zero API calls signed, $0 spent, dedupe store unchanged.",
    );
    return {
      totalMarkets: allMarkets.length,
      openMarkets: openMarkets.length,
      succeededFeeds: feedSummary.succeededFeeds,
      failedFeeds: feedSummary.failedFeeds.length,
      fetchedItems: feedSummary.items.length,
      candidates,
      submittedCount: 0,
    };
  }

  // LIVE MODE
  const service = new DelphiEvidenceService(config, fetchFn);
  const diag = await service.diagnoseAccess();
  console.log(`\n[delphi-agent] Preflight access check: ${diag.guidance}`);
  if (!diag.ok) {
    throw new Error(`Preflight failed: ${diag.guidance}`);
  }

  if (config.privateKey) {
    try {
      const wallet = await service.readOptionalWalletSummary();
      if (wallet) {
        console.log(
          `[delphi-agent] Optional signer wallet (${wallet.address}): ${wallet.usdcBalance} (not spent; Evidence API uses $0 stake).`,
        );
      }
    } catch (err) {
      console.log(
        `[delphi-agent] Optional wallet balance check skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const termsStatus = await service.ensureTermsAccepted();
  if (!termsStatus.accepted) {
    throw new Error(
      `Terms not accepted. Read ${termsStatus.url} and set DELPHI_ACCEPT_TERMS=${termsStatus.version} in .env before running live submissions.`,
    );
  }

  const hourlyRemaining = diag.limits?.submitsLeftThisHour ?? config.maxSubmissionsPerRun;
  const budget = Math.min(config.maxSubmissionsPerRun, hourlyRemaining);
  if (budget <= 0) {
    console.log(
      `[delphi-agent] Hourly submission limit reached. Resets at ${diag.limits?.hourEndsAt ?? "next UTC hour"}.`,
    );
    return {
      totalMarkets: allMarkets.length,
      openMarkets: openMarkets.length,
      succeededFeeds: feedSummary.succeededFeeds,
      failedFeeds: feedSummary.failedFeeds.length,
      fetchedItems: feedSummary.items.length,
      candidates,
      submittedCount: 0,
    };
  }

  let submittedCount = 0;
  for (const candidate of candidates) {
    if (submittedCount >= budget) break;
    const outcome = await service.submitCandidate(candidate);
    console.log(
      `[delphi-agent] ${outcome.action} | ${outcome.marketAddress} | ${outcome.reason}`,
    );

    if (outcome.action === "submitted" || outcome.action === "rejected") {
      dedupeStore.record({
        marketAddress: candidate.market.address,
        canonicalUrl: candidate.item.canonicalUrl,
        title: candidate.item.title,
        idempotencyKey: candidate.payload.idempotencyKey ?? "",
        submissionId: outcome.submissionId,
        status: outcome.action === "submitted" ? "submitted" : "rejected",
      });
      if (outcome.action === "submitted") {
        submittedCount += 1;
      }
    }
  }

  console.log(`[delphi-agent] Live cycle finished. Submitted: ${submittedCount}.`);
  return {
    totalMarkets: allMarkets.length,
    openMarkets: openMarkets.length,
    succeededFeeds: feedSummary.succeededFeeds,
    failedFeeds: feedSummary.failedFeeds.length,
    fetchedItems: feedSummary.items.length,
    candidates,
    submittedCount,
  };
}

async function main(): Promise<void> {
  const config = loadConfig();

  if (config.checkKeyOnly) {
    const service = new DelphiEvidenceService(config);
    const diag = await service.diagnoseAccess();
    console.log(JSON.stringify(diag, null, 2));
    process.exitCode = diag.ok ? 0 : 1;
    return;
  }

  if (!config.loop) {
    await runCycle(config);
    return;
  }

  console.log(
    `[delphi-agent] Starting continuous loop (interval=${config.pollIntervalMs}ms). Press Ctrl+C to stop.`,
  );
  for (;;) {
    try {
      await runCycle(config);
    } catch (err) {
      console.error(
        `[delphi-agent] Cycle error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, config.pollIntervalMs));
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("index.ts") || process.argv[1].endsWith("index.js"));

if (isDirectExecution) {
  main().catch((err) => {
    console.error(
      `[delphi-agent] Fatal: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exitCode = 1;
  });
}
