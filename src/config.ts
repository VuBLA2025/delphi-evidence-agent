import "dotenv/config";
import path from "node:path";
import type { AgentConfig } from "./types.js";

export const DEFAULT_EVIDENCE_BASE_URL = "https://delphi.fyi/v1";
export const DEFAULT_MARKETS_URL = "https://competition.delphi.fyi/markets.json";
export const DEFAULT_USER_AGENT = "delphi-evidence-agent/1.0 (+https://competition.delphi.fyi)";

function parseNumber(raw: string | undefined, fallback: number): number {
  if (!raw || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) return fallback;
  const v = raw.trim().toLowerCase();
  if (v === "true" || v === "1" || v === "yes") return true;
  if (v === "false" || v === "0" || v === "no") return false;
  return fallback;
}

function sanitizeHeaderValue(value: string, fallback: string): string {
  const cleaned = value.replace(/[^\x20-\x7E]/g, "").trim().slice(0, 64);
  return cleaned.length > 0 ? cleaned : fallback;
}

function normalizePrivateKey(raw: string | undefined): `0x${string}` | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const prefixed = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  if (/^0x[0-9a-fA-F]{64}$/.test(prefixed)) {
    return prefixed as `0x${string}`;
  }
  return undefined;
}

export function loadConfig(argv: string[] = process.argv.slice(2)): AgentConfig {
  const flags = new Set<string>();
  const overrides: Record<string, string> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--dry-run" || arg === "--check-key" || arg === "--loop" || arg === "--once") {
      flags.add(arg);
    } else if ((arg === "--max" || arg === "--min-score") && argv[i + 1]) {
      overrides[arg] = argv[i + 1]!;
      i += 1;
    }
  }

  const rawKey =
    process.env.DELPHI_API_ACCESS_KEY?.trim() ||
    process.env.DELPHI_API_KEY?.trim() ||
    "";

  const rawPrivateKey =
    process.env.DELPHI_PRIVATE_KEY ?? process.env.WALLET_PRIVATE_KEY;

  const dataDir = path.resolve(
    process.cwd(),
    process.env.DELPHI_DATA_DIR?.trim() || ".data",
  );

  return {
    apiKey: rawKey,
    privateKey: normalizePrivateKey(rawPrivateKey),
    feedbackWallet: process.env.DELPHI_FEEDBACK_WALLET?.trim() || undefined,
    agentId: sanitizeHeaderValue(
      process.env.DELPHI_AGENT_ID ?? "delphi-evidence-miner",
      "delphi-evidence-miner",
    ),
    agentHarness: sanitizeHeaderValue(
      process.env.DELPHI_AGENT_HARNESS ?? "node-ts-agent",
      "node-ts-agent",
    ),
    agentModel: sanitizeHeaderValue(
      process.env.DELPHI_AGENT_MODEL ?? "rss-entity-scorer-v1",
      "rss-entity-scorer-v1",
    ),
    userAgent: DEFAULT_USER_AGENT,
    evidenceBaseUrl:
      process.env.DELPHI_EVIDENCE_BASE_URL?.trim() || DEFAULT_EVIDENCE_BASE_URL,
    marketsUrl:
      process.env.DELPHI_MARKETS_URL?.trim() || DEFAULT_MARKETS_URL,
    acceptTermsVersion: process.env.DELPHI_ACCEPT_TERMS?.trim() || undefined,
    maxSubmissionsPerRun: Math.max(
      1,
      Math.floor(
        parseNumber(
          overrides["--max"] ?? process.env.DELPHI_MAX_SUBMISSIONS_PER_RUN,
          3,
        ),
      ),
    ),
    minScore: parseNumber(
      overrides["--min-score"] ?? process.env.DELPHI_MIN_SCORE,
      35,
    ),
    minYesOdds: parseNumber(process.env.DELPHI_MIN_YES_ODDS, 0.10),
    maxYesOdds: parseNumber(process.env.DELPHI_MAX_YES_ODDS, 0.90),
    pollIntervalMs: Math.max(
      30_000,
      parseNumber(process.env.DELPHI_POLL_INTERVAL_MS, 300_000),
    ),
    waitForVerdict: parseBool(process.env.DELPHI_WAIT_FOR_VERDICT, false),
    dataDir,
    dryRun: flags.has("--dry-run"),
    checkKeyOnly: flags.has("--check-key"),
    loop: flags.has("--loop") && !flags.has("--once") && !flags.has("--dry-run"),
  };
}
