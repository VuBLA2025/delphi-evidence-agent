import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { canonicalizeUrl, DedupeStore, makeDedupeKey, makeIdempotencyKey } from "./dedupe.js";
import { DelphiEvidenceService } from "./delphi.js";
import { fetchCompetitionMarkets, judgementPotUsdc } from "./markets.js";
import type { CompetitionMarket, EvidenceCandidate, FeedItem } from "./types.js";

export interface CuratedEvidenceEntry {
  id: string;
  marketAddress: `0x${string}`;
  marketQuestion: string;
  verifiedAtUtc: string;
  note: string;
  links: string[];
}

export interface CuratedValidationResult {
  valid: boolean;
  errors: string[];
  entry?: CuratedEvidenceEntry;
}

export interface ReadyCuratedCandidate {
  entry: CuratedEvidenceEntry;
  market: CompetitionMarket;
  candidate: EvidenceCandidate;
  hoursToCutoff: number;
  judgementPotUsdc: number;
}

export interface CuratedRunResult {
  loaded: number;
  readyCount: number;
  skippedClosed: number;
  skippedDuplicate: number;
  submittedCount: number;
  rejectedCount: number;
  totalReadyPotUsdc: number;
  readyEntries: ReadyCuratedCandidate[];
}

const DISALLOWED_WRAPPER_HOSTS = new Set([
  "news.google.com",
  "vertexaisearch.cloud.google.com",
]);

export function validateCuratedEntry(raw: unknown): CuratedValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object") {
    return { valid: false, errors: ["Entry must be a non-null object"] };
  }

  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  const marketAddress = typeof obj.marketAddress === "string" ? obj.marketAddress.trim() : "";
  const marketQuestion = typeof obj.marketQuestion === "string" ? obj.marketQuestion.trim() : "";
  const verifiedAtUtc = typeof obj.verifiedAtUtc === "string" ? obj.verifiedAtUtc.trim() : "";
  const note = typeof obj.note === "string" ? obj.note.trim() : "";
  const rawLinks = Array.isArray(obj.links) ? obj.links : [];

  if (!id) errors.push("Missing non-empty id");
  if (!/^0x[0-9a-fA-F]{40}$/.test(marketAddress)) {
    errors.push(`Invalid marketAddress: ${marketAddress || "(empty)"}`);
  }
  if (!marketQuestion) errors.push("Missing non-empty marketQuestion");
  if (!verifiedAtUtc || !Number.isFinite(Date.parse(verifiedAtUtc))) {
    errors.push(`Invalid verifiedAtUtc timestamp: ${verifiedAtUtc || "(empty)"}`);
  }
  if (!note) {
    errors.push("Missing note");
  } else if (note.length > 7900) {
    errors.push(`Note length ${note.length} exceeds 7900-char safe limit`);
  } else if (/\b(UNION\s+SELECT|DROP\s+TABLE)\b/i.test(note)) {
    errors.push("Note contains WAF-triggering SQL pattern");
  }

  if (rawLinks.length < 1 || rawLinks.length > 2) {
    errors.push(`links must have 1..2 items (got ${rawLinks.length}) to keep total items <= 3`);
  }

  const links: string[] = [];
  for (const item of rawLinks) {
    if (typeof item !== "string" || !item.trim()) {
      errors.push("Every link must be a non-empty string");
      continue;
    }
    try {
      const parsed = new URL(item.trim());
      if (parsed.protocol !== "https:") {
        errors.push(`Link must use https:// (${item})`);
        continue;
      }
      const host = parsed.hostname.toLowerCase();
      if (DISALLOWED_WRAPPER_HOSTS.has(host)) {
        errors.push(`Redirect wrapper link disallowed: ${host}`);
        continue;
      }
      links.push(item.trim());
    } catch {
      errors.push(`Invalid URL in links: ${String(item)}`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    entry: {
      id,
      marketAddress: marketAddress as `0x${string}`,
      marketQuestion,
      verifiedAtUtc,
      note,
      links,
    },
  };
}

export function loadCuratedEntries(filePath: string): CuratedEvidenceEntry[] {
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Expected array in ${filePath}`);
  }

  const entries: CuratedEvidenceEntry[] = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const check = validateCuratedEntry(parsed[i]);
    if (!check.valid || !check.entry) {
      throw new Error(`Invalid curated entry at index ${i}: ${check.errors.join("; ")}`);
    }
    entries.push(check.entry);
  }
  return entries;
}

function buildCuratedCandidate(
  entry: CuratedEvidenceEntry,
  market: CompetitionMarket,
): EvidenceCandidate {
  const canonicalUrl = canonicalizeUrl(entry.links[0]!);
  const firstLine = (entry.note.split("\n")[0] ?? entry.marketQuestion).trim();
  const title = `${entry.id} - ${firstLine}`.slice(0, 140);
  const item: FeedItem = {
    id: entry.id,
    feedId: "curated-primary",
    feedName: "Curated Primary Verification",
    region: "global",
    title,
    summary: entry.note.slice(0, 400),
    link: entry.links[0]!,
    canonicalUrl,
    publishedAt: entry.verifiedAtUtc,
    publishedMs: Date.parse(entry.verifiedAtUtc),
  };

  return {
    market,
    item,
    score: 95,
    breakdown: {
      entityOverlap: 55,
      domainMatch: 28,
      recencyBonus: 20,
      marketValueBonus: 12,
      matchedTerms: [entry.id],
      matchedDomains: [new URL(entry.links[0]!).hostname],
    },
    dedupeKey: makeDedupeKey(market.address, canonicalUrl),
    payload: {
      marketAddress: market.address,
      note: entry.note,
      links: entry.links,
      idempotencyKey: makeIdempotencyKey(market.address, `curated://${entry.id}`),
    },
  };
}

export interface CuratedSubmissionOptions {
  curatedPath?: string;
  argv?: string[];
  fetchFn?: typeof fetch;
  nowMs?: number;
}

export async function runCuratedSubmission(
  opts: CuratedSubmissionOptions = {},
): Promise<CuratedRunResult> {
  const argv = opts.argv ?? process.argv.slice(2);
  const fetchFn = opts.fetchFn ?? fetch;
  const nowMs = opts.nowMs ?? Date.now();
  const config = loadConfig(argv);
  const curatedPath =
    opts.curatedPath ?? path.resolve(process.cwd(), "data/curated-evidence.json");

  const entries = loadCuratedEntries(curatedPath);
  const allMarkets = await fetchCompetitionMarkets(config.marketsUrl, fetchFn);
  const marketMap = new Map<string, CompetitionMarket>(
    allMarkets.map((m) => [m.address.toLowerCase(), m]),
  );

  const dedupeStore = new DedupeStore(
    path.join(config.dataDir, "submitted-evidence.json"),
  );

  let skippedClosed = 0;
  let skippedDuplicate = 0;
  const readyEntries: ReadyCuratedCandidate[] = [];

  for (const entry of entries) {
    const market = marketMap.get(entry.marketAddress.toLowerCase());
    if (!market || !market.evidenceOpen || market.status !== "open") {
      skippedClosed += 1;
      continue;
    }
    const cutoffMs = Date.parse(market.evidenceCutoffAt);
    const potUsdc = judgementPotUsdc(market);
    if ((Number.isFinite(cutoffMs) && cutoffMs <= nowMs) || potUsdc <= 0) {
      skippedClosed += 1;
      continue;
    }

    const candidate = buildCuratedCandidate(entry, market);
    if (
      dedupeStore.hasDuplicate(
        market.address,
        candidate.item.canonicalUrl,
        candidate.item.title,
      )
    ) {
      skippedDuplicate += 1;
      continue;
    }

    const hoursToCutoff = Number.isFinite(cutoffMs)
      ? Math.max(0, (cutoffMs - nowMs) / 3_600_000)
      : 0;

    readyEntries.push({
      entry,
      market,
      candidate,
      hoursToCutoff,
      judgementPotUsdc: potUsdc,
    });
  }

  const totalReadyPotUsdc = Number(
    readyEntries.reduce((sum, r) => sum + r.judgementPotUsdc, 0).toFixed(2),
  );

  console.log(
    `[delphi-curated] Mode: ${config.dryRun ? "DRY-RUN ($0, zero signed/auth calls)" : "LIVE ($0 stake)"}`,
  );
  console.log(
    `[delphi-curated] Loaded ${entries.length} curated entries -> ready: ${readyEntries.length}, skippedClosed: ${skippedClosed}, skippedDuplicate: ${skippedDuplicate}, totalRemainingPot: $${totalReadyPotUsdc.toFixed(2)}`,
  );

  if (config.dryRun) {
    for (let i = 0; i < readyEntries.length; i += 1) {
      const r = readyEntries[i]!;
      console.log(
        `  #${i + 1} [${r.entry.id}] ${r.market.address} | YES ${(r.market.odds.yes * 100).toFixed(1)}% | Pot $${r.judgementPotUsdc.toFixed(2)} | Cutoff in ${r.hoursToCutoff.toFixed(1)}h (${r.market.evidenceCutoffAt})`,
      );
      console.log(
        `      Q: ${r.market.question}\n      note=${r.entry.note.length} chars, links=${r.entry.links.length} (${r.entry.links.join(" | ")})`,
      );
    }
    if (readyEntries[0]) {
      console.log("\n[delphi-curated] Sample SubmitEvidenceParams (#1 DRY-RUN):");
      console.log(JSON.stringify(readyEntries[0].candidate.payload, null, 2));
    }
    return {
      loaded: entries.length,
      readyCount: readyEntries.length,
      skippedClosed,
      skippedDuplicate,
      submittedCount: 0,
      rejectedCount: 0,
      totalReadyPotUsdc,
      readyEntries,
    };
  }

  // LIVE MODE
  const service = new DelphiEvidenceService(config, fetchFn);
  const diag = await service.diagnoseAccess();
  console.log(`[delphi-curated] Preflight: ${diag.guidance}`);
  if (!diag.ok) {
    throw new Error(`Preflight failed: ${diag.guidance}`);
  }

  const termsStatus = await service.ensureTermsAccepted();
  if (!termsStatus.accepted) {
    throw new Error(
      `Terms not accepted. Read ${termsStatus.url} and set DELPHI_ACCEPT_TERMS=${termsStatus.version} in .env.`,
    );
  }

  const hasExplicitMax = argv.includes("--max");
  const cap = hasExplicitMax ? config.maxSubmissionsPerRun : readyEntries.length;
  const hourlyRemaining = diag.limits?.submitsLeftThisHour ?? readyEntries.length;
  const budget = Math.min(cap, hourlyRemaining);

  let submittedCount = 0;
  let rejectedCount = 0;
  for (const r of readyEntries) {
    if (submittedCount >= budget) break;
    const outcome = await service.submitCandidate(r.candidate);
    console.log(
      `[delphi-curated] ${outcome.action} | ${r.entry.id} (${r.market.address}) | ${outcome.reason}`,
    );

    if (outcome.action === "submitted" || outcome.action === "rejected") {
      dedupeStore.record({
        marketAddress: r.market.address,
        canonicalUrl: r.candidate.item.canonicalUrl,
        title: r.candidate.item.title,
        idempotencyKey: r.candidate.payload.idempotencyKey ?? "",
        submissionId: outcome.submissionId,
        status: outcome.action === "submitted" ? "submitted" : "rejected",
      });
      if (outcome.action === "submitted") submittedCount += 1;
      else rejectedCount += 1;
    }
  }

  console.log(
    `[delphi-curated] Live run finished. Submitted: ${submittedCount}, Rejected: ${rejectedCount}, Budget: ${budget}.`,
  );

  return {
    loaded: entries.length,
    readyCount: readyEntries.length,
    skippedClosed,
    skippedDuplicate,
    submittedCount,
    rejectedCount,
    totalReadyPotUsdc,
    readyEntries,
  };
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("submit-curated.ts") ||
    process.argv[1].endsWith("submit-curated.js"));

if (isDirectExecution) {
  runCuratedSubmission().catch((err) => {
    console.error(
      `[delphi-curated] Fatal: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exitCode = 1;
  });
}
