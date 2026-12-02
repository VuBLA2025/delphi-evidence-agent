import { DEFAULT_USER_AGENT } from "./config.js";
import { canonicalizeUrl, hashString } from "./dedupe.js";
import type { CompetitionMarket, FeedItem, FeedSource } from "./types.js";

export const DEFAULT_FEED_SOURCES: FeedSource[] = [
  // International macro / world / business
  {
    id: "bbc-world",
    name: "BBC News World",
    url: "https://feeds.bbci.co.uk/news/world/rss.xml",
    region: "global",
    categories: ["votes_government", "local_language", "cities_local", "official_statistics"],
  },
  {
    id: "bbc-business",
    name: "BBC News Business",
    url: "https://feeds.bbci.co.uk/news/business/rss.xml",
    region: "global",
    categories: ["official_statistics", "controls", "weather_energy_crops"],
  },
  {
    id: "guardian-world",
    name: "The Guardian World",
    url: "https://www.theguardian.com/world/rss",
    region: "europe",
    categories: ["votes_government", "local_language", "cities_local"],
  },
  {
    id: "guardian-business",
    name: "The Guardian Business",
    url: "https://www.theguardian.com/business/rss",
    region: "europe",
    categories: ["official_statistics", "controls", "weather_energy_crops"],
  },
  {
    id: "dw-english",
    name: "Deutsche Welle English",
    url: "https://rss.dw.com/xml/rss-en-all",
    region: "europe",
    categories: ["votes_government", "local_language", "official_statistics", "weather_energy_crops"],
  },
  {
    id: "cnbc-world",
    name: "CNBC Economy & World",
    url: "https://www.cnbc.com/id/100003114/device/rss/rss.html",
    region: "global",
    categories: ["official_statistics", "controls", "weather_energy_crops"],
  },
  // Asian & regional macro / tech / crypto feeds
  {
    id: "nhk-world",
    name: "NHK News Japan",
    url: "https://www3.nhk.or.jp/rss/news/cat0.xml",
    region: "asia",
    categories: ["local_language", "votes_government", "official_statistics"],
  },
  {
    id: "yonhap-kr",
    name: "Yonhap News Korea",
    url: "https://www.yna.co.kr/RSS/news.xml",
    region: "asia",
    categories: ["local_language", "votes_government", "official_statistics"],
  },
  {
    id: "ndtv-india",
    name: "NDTV India News",
    url: "https://feeds.feedburner.com/ndtvnews-india-news",
    region: "asia",
    categories: ["cities_local", "votes_government", "weather_energy_crops"],
  },
  {
    id: "cna-asia",
    name: "Channel NewsAsia",
    url: "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml",
    region: "asia",
    categories: ["official_statistics", "local_language", "votes_government"],
  },
  {
    id: "coindesk",
    name: "CoinDesk",
    url: "https://www.coindesk.com/arc/outboundfeeds/rss/",
    region: "tech",
    categories: ["releases_standards", "official_statistics", "controls"],
  },
  // Direct technical release Atom feeds matching live Delphi releases_standards markets
  {
    id: "github-bun-releases",
    name: "GitHub oven-sh/bun Releases",
    url: "https://github.com/oven-sh/bun/releases.atom",
    region: "tech",
    categories: ["releases_standards"],
  },
  {
    id: "github-node-releases",
    name: "GitHub nodejs/node Releases",
    url: "https://github.com/nodejs/node/releases.atom",
    region: "tech",
    categories: ["releases_standards"],
  },
];

const QUERY_STOPWORDS = new Set([
  "will",
  "the",
  "for",
  "and",
  "with",
  "from",
  "that",
  "this",
  "above",
  "below",
  "higher",
  "lower",
  "more",
  "less",
  "least",
  "after",
  "before",
  "between",
  "report",
  "show",
  "pass",
  "vote",
  "release",
  "per",
  "its",
  "than",
  "over",
  "under",
  "into",
  "official",
  "results",
  "provisional",
  "dec",
  "nov",
  "2026",
  "2027",
  "utc",
]);

export function buildMarketQueryFeeds(
  markets: CompetitionMarket[],
  maxDynamicFeeds = 6,
): FeedSource[] {
  const sources: FeedSource[] = [];
  const seenQueries = new Set<string>();

  for (const market of markets) {
    if (sources.length >= maxDynamicFeeds) break;
    const rawTokens = market.question
      .replace(/[?(),:"'≥≤%°/]/g, " ")
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3 && !QUERY_STOPWORDS.has(t.toLowerCase()));

    // Prefer capitalized entities / acronyms / technical identifiers
    const prioritized = rawTokens.filter(
      (t) => /^[A-Z]/.test(t) || /[A-Z]{2,}/.test(t) || t.includes("-") || t.includes("."),
    );
    const picked = (prioritized.length >= 2 ? prioritized : rawTokens).slice(0, 4);
    if (picked.length < 2) continue;

    const query = picked.join(" ");
    const normQuery = query.toLowerCase();
    if (seenQueries.has(normQuery)) continue;
    seenQueries.add(normQuery);

    const encoded = encodeURIComponent(query);
    sources.push({
      id: `gnews-${market.address.slice(2, 10)}`,
      name: `Google News (${query})`,
      url: `https://news.google.com/rss/search?q=${encoded}&hl=en-US&gl=US&ceid=US:en`,
      region: "dynamic",
      categories: [market.category],
    });
  }

  return sources;
}

export function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10)),
    )
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

export function stripHtml(input: string): string {
  return decodeXmlEntities(input)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block: string, tagNames: string[]): string {
  for (const tag of tagNames) {
    const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
    const match = block.match(regex);
    if (match?.[1]) {
      const value = match[1].trim();
      if (value) return value;
    }
  }
  return "";
}

function extractAtomLink(block: string): string {
  // Prefer rel="alternate" or link without rel
  const linkTags = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)];
  for (const m of linkTags) {
    const attrs = m[1] ?? "";
    const hrefMatch = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!hrefMatch?.[1]) continue;
    const relMatch = attrs.match(/\brel\s*=\s*["']([^"']+)["']/i);
    if (!relMatch || relMatch[1]?.toLowerCase() === "alternate") {
      return decodeXmlEntities(hrefMatch[1].trim());
    }
  }
  // Fallback to <link>text</link>
  const textLink = extractTag(block, ["link"]);
  return decodeXmlEntities(textLink);
}

export function parseFeedXml(xml: string, source: FeedSource): FeedItem[] {
  const items: FeedItem[] = [];
  const rssBlocks = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  const atomBlocks =
    rssBlocks.length === 0
      ? [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)]
      : [];

  const blocks = rssBlocks.length > 0 ? rssBlocks : atomBlocks;
  const isAtom = rssBlocks.length === 0 && atomBlocks.length > 0;

  for (const match of blocks) {
    const block = match[1] ?? "";
    const rawTitle = extractTag(block, ["title"]);
    const title = stripHtml(rawTitle);
    const link = isAtom
      ? extractAtomLink(block)
      : decodeXmlEntities(extractTag(block, ["link", "guid"]));

    if (!title || !link || !/^https?:\/\//i.test(link)) {
      continue;
    }

    const rawSummary = extractTag(block, [
      "description",
      "summary",
      "content:encoded",
      "content",
    ]);
    const summary = stripHtml(rawSummary).slice(0, 600);

    const rawDate = extractTag(block, [
      "pubDate",
      "published",
      "updated",
      "dc:date",
    ]);
    const parsedMs = rawDate ? Date.parse(decodeXmlEntities(rawDate)) : NaN;
    const publishedMs = Number.isFinite(parsedMs) ? parsedMs : null;
    const publishedAt =
      publishedMs !== null ? new Date(publishedMs).toISOString() : null;

    const canonicalUrl = canonicalizeUrl(link);
    const id = hashString(`${source.id}::${canonicalUrl}`).slice(0, 16);

    items.push({
      id,
      feedId: source.id,
      feedName: source.name,
      region: source.region,
      title,
      summary,
      link,
      canonicalUrl,
      publishedAt,
      publishedMs,
    });
  }

  return items;
}

export interface FeedFetchSummary {
  items: FeedItem[];
  succeededFeeds: number;
  failedFeeds: { id: string; url: string; error: string }[];
}

export async function fetchAllFeeds(
  sources: FeedSource[],
  fetchFn: typeof fetch = fetch,
  timeoutMs = 6_000,
): Promise<FeedFetchSummary> {
  const failedFeeds: { id: string; url: string; error: string }[] = [];
  const allItems: FeedItem[] = [];
  const seenUrls = new Set<string>();
  let succeededFeeds = 0;

  const settled = await Promise.allSettled(
    sources.map(async (source) => {
      const res = await fetchFn(source.url, {
        headers: {
          Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
          "User-Agent": DEFAULT_USER_AGENT,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const xml = await res.text();
      return { source, items: parseFeedXml(xml, source) };
    }),
  );

  for (let i = 0; i < settled.length; i += 1) {
    const result = settled[i]!;
    const source = sources[i]!;
    if (result.status === "fulfilled") {
      succeededFeeds += 1;
      for (const item of result.value.items) {
        if (seenUrls.has(item.canonicalUrl)) continue;
        seenUrls.add(item.canonicalUrl);
        allItems.push(item);
      }
    } else {
      failedFeeds.push({
        id: source.id,
        url: source.url,
        error:
          result.reason instanceof Error
            ? result.reason.message
            : String(result.reason),
      });
    }
  }

  return {
    items: allItems,
    succeededFeeds,
    failedFeeds,
  };
}
