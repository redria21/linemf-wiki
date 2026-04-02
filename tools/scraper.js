/**
 * scraper.js
 * GameWith LINEモンスターファーム 記事情報スクレイパー
 * 使用: node tools/scraper.js
 * 出力: data/articles.json
 */

import * as cheerio from "cheerio";
import { writeFileSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── 設定 ────────────────────────────────────────────────
const BASE_URL   = "https://gamewith.jp/monsterfarm-line/";
const OUTPUT_DIR = join(__dirname, "..", "data");
const OUTPUT_FILE = join(OUTPUT_DIR, "articles.json");

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
    "AppleWebKit/537.36 (KHTML, like Gecko) " +
    "Chrome/124.0.0.0 Safari/537.36",
  "Accept-Language": "ja,en-US;q=0.9,en;q=0.8",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

const WAIT_MIN = 1000; // ms
const WAIT_MAX = 2000; // ms
// ─────────────────────────────────────────────────────────

/** ランダムウェイト */
const wait = (ms = null) => {
  const t = ms ?? Math.floor(Math.random() * (WAIT_MAX - WAIT_MIN) + WAIT_MIN);
  console.log(`  [wait] ${(t / 1000).toFixed(1)}秒待機...`);
  return new Promise((r) => setTimeout(r, t));
};

/** URL フェッチ → cheerio オブジェクト */
async function fetchPage(url) {
  try {
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) {
      console.error(`  [HTTP ${res.status}] ${url}`);
      return null;
    }
    const html = await res.text();
    return cheerio.load(html);
  } catch (e) {
    console.error(`  [ERROR] ${url}: ${e.message}`);
    return null;
  }
}

/** robots.txt を確認する */
async function checkRobots(targetUrl) {
  const robotsUrl = new URL("/robots.txt", targetUrl).href;
  console.log(`[robots.txt] 確認中: ${robotsUrl}`);
  try {
    const res = await fetch(robotsUrl, { headers: HEADERS });
    const text = await res.text();
    const base = new URL(targetUrl).pathname;

    // 簡易パース: User-agent: * の Disallow を確認
    const lines = text.split("\n").map((l) => l.trim());
    let inBlock = false;
    const disallowed = [];

    for (const line of lines) {
      if (/^user-agent:\s*\*/i.test(line)) { inBlock = true; continue; }
      if (/^user-agent:/i.test(line))       { inBlock = false; continue; }
      if (inBlock && /^disallow:/i.test(line)) {
        const path = line.replace(/^disallow:\s*/i, "").trim();
        if (path) disallowed.push(path);
      }
    }

    const blocked = disallowed.some((d) => base.startsWith(d));
    console.log(
      `[robots.txt] ${targetUrl} へのアクセス: ${blocked ? "⚠️ 禁止" : "✅ 許可"}`
    );
    return !blocked;
  } catch (e) {
    console.log(`[robots.txt] 取得失敗（許可として扱います）: ${e.message}`);
    return true;
  }
}

/** 記事情報を抽出する（複数セレクタを順に試みる） */
function extractArticles($, pageUrl) {
  const articles = [];
  const base = new URL(pageUrl);

  // ─ 試みるセレクタのパターン ─
  const patterns = [
    // パターン1: 記事カードリスト
    {
      container: "ul[class*='article'] li, ul[class*='list'] li",
      link:     "a",
      cat:      "[class*='category'], [class*='label'], [class*='tag']",
      date:     "time, [class*='date'], [class*='update']",
    },
    // パターン2: テーブル行
    {
      container: "table[class*='article'] tr, table[class*='list'] tr",
      link:     "a",
      cat:      "td:nth-of-type(2)",
      date:     "td:nth-of-type(3)",
    },
    // パターン3: articleタグ / 汎用カード
    {
      container: "article, [class*='article-card'], [class*='p-article'], [class*='wiki-list__item']",
      link:     "a",
      cat:      "[class*='category'], [class*='tag']",
      date:     "time, [class*='date'], [class*='update']",
    },
    // パターン4: 同一パス配下のリンクを幅広く収集
    {
      container: `a[href*="${base.pathname}"]`,
      link:     null, // containerがaタグ自体
      cat:      null,
      date:     null,
    },
  ];

  for (const pat of patterns) {
    const items = $(pat.container);
    if (!items.length) continue;

    console.log(`  [extract] セレクタ '${pat.container}' で ${items.length} 件ヒット`);

    items.each((_, el) => {
      const $el   = $(el);
      const $link = pat.link ? $el.find(pat.link).first() : $el;
      if (!$link.length) return;

      const href  = $link.attr("href") || "";
      const title = $link.text().trim().replace(/\s+/g, " ");
      if (!href || !title || title.length < 2) return;

      let fullUrl;
      try {
        fullUrl = new URL(href, pageUrl).href.split("#")[0];
      } catch {
        return;
      }

      // 同一ドメインのみ
      if (new URL(fullUrl).hostname !== base.hostname) return;

      const category = pat.cat  ? $el.find(pat.cat).first().text().trim()  : "";
      const date     = pat.date ? (() => {
        const $d = $el.find(pat.date).first();
        return $d.attr("datetime") || $d.text().trim();
      })() : "";

      articles.push({ title, url: fullUrl, category, date });
    });

    if (articles.length) break;
  }

  // URL重複排除
  const seen = new Map();
  for (const a of articles) {
    if (!seen.has(a.url)) seen.set(a.url, a);
  }
  return [...seen.values()];
}

/** TOPページからサブページURLを収集 */
function discoverSubPages($, baseUrl) {
  const base    = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/$/, "");
  const links   = new Set();

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    try {
      const u = new URL(href, baseUrl);
      if (
        u.hostname === base.hostname &&
        u.pathname.startsWith(basePath) &&
        u.pathname !== base.pathname
      ) {
        links.add(u.href.split("#")[0]);
      }
    } catch { /* ignore */ }
  });

  return [...links].sort();
}

// ─── メイン ──────────────────────────────────────────────
async function main() {
  console.log("=".repeat(55));
  console.log(" LINEモンスターファーム GameWith スクレイパー");
  console.log("=".repeat(55));

  // Step 1: robots.txt
  const allowed = await checkRobots(BASE_URL);
  if (!allowed) {
    console.log("[中断] robots.txt によりアクセスが禁止されています。");
    process.exit(0);
  }

  const allArticles = [];

  // Step 2: TOPページ
  console.log(`\n[fetch] TOPページ: ${BASE_URL}`);
  const $top = await fetchPage(BASE_URL);
  if (!$top) { console.log("[中断] TOPページ取得失敗"); process.exit(1); }

  const topArticles = extractArticles($top, BASE_URL);
  console.log(`  → ${topArticles.length} 件取得`);
  allArticles.push(...topArticles);

  // Step 3: サブページ
  const subUrls = discoverSubPages($top, BASE_URL);
  console.log(`\n[発見] サブページ ${subUrls.length} 件`);

  for (let i = 0; i < subUrls.length; i++) {
    await wait();
    const url = subUrls[i];
    console.log(`[fetch ${i + 1}/${subUrls.length}] ${url}`);
    const $sub = await fetchPage(url);
    if (!$sub) continue;
    const sub = extractArticles($sub, url);
    console.log(`  → ${sub.length} 件取得`);
    allArticles.push(...sub);
  }

  // Step 4: 全体重複排除
  const seen = new Map();
  for (const a of allArticles) {
    if (!seen.has(a.url)) seen.set(a.url, a);
  }
  const unique = [...seen.values()];
  console.log(`\n[合計] 重複排除後: ${unique.length} 件`);

  // Step 5: 保存
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const output = {
    scraped_at: new Date().toISOString(),
    source:     BASE_URL,
    count:      unique.length,
    articles:   unique,
  };
  writeFileSync(OUTPUT_FILE, JSON.stringify(output, null, 2), "utf-8");
  console.log(`\n[保存完了] ${OUTPUT_FILE}  (${unique.length} 件)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
