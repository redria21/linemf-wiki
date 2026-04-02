"""
scraper.py
GameWith LINEモンスターファーム 記事情報スクレイパー
実行: py tools/scraper.py
出力: data/articles.json

【重複排除を完全撤廃した版】
- 以前の重複排除ロジックの根拠:
    extract_articles() 内: 同一ページから同じURLが複数<a>タグで出現する場合に
      dict{url: article} を使ってURLキーで上書きし最初の1件だけ残していた。
    main() 内: 複数ページをクロールした結果をまとめた all_articles から
      同じURLのエントリをURLキーで1件に絞っていた。
  → 両方とも削除。見つけた順に全件 all_articles に追記する。
- 取得件数の上限: 元々明示的な上限はなかったが、
  discover_sub_pages() が set() を使って重複URLを除外していた。
  → list で順序を保持しつつ重複なく収集する方式に変更（クロール対象URLの重複は
    同じページを何度もフェッチしないためだけに維持）。
- サブページ・カテゴリページも網羅的に辿るため、
  クロール済みURLを visited セットで管理し、
  各ページから発見した新規URLをキューに追加するBFS方式に変更。
"""

import json
import time
import random
import sys
import os
from collections import deque
from datetime import datetime
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup

# ─── 設定 ──────────────────────────────────────────────────
BASE_URL    = "https://gamewith.jp/monsterfarm-line/"
OUTPUT_DIR  = os.path.join(os.path.dirname(__file__), "..", "data")
OUTPUT_FILE = os.path.join(OUTPUT_DIR, "articles.json")

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "ja,en-US;q=0.9,en;q=0.8",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
}

WAIT_MIN = 1.0
WAIT_MAX = 2.0
# ──────────────────────────────────────────────────────────


def wait():
    sec = random.uniform(WAIT_MIN, WAIT_MAX)
    print(f"  [wait] {sec:.1f}秒待機...")
    time.sleep(sec)


def fetch(url: str, session: requests.Session):
    try:
        resp = session.get(url, headers=HEADERS, timeout=15)
        resp.raise_for_status()
        resp.encoding = resp.apparent_encoding
        return BeautifulSoup(resp.text, "html.parser")
    except requests.exceptions.HTTPError as e:
        print(f"  [HTTP ERROR] {e}")
    except requests.exceptions.ConnectionError:
        print(f"  [CONNECTION ERROR] 接続失敗: {url}")
    except requests.exceptions.Timeout:
        print(f"  [TIMEOUT] タイムアウト: {url}")
    return None


def extract_articles(soup: BeautifulSoup, page_url: str) -> list:
    """
    ページ内から記事情報を抽出して全件返す。
    重複排除は一切行わない（見つけた順に全件追記）。
    """
    articles = []
    base_netloc = urlparse(page_url).netloc
    base_path   = urlparse(page_url).path.rstrip("/")

    patterns = [
        # パターン1: 汎用記事カード・リスト
        {
            "container": "article, [class*='article-card'], [class*='p-article'], [class*='wiki-list__item'], ul[class*='list'] li",
            "link":  "a",
            "cat":   "[class*='category'], [class*='label'], [class*='tag']",
            "date":  "time, [class*='date'], [class*='update']",
        },
        # パターン2: テーブル行
        {
            "container": "table tr",
            "link":  "a",
            "cat":   "td:nth-of-type(2)",
            "date":  "td:nth-of-type(3)",
        },
        # パターン3: 同一パス配下の全リンクを幅広く収集
        {
            "container": None,
            "link":  None,
            "cat":   None,
            "date":  None,
        },
    ]

    for pat in patterns:
        if pat["container"] is None:
            # パターン3: 全<a>から同一パス配下を収集
            items = []
            for a in soup.find_all("a", href=True):
                full = urljoin(page_url, a["href"]).split("#")[0]
                p = urlparse(full)
                if (p.netloc == base_netloc
                        and p.path.startswith(base_path)
                        and p.path != urlparse(page_url).path):
                    items.append(a)
        else:
            items = soup.select(pat["container"])

        if not items:
            continue

        print(f"  [extract] {len(items)} 件ヒット")

        for item in items:
            if pat["link"] is None:
                link_el = item
            else:
                link_el = item.select_one(pat["link"]) if hasattr(item, "select_one") else item
            if not link_el:
                continue

            href  = link_el.get("href", "")
            title = link_el.get_text(" ", strip=True)
            if not href or not title or len(title) < 2:
                continue

            full_url = urljoin(page_url, href).split("#")[0]
            if urlparse(full_url).netloc != base_netloc:
                continue

            category = ""
            date_str = ""
            if pat["cat"] and hasattr(item, "select_one"):
                cat_el = item.select_one(pat["cat"])
                if cat_el:
                    category = cat_el.get_text(strip=True)
            if pat["date"] and hasattr(item, "select_one"):
                date_el = item.select_one(pat["date"])
                if date_el:
                    date_str = date_el.get("datetime", "") or date_el.get_text(strip=True)

            # 重複排除なし：見つけた順に全件追加
            articles.append({"title": title, "url": full_url, "category": category, "date": date_str})

        if articles:
            break

    return articles  # 重複排除せずそのまま返す


def collect_links(soup: BeautifulSoup, base_url: str) -> list:
    """
    ページ内の同一ドメイン・同一パス配下リンクを順序付きで収集する。
    クロール対象URLの管理用（重複フェッチ防止のみ）。
    除外パス: /comments（接続エラーが多く記事情報を含まないため）
    """
    base = urlparse(base_url)
    base_path = base.path.rstrip("/")

    # クロール対象から除外するパスのサフィックス
    EXCLUDE_SUFFIXES = ("/comments",)

    seen_links = set()
    links = []
    for a in soup.find_all("a", href=True):
        full = urljoin(base_url, a["href"]).split("#")[0]
        p = urlparse(full)
        if (p.netloc == base.netloc
                and p.path.startswith(base_path)
                and p.path != base.path
                and full not in seen_links
                and not any(p.path.endswith(s) for s in EXCLUDE_SUFFIXES)):
            seen_links.add(full)
            links.append(full)
    return links


def main():
    print("=" * 55)
    print(" LINEモンスターファーム GameWith スクレイパー")
    print(" ※重複排除なし・全件取得モード")
    print("=" * 55)

    session      = requests.Session()
    all_articles = []  # 重複排除なし・全件格納
    visited      = set()  # フェッチ済みURL（同じページを2回フェッチしない）
    queue        = deque([BASE_URL])  # BFSキュー
    visited.add(BASE_URL)
    fetch_count  = 0

    while queue:
        url = queue.popleft()
        fetch_count += 1

        if fetch_count > 1:
            wait()

        print(f"[fetch #{fetch_count}] {url}")
        soup = fetch(url, session)
        if soup is None:
            continue

        # 記事情報を全件抽出（重複排除なし）
        articles = extract_articles(soup, url)
        print(f"  → {len(articles)} 件取得（累計: {len(all_articles) + len(articles)} 件）")
        all_articles.extend(articles)

        # このページから新規リンクを発見してキューに追加（BFS）
        new_links = collect_links(soup, BASE_URL)
        added = 0
        for link in new_links:
            if link not in visited:
                visited.add(link)
                queue.append(link)
                added += 1
        if added:
            print(f"  [discover] 新規 {added} URL をキューに追加（キュー残: {len(queue)}）")

    print(f"\n[完了] フェッチページ数: {fetch_count}")
    print(f"[合計] 全件（重複含む）: {len(all_articles)} 件")

    # 保存
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    output = {
        "scraped_at": datetime.now().isoformat(timespec="seconds"),
        "source":     BASE_URL,
        "count":      len(all_articles),
        "note":       "重複排除なし。URLを発見した順に全件記録。",
        "articles":   all_articles,
    }
    with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)

    size_kb = os.path.getsize(OUTPUT_FILE) / 1024
    print(f"[保存完了] {OUTPUT_FILE}")
    print(f"  件数:         {len(all_articles)} 件")
    print(f"  ファイルサイズ: {size_kb:.1f} KB")


if __name__ == "__main__":
    main()
