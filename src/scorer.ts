import { makeDedupeKey, makeIdempotencyKey } from "./dedupe.js";
import type { DedupeStore } from "./dedupe.js";
import { computeMarketPriority } from "./markets.js";
import type {
  CompetitionMarket,
  EvidenceCandidate,
  FeedItem,
  ScoreBreakdown,
} from "./types.js";

const STOPWORDS = new Set([
  // English function/glue words
  "about", "above", "after", "again", "against", "all", "already", "also", "and",
  "any", "are", "around", "because", "been", "before", "being", "below", "between",
  "both", "but", "can", "could", "did", "does", "done", "during", "each", "either",
  "even", "every", "few", "for", "from", "had", "has", "have", "her", "here", "him",
  "his", "how", "into", "its", "just", "less", "like", "many", "may", "might",
  "more", "most", "much", "must", "new", "not", "now", "off", "one", "only", "other",
  "our", "out", "over", "own", "per", "same", "see", "she", "should", "some", "still",
  "such", "than", "that", "the", "their", "them", "then", "there", "these", "they",
  "this", "those", "through", "too", "two", "under", "until", "very", "was", "way",
  "were", "what", "when", "where", "which", "while", "who", "will", "with", "within",
  "without", "would", "you", "your",
  // Months / calendar / units
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
  "january", "february", "march", "april", "june", "july", "august", "september",
  "october", "november", "december", "utc", "gmt", "kst", "jst", "est", "day",
  "days", "week", "weeks", "month", "months", "year", "years", "date", "time",
  // Generic prediction-market / legislative / statistical framing words
  "act", "announced", "announcement", "annual", "annualized", "approve", "approved",
  "approving", "assembly", "bill", "change", "city", "clarifications", "close",
  "closed", "compared", "confidence", "confirmed", "council", "criteria", "current",
  "cut", "daily", "data", "decimals", "drivers", "election", "end", "ending",
  "estimate", "existing", "extend", "federal", "fewer", "figure", "final", "finish",
  "first", "fiscal", "general", "government", "growth", "headline", "held", "higher",
  "house", "including", "increase", "index", "issue", "issuing", "later", "law",
  "leader", "league", "least", "led", "level", "list", "local", "lower", "majority",
  "map", "market", "matches", "member", "men", "million", "minimum", "ministry",
  "model", "monthly", "motion", "national", "net", "next", "night", "north", "northern",
  "number", "official", "open", "operator", "order", "outcome", "pass", "passed", "passing",
  "percent", "percentage", "phase", "plenary", "point", "points", "popular",
  "preliminary", "press", "price", "prices", "private", "prize", "production",
  "property", "provisional", "publish", "published", "quarter", "rank", "rate",
  "reading", "record", "release", "released", "report", "reported", "reports",
  "resolution", "result", "results", "revenue", "seasonally", "seat", "seats",
  "second", "session", "set", "settlement", "share", "shares", "show", "shows",
  "situation", "south", "southern", "stage", "standings", "state", "stated", "strictly",
  "table", "tagged", "tax", "third", "tonnes", "total", "totals", "valid", "vote",
  "voted", "votes", "weekly", "win", "window", "winner", "wins", "world",
]);

interface MarketFeatures {
  anchorTerms: Set<string>;
  weightedTerms: Map<string, number>;
  sourceDomains: Set<string>;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(/[^a-z0-9.\-]+/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[.\-]+|[.\-]+$/g, ""))
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d{1,4}$/.test(t));
}

function extractDomains(urls: string[]): Set<string> {
  const domains = new Set<string>();
  for (const raw of urls) {
    try {
      const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
      if (host) domains.add(host);
    } catch {
      // ignore invalid url
    }
  }
  return domains;
}

export function extractMarketFeatures(market: CompetitionMarket): MarketFeatures {
  const weightedTerms = new Map<string, number>();
  const anchorTerms = new Set<string>();

  const addTerms = (text: string, baseWeight: number, isQuestion: boolean) => {
    const rawWords = text
      .replace(/['’]s\b/g, "")
      .replace(/[^a-zA-Z0-9.\-]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3);

    for (const raw of rawWords) {
      const clean = raw.replace(/^[.\-]+|[.\-]+$/g, "");
      const lower = clean.toLowerCase();
      if (lower.length < 3 || STOPWORDS.has(lower) || /^\d{1,4}$/.test(lower)) {
        continue;
      }

      const isAcronym = /^[A-Z]{2,6}$/.test(clean);
      const isProper = /^[A-Z][a-z]{2,}/.test(clean);
      const isTechSlug = clean.includes("-") || clean.includes(".");
      const multiplier = isAcronym ? 2.4 : isTechSlug ? 2.2 : isProper ? 1.7 : 1.0;
      const weight = baseWeight * multiplier;

      if (isQuestion && (isAcronym || isProper || isTechSlug || lower.length >= 6)) {
        anchorTerms.add(lower);
      }

      const prev = weightedTerms.get(lower) ?? 0;
      if (weight > prev) weightedTerms.set(lower, weight);
    }
  };

  addTerms(market.question, 10, true);
  addTerms(market.resolutionCriteria.slice(0, 700), 4, false);

  // Fallback: if question yielded no anchor terms, promote all question terms
  if (anchorTerms.size === 0) {
    for (const term of tokenize(market.question)) {
      anchorTerms.add(term);
    }
  }

  return {
    anchorTerms,
    weightedTerms,
    sourceDomains: extractDomains(market.dataSources ?? []),
  };
}

/**
 * Sanitize note text so WAF/Cloudflare rules (e.g. SQL-like keywords mentioned in skill.md)
 * cannot trigger a false-positive HTML 403 upload refusal, and strictly enforce the 8,000-char cap.
 */
export function buildEvidenceNote(
  market: CompetitionMarket,
  item: FeedItem,
  breakdown: ScoreBreakdown,
): string {
  const dateLabel = item.publishedAt
    ? item.publishedAt.slice(0, 10)
    : new Date().toISOString().slice(0, 10);

  const cleanTitle = item.title.replace(/\s+/g, " ").trim();
  const cleanSummary = item.summary.replace(/\s+/g, " ").trim().slice(0, 420);
  const matchedList = breakdown.matchedTerms.slice(0, 6).join(", ");

  const lines = [
    `As of ${dateLabel} (UTC), ${item.feedName} reported: "${cleanTitle}".`,
    cleanSummary ? `Key facts: ${cleanSummary}` : "",
    item.publishedAt ? `Published timestamp (UTC): ${item.publishedAt}.` : "",
    `Target market question: ${market.question}`,
    matchedList ? `Matched market entities/terms: ${matchedList}.` : "",
    `Source URL: ${item.canonicalUrl}`,
  ].filter(Boolean);

  const rawNote = lines.join("\n").replace(/\b(UNION\s+SELECT|DROP\s+TABLE)\b/gi, "[redacted]");
  return rawNote.slice(0, 7900);
}

const NOISE_PHRASE_REGEX =
  /\b(streets?\s+(?:are|will\s+be)\s+closing|road\s+closures?|street\s+closures?|traffic\s+advisory|detours?|parking\s+restrictions?|expected\s+to\s+generate|economic\s+impact|tourism\s+(?:boost|revenue|dollars))\b/i;

const PREDICTIVE_SIGNAL_REGEX =
  /\b(forecast|temperature|weather|rain(?:fall)?|precip(?:itation)?|wind|gusts?|humidity|withdr[ae]w(?:al|n)?|injur(?:y|ed)|start\s+list|entry\s+list|personal\s+best|standings?|qualif(?:ying|ication)|practice|pole\s+position|metar|gauge|water\s+level|demand\s+forecast|mw|megawatts?|adopt(?:ed|s)?|motion|votes?\s+in\s+favou?r|judgment|ruling|verdict|complaint|gdp|cpi|inflation|preliminary|estimate|release|released|published|preview|v\d+\.\d+|tag(?:ged)?)\b/i;

function evaluateItemSignalQuality(
  item: FeedItem,
  domainMatch: number,
): { reject: boolean; penalty: number } {
  let isGoogleNewsWrapper = false;
  try {
    const parsed = new URL(item.canonicalUrl);
    const host = parsed.hostname.toLowerCase();
    isGoogleNewsWrapper =
      host === "news.google.com" &&
      parsed.pathname.toLowerCase().includes("/rss/articles");
  } catch {
    // ignore malformed url
  }

  const combinedText = `${item.title} ${item.summary}`;
  const hasNoisePhrase = NOISE_PHRASE_REGEX.test(combinedText);
  const hasPredictiveSignal = PREDICTIVE_SIGNAL_REGEX.test(combinedText);

  if (hasNoisePhrase && domainMatch === 0 && !hasPredictiveSignal) {
    return { reject: true, penalty: 0 };
  }
  if (isGoogleNewsWrapper && domainMatch === 0 && !hasPredictiveSignal) {
    return { reject: true, penalty: 0 };
  }

  const penalty = (isGoogleNewsWrapper ? 18 : 0) + (hasNoisePhrase ? 15 : 0);
  return { reject: false, penalty };
}

export function scoreItemAgainstMarket(
  market: CompetitionMarket,
  item: FeedItem,
  features: MarketFeatures,
  nowMs = Date.now(),
): { score: number; breakdown: ScoreBreakdown } {
  const titleTokens = new Set(tokenize(item.title));
  const summaryTokens = new Set(tokenize(item.summary));

  let entityOverlap = 0;
  let anchorHitsInTitle = 0;
  let anchorHitsTotal = 0;
  const matchedTerms: string[] = [];

  for (const [term, weight] of features.weightedTerms.entries()) {
    const inTitle = titleTokens.has(term);
    const inSummary = !inTitle && summaryTokens.has(term);
    if (inTitle || inSummary) {
      entityOverlap += inTitle ? weight : weight * 0.45;
      matchedTerms.push(term);
      if (features.anchorTerms.has(term)) {
        anchorHitsTotal += 1;
        if (inTitle) anchorHitsInTitle += 1;
      }
    }
  }

  const matchedDomains: string[] = [];
  let domainMatch = 0;
  try {
    const itemHost = new URL(item.canonicalUrl).hostname.toLowerCase().replace(/^www\./, "");
    for (const domain of features.sourceDomains) {
      if (itemHost === domain || itemHost.endsWith(`.${domain}`)) {
        domainMatch = 28;
        matchedDomains.push(domain);
        break;
      }
    }
  } catch {
    // ignore
  }

  const signalQuality = evaluateItemSignalQuality(item, domainMatch);

  // Strict precision gate: require an anchor entity in title OR >=2 anchor hits OR official source domain + (>=2 terms or anchor in title)
  const passesGate =
    !signalQuality.reject &&
    ((anchorHitsInTitle >= 1 && matchedTerms.length >= 2) ||
      anchorHitsTotal >= 2 ||
      (domainMatch > 0 && (matchedTerms.length >= 2 || anchorHitsInTitle >= 1)));

  if (!passesGate) {
    return {
      score: 0,
      breakdown: {
        entityOverlap: 0,
        domainMatch: 0,
        recencyBonus: 0,
        marketValueBonus: 0,
        matchedTerms: [],
        matchedDomains: [],
      },
    };
  }

  let recencyBonus = 4;
  if (item.publishedMs !== null) {
    const ageHours = (nowMs - item.publishedMs) / 3_600_000;
    if (ageHours <= 6) recencyBonus = 20;
    else if (ageHours <= 24) recencyBonus = 15;
    else if (ageHours <= 72) recencyBonus = 9;
    else if (ageHours <= 168) recencyBonus = 3;
    else recencyBonus = -10;
  }

  const marketPriority = computeMarketPriority(market, nowMs);
  const marketValueBonus = Number((marketPriority * 12).toFixed(2));

  const cappedOverlap = Math.min(55, Number(entityOverlap.toFixed(2)));
  const total = Math.max(
    0,
    Math.min(
      100,
      Number(
        (
          cappedOverlap +
          domainMatch +
          recencyBonus +
          marketValueBonus -
          signalQuality.penalty
        ).toFixed(2),
      ),
    ),
  );

  return {
    score: total,
    breakdown: {
      entityOverlap: cappedOverlap,
      domainMatch,
      recencyBonus,
      marketValueBonus,
      matchedTerms: matchedTerms.slice(0, 10),
      matchedDomains,
    },
  };
}

export interface CandidateSelectionOptions {
  minScore?: number;
  maxPerMarket?: number;
  nowMs?: number;
  dedupeStore?: DedupeStore;
}

export function buildEvidenceCandidates(
  markets: CompetitionMarket[],
  items: FeedItem[],
  opts: CandidateSelectionOptions = {},
): EvidenceCandidate[] {
  const minScore = opts.minScore ?? 35;
  const maxPerMarket = opts.maxPerMarket ?? 2;
  const nowMs = opts.nowMs ?? Date.now();
  const dedupeStore = opts.dedupeStore;

  const candidates: EvidenceCandidate[] = [];

  for (const market of markets) {
    const features = extractMarketFeatures(market);
    const marketMatches: EvidenceCandidate[] = [];

    for (const item of items) {
      if (
        dedupeStore &&
        dedupeStore.hasDuplicate(market.address, item.canonicalUrl, item.title)
      ) {
        continue;
      }

      const { score, breakdown } = scoreItemAgainstMarket(
        market,
        item,
        features,
        nowMs,
      );

      if (score < minScore) continue;

      const note = buildEvidenceNote(market, item, breakdown);
      const idempotencyKey = makeIdempotencyKey(market.address, item.canonicalUrl);

      marketMatches.push({
        market,
        item,
        score,
        breakdown,
        dedupeKey: makeDedupeKey(market.address, item.canonicalUrl),
        payload: {
          marketAddress: market.address,
          note,
          // Strictly 2 items total (1 note + 1 link) <= API max 3 items
          links: [item.canonicalUrl],
          idempotencyKey,
        },
      });
    }

    marketMatches.sort((a, b) => b.score - a.score);
    candidates.push(...marketMatches.slice(0, maxPerMarket));
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}
