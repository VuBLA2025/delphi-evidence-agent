import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DedupeRecord, DedupeStoreData } from "./types.js";

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "source",
  "oc",
  "at_medium",
  "at_campaign",
  "maca",
]);

export function canonicalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    parsed.hash = "";
    parsed.hostname = parsed.hostname.toLowerCase();
    for (const key of [...parsed.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.searchParams.sort();
    let normalized = parsed.toString();
    if (normalized.endsWith("/") && parsed.pathname !== "/") {
      normalized = normalized.slice(0, -1);
    }
    return normalized;
  } catch {
    return trimmed;
  }
}

export function normalizeHeadline(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f\u1e00-\u1eff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function hashString(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function makeDedupeKey(marketAddress: string, canonicalUrl: string): string {
  return hashString(`${marketAddress.toLowerCase()}::${canonicalUrl}`).slice(0, 24);
}

/**
 * Deterministic UUID-formatted idempotency key derived from (marketAddress, canonicalUrl)
 * so network retries never create duplicate Delphi submissions.
 */
export function makeIdempotencyKey(marketAddress: string, canonicalUrl: string): string {
  const hex = hashString(`delphi-evidence::${marketAddress.toLowerCase()}::${canonicalUrl}`);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `a${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

export class DedupeStore {
  private readonly filePath: string;
  private data: DedupeStoreData;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.data = this.load();
  }

  private load(): DedupeStoreData {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as Partial<DedupeStoreData>;
        if (parsed && parsed.records && typeof parsed.records === "object") {
          return {
            version: 1,
            updatedAt: parsed.updatedAt ?? new Date().toISOString(),
            records: parsed.records,
          };
        }
      }
    } catch {
      // Fall back to empty store if corrupted
    }
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      records: {},
    };
  }

  save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    this.data.updatedAt = new Date().toISOString();
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  hasDuplicate(marketAddress: string, canonicalUrl: string, title: string): boolean {
    const market = marketAddress.toLowerCase();
    const key = makeDedupeKey(market, canonicalUrl);
    if (this.data.records[key]) return true;

    const headlineHash = hashString(`${market}::${normalizeHeadline(title)}`);
    for (const rec of Object.values(this.data.records)) {
      if (
        rec.marketAddress.toLowerCase() === market &&
        rec.headlineHash === headlineHash
      ) {
        return true;
      }
    }
    return false;
  }

  record(entry: Omit<DedupeRecord, "key" | "headlineHash" | "recordedAt">): DedupeRecord {
    const market = entry.marketAddress.toLowerCase();
    const key = makeDedupeKey(market, entry.canonicalUrl);
    const rec: DedupeRecord = {
      ...entry,
      marketAddress: market,
      key,
      headlineHash: hashString(`${market}::${normalizeHeadline(entry.title)}`),
      recordedAt: new Date().toISOString(),
    };
    this.data.records[key] = rec;
    this.save();
    return rec;
  }

  countForMarket(marketAddress: string): number {
    const market = marketAddress.toLowerCase();
    let count = 0;
    for (const rec of Object.values(this.data.records)) {
      if (rec.marketAddress.toLowerCase() === market) count += 1;
    }
    return count;
  }

  size(): number {
    return Object.keys(this.data.records).length;
  }
}
