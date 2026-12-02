import { DEFAULT_USER_AGENT } from "./config.js";
import type { CompetitionMarket } from "./types.js";

export interface MarketFilterOptions {
  minYesOdds?: number;
  maxYesOdds?: number;
  nowMs?: number;
  requireJudgementPot?: boolean;
}

export async function fetchCompetitionMarkets(
  marketsUrl: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 8_000,
): Promise<CompetitionMarket[]> {
  const res = await fetchFn(marketsUrl, {
    headers: {
      Accept: "application/json",
      "User-Agent": DEFAULT_USER_AGENT,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    throw new Error(
      `Failed to fetch competition markets (${res.status} ${res.statusText}) from ${marketsUrl}`,
    );
  }

  const parsed: unknown = await res.json();
  if (!Array.isArray(parsed)) {
    throw new Error(`Expected array from ${marketsUrl}, got ${typeof parsed}`);
  }
  return parsed as CompetitionMarket[];
}

export function judgementPotUsdc(market: CompetitionMarket): number {
  try {
    return Number(BigInt(market.potsRemaining.judgement)) / 1_000_000;
  } catch {
    return 0;
  }
}

export function computeMarketPriority(
  market: CompetitionMarket,
  nowMs = Date.now(),
): number {
  const yes = market.odds?.yes ?? 0.5;
  // Uncertainty peaks at 0.50 (1.0) and approaches 0 at extremes
  const uncertainty = Math.max(0, 1 - Math.abs(yes - 0.5) * 2);
  const remUsdc = judgementPotUsdc(market);
  const potFactor = Math.min(1, remUsdc / 20);
  const cutoffMs = Date.parse(market.evidenceCutoffAt);
  const hoursToCutoff = Number.isFinite(cutoffMs)
    ? Math.max(0.5, (cutoffMs - nowMs) / 3_600_000)
    : 72;
  // Slightly favor markets closing within 72h where fresh news has highest impact
  const urgencyBonus = hoursToCutoff <= 72 ? 0.25 * (1 - hoursToCutoff / 72) : 0;
  return Number((uncertainty * 0.5 + potFactor * 0.35 + urgencyBonus).toFixed(4));
}

export function filterOpenEvidenceMarkets(
  markets: CompetitionMarket[],
  opts: MarketFilterOptions = {},
): CompetitionMarket[] {
  const nowMs = opts.nowMs ?? Date.now();
  const minYes = opts.minYesOdds ?? 0.10;
  const maxYes = opts.maxYesOdds ?? 0.90;
  const requirePot = opts.requireJudgementPot ?? true;

  return markets
    .filter((m) => {
      if (!m.evidenceOpen) return false;
      if (m.status !== "open") return false;
      const cutoffMs = Date.parse(m.evidenceCutoffAt);
      if (Number.isFinite(cutoffMs) && cutoffMs <= nowMs) return false;
      const yes = m.odds?.yes;
      if (typeof yes === "number" && (yes < minYes || yes > maxYes)) {
        return false;
      }
      if (requirePot && judgementPotUsdc(m) <= 0) return false;
      return true;
    })
    .sort((a, b) => computeMarketPriority(b, nowMs) - computeMarketPriority(a, nowMs));
}
