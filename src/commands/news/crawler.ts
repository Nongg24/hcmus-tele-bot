import {
  decodeHtmlEntities,
  normalizeUrl,
  stripHtmlToText,
} from "../../core/html";
import type { NewsCategory, RawCrawledArticle } from "../../types";
import type { NewsSourceConfig } from "./sources";

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";
const MAX_RAW_CONTENT_CHARS = 6000;
const MAX_RSS_ITEMS = 10;
const MAX_FIT_ITEMS = 15;
const FIT_BASE_URL = "https://www.fit.hcmus.edu.vn";

interface WpPostItem {
  link?: string;
  title?: { rendered?: string };
  content?: { rendered?: string };
}

function unwrapCdata(raw: string): string {
  const match = raw.match(/<!\[CDATA\[([\s\S]*?)\]\]>/i);
  return match ? match[1] : raw;
}

function extractTagText(block: string, tagName: string): string {
  const match = block.match(new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i"));
  if (!match) return "";
  return decodeHtmlEntities(unwrapCdata(match[1])).replace(/\s+/g, " ").trim();
}

export function parseWpJsonPosts(
  jsonText: string,
  category: NewsCategory,
): RawCrawledArticle[] {
  const parsed: unknown = JSON.parse(jsonText);
  if (!Array.isArray(parsed)) {
    throw new Error(`Expected WP-JSON array for ${category}`);
  }

  const seen = new Set<string>();
  const items: RawCrawledArticle[] = [];

  for (const raw of parsed as WpPostItem[]) {
    const rawLink = raw.link?.trim() ?? "";
    const rawTitle = raw.title?.rendered?.trim() ?? "";
    if (!rawLink || !rawTitle) continue;

    const normalizedUrl = normalizeUrl(rawLink);
    if (seen.has(normalizedUrl)) continue;
    seen.add(normalizedUrl);

    const title = decodeHtmlEntities(rawTitle.replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    const rawContent = raw.content?.rendered
      ? stripHtmlToText(raw.content.rendered).slice(0, MAX_RAW_CONTENT_CHARS)
      : "";

    items.push({
      category,
      url: normalizedUrl,
      normalizedUrl,
      title,
      rawContent,
    });
  }

  return items;
}

export function parseRssFeed(
  xmlText: string,
  category: NewsCategory,
): RawCrawledArticle[] {
  const seen = new Set<string>();
  const items: RawCrawledArticle[] = [];

  for (const match of xmlText.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = match[1];
    const title = extractTagText(block, "title");
    const link = extractTagText(block, "link");
    if (!title || !link) continue;

    const normalizedUrl = normalizeUrl(link);
    if (seen.has(normalizedUrl)) continue;
    seen.add(normalizedUrl);

    items.push({
      category,
      url: normalizedUrl,
      normalizedUrl,
      title,
      rawContent: "",
    });

    if (items.length >= MAX_RSS_ITEMS) break;
  }

  return items;
}

export async function parseFitListResponse(
  response: Response,
  category: NewsCategory = "fit",
): Promise<RawCrawledArticle[]> {
  const seen = new Set<string>();
  const items: RawCrawledArticle[] = [];
  let activeLink: { href: string; chunks: string[] } | null = null;

  const flushLink = () => {
    if (!activeLink) return;
    const rawTitle = decodeHtmlEntities(activeLink.chunks.join(""))
      .replace(/\s+/g, " ")
      .trim();
    const href = activeLink.href;
    activeLink = null;

    if (!rawTitle || !href) return;
    const normalizedUrl = normalizeUrl(href, FIT_BASE_URL);
    if (seen.has(normalizedUrl) || items.length >= MAX_FIT_ITEMS) return;
    seen.add(normalizedUrl);

    items.push({
      category,
      url: normalizedUrl,
      normalizedUrl,
      title: rawTitle,
      rawContent: "",
    });
  };

  const rewriter = new HTMLRewriter().on('a[href^="/tin-tuc/d/"]', {
    element(el) {
      flushLink();
      const href = el.getAttribute("href") ?? "";
      activeLink = { href, chunks: [] };
      el.onEndTag(() => {
        flushLink();
      });
    },
    text(chunk) {
      if (activeLink) {
        activeLink.chunks.push(chunk.text);
      }
    },
  });

  await rewriter.transform(response).arrayBuffer();
  flushLink();

  return items;
}

export async function extractFitDetailText(response: Response): Promise<string> {
  const chunks: string[] = [];

  const rewriter = new HTMLRewriter()
    .on("article.post-content", {
      text(chunk) {
        chunks.push(chunk.text);
      },
    })
    .on("article.post-content p, article.post-content div, article.post-content li, article.post-content br", {
      element() {
        chunks.push("\n");
      },
    });

  await rewriter.transform(response).arrayBuffer();

  return decodeHtmlEntities(chunks.join(""))
    .split("\n")
    .map((line) => line.replace(/[ \t\r]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n")
    .slice(0, MAX_RAW_CONTENT_CHARS);
}

async function fetchWithTimeout(
  url: string,
  fetchFn: typeof fetch,
): Promise<Response> {
  const response = await fetchFn(url, {
    headers: { "User-Agent": BROWSER_USER_AGENT },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  return response;
}

export async function crawlSource(
  source: NewsSourceConfig,
  fetchFn: typeof fetch = fetch,
): Promise<RawCrawledArticle[]> {
  const response = await fetchWithTimeout(source.crawlUrl, fetchFn);
  let items: RawCrawledArticle[];

  if (source.format === "wp-json") {
    items = parseWpJsonPosts(await response.text(), source.category);
  } else if (source.format === "rss") {
    items = parseRssFeed(await response.text(), source.category);
  } else {
    items = await parseFitListResponse(response, source.category);
  }

  if (items.length === 0) {
    throw new Error(`No items parsed for ${source.category}`);
  }
  return items;
}

export async function fetchFitArticleContent(
  url: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const response = await fetchWithTimeout(url, fetchFn);
  return extractFitDetailText(response);
}
