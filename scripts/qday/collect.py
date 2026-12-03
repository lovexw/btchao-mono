#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""qday.btchao.com 数据采集器。

一次运行产出 sites/qday/data/snapshot.json：
  prices   —— CoinGecko 现货价（只用于把余额折成美元量级）
  canary   —— 早期 P2PK coinbase 输出的花费状态（mempool.space）
  papers   —— IACR ePrint 最新稿件的 ECDLP 关键词分级
  circuit  —— 公开文献的量子资源估计（人工维护基线，见 data/static.json）
  exposure —— ChainQuery 周报的公钥暴露数字（每周抓一次）
  curves   —— 各链椭圆曲线的暴露方式（人工维护）

只依赖 Python 标准库，Ubuntu 20.04 自带 3.8 可直接跑。
"""

import argparse
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

UA = "qday-btchao/1.0 (+https://qday.btchao.com; research dashboard)"
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = os.path.join(ROOT, "sites", "qday", "data")

COINGECKO = ("https://api.coingecko.com/api/v3/simple/price"
             "?ids=bitcoin,ethereum,solana,tezos,stellar,algorand&vs_currencies=usd")
MEMPOOL = "https://mempool.space/api"
EPRINT = "https://eprint.iacr.org/complete/"
CHAINQUERY = "https://chainquery.com/reports/quantum-exposure"


def log(msg):
    sys.stderr.write(msg + "\n")


def http(url, tries=4, timeout=25):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA,
                "Accept": "application/json, text/html;q=0.9, */*;q=0.8",
            })
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(1.5 * (i + 1))
    raise RuntimeError("GET %s 失败：%s" % (url, last))


def to_json(text):
    return json.loads(text)


# ---------------------------------------------------------------- 价格
def fetch_prices():
    ids = {"bitcoin": "BTC", "ethereum": "ETH", "solana": "SOL",
           "tezos": "XTZ", "stellar": "XLM", "algorand": "ALGO"}
    out = {}
    try:
        raw = to_json(http(COINGECKO))
        for k, sym in ids.items():
            v = (raw.get(k) or {}).get("usd")
            if v:
                out[sym] = round(float(v), 2)
    except Exception as exc:  # noqa: BLE001
        log("价格获取失败（沿用上次）：%s" % exc)
    return out


# ---------------------------------------------------------------- 金丝雀
def check_outspend(item):
    """查一个 P2PK 输出是否被花；被花则返回花费交易与时间。"""
    txid, vout = item["txid"], item.get("vout", 0)
    try:
        d = to_json(http("%s/tx/%s/outspend/%d" % (MEMPOOL, txid, vout), tries=3))
    except Exception as exc:  # noqa: BLE001
        return dict(item, err=str(exc)[:120], spent_at=None, spent_txid=None, recent=False)
    if not d.get("spent"):
        return dict(item, spent_at=None, spent_txid=None, recent=False)
    sp = (d.get("tx") or {}).get("txid")
    spent_at = None
    if sp:
        try:
            tx = to_json(http("%s/tx/%s" % (MEMPOOL, sp), tries=2))
            spent_at = (tx.get("status") or {}).get("block_time")
        except Exception:  # noqa: BLE001
            spent_at = None
    recent = bool(spent_at and (time.time() - spent_at) < 7 * 86400)
    return dict(item, spent_at=spent_at, spent_txid=sp, recent=recent, err=None)


def build_canary(catalog):
    items = catalog.get("items") or []
    log("金丝雀：检查 %d 个 P2PK 输出…" % len(items))
    results = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        for r in pool.map(check_outspend, items):
            results.append(r)

    prices = state.get("prices") or {}
    btc_usd = prices.get("BTC") or 0

    tiers = []
    for t in catalog.get("tiers") or []:
        lo, hi = (t.get("range") or [0, 0])
        sub = [r for r in results if lo <= r.get("height", 0) <= hi]
        for r in sub:
            r["btc"] = round(r.get("value", 0) / 1e8, 8)
        usd = sum(r["btc"] for r in sub) * btc_usd if btc_usd else None
        tiers.append({
            "key": t["key"], "zh": t["zh"], "en": t.get("en", ""), "desc": t["desc"],
            "n": len(sub),
            "err": sum(1 for r in sub if r.get("err")),
            "spent": sum(1 for r in sub if r.get("spent_at")),
            "recent": sum(1 for r in sub if r.get("recent")),
            "btc": round(sum(r["btc"] for r in sub), 4),
            "usd": round(usd, 2) if usd else None,
            "items": sorted(sub, key=lambda r: r["height"]),
        })

    total_recent = sum(t["recent"] for t in tiers)
    total_err = sum(t["err"] for t in tiers)
    status = "red" if total_recent >= 3 else ("yellow" if total_recent else "green")
    log("金丝雀：%d 个哨位，近 7 天异动 %d，历史已花 %d"
        % (len(results), total_recent, sum(t["spent"] for t in tiers)))

    return {
        "checked_at": int(time.time()),
        "n": len(results),
        "err": total_err,
        "triggered": total_recent,
        "status": status,
        "tiers": tiers,
        "btc_watched": round(sum(r.get("value", 0) for r in results) / 1e8, 4),
        "source": "mempool.space",
    }


# ---------------------------------------------------------------- 论文
DL_RX = re.compile(r"discrete\s*log(?:arithm)?|ECDLP|elliptic\s+curve\s+discrete", re.I)
EC_RX = re.compile(r"elliptic\s+curve|secp256k1|curve25519|P-256|prime\s+field", re.I)
Q_RX = re.compile(r"\bquantum\b|\bShor\b|\bqubit", re.I)
# 算法层面的加速声称（不是「实现变快」那种工程优化）
GAIN_RX = re.compile(
    r"sub-?exponential|polynomial[- ]time|better\s+than\s+(?:the\s+)?(?:generic\s+)?(?:√|sqrt)|"
    r"asymptotic\w*|complexity\s+(?:bound|improvement)|"
    r"break(?:s|ing)?\s+(?:the\s+)?(?:EC)?DL|solve[sd]?\s+(?:the\s+)?(?:EC)?DL|"
    r"(?:new|improved)\s+algorithm\s+for\s+(?:the\s+)?(?:EC)?DL", re.I)
# 协议 / 应用类论文：没有攻击声称时不算密码分析进展
APP_RX = re.compile(
    r"two-party|three-party|multi-party|threshold|MPC|protocol|signature\s+scheme|"
    r"key\s+generation|key\s+exchange|proof\s+system|smart\s+contract|wallet", re.I)
ATTACK_RX = re.compile(r"attack|cryptanalysis|break|solve[sd]?", re.I)
# 理论关系类论文（分离、归约、等价）不是算法突破
THEORY_RX = re.compile(r"separat(?:ing|ion)|reduction|equivalen|assumption|barrier", re.I)


def strip_tags(s):
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def parse_eprint(page):
    """把 ePrint 列表页切成 [{id,title,authors,date,url,abstract}]。"""
    entries = []
    anchors = list(re.finditer(r'<a href="/(\d{4})/(\d+)">\1/\2</a>', page))
    for i, m in enumerate(anchors):
        year, num = m.group(1), m.group(2)
        end = anchors[i + 1].start() if i + 1 < len(anchors) else len(page)
        block = page[m.start():end]
        tm = re.search(r'<div class="papertitle">(.*?)</div>', block, re.S)
        if not tm:
            continue
        authors = re.search(r'<div class="summaryauthors">(.*?)</div>', block, re.S)
        date = re.search(r"Last updated:&nbsp;\s*(\d{4}-\d{2}-\d{2})", block)
        abs_m = re.search(
            r'id="abstract-%s-%s"[^>]*>(.*?)</div>' % (year, num), block, re.S)
        entries.append({
            "id": "%s/%s" % (year, num),
            "title": strip_tags(tm.group(1)),
            "authors": strip_tags(authors.group(1)) if authors else "",
            "date": date.group(1) if date else "",
            "url": "https://eprint.iacr.org/%s/%s" % (year, num),
            "abstract": strip_tags(abs_m.group(1)) if abs_m else "",
        })
    return entries


def grade_paper(p):
    text = (p["title"] + " " + p["abstract"]).strip()
    dl = bool(DL_RX.search(text))
    ec = bool(EC_RX.search(text))
    q = bool(Q_RX.search(text))
    gain = bool(GAIN_RX.search(text))
    app = bool(APP_RX.search(text)) and not bool(ATTACK_RX.search(p["title"]))
    theory = bool(THEORY_RX.search(p["title"]))
    kws = []
    if dl:
        kws.append("离散对数")
    if ec:
        kws.append("椭圆曲线")
    if q:
        kws.append("量子")
    if gain:
        kws.append("算法加速声称")

    if dl and gain and not app and not theory:
        level = "RED"
        zh = ("标题或摘要声称在椭圆曲线离散对数上取得算法层面的进展（命中：%s）。"
              "这是摘要级的判断，结论与全文都未核对 —— 这类稿件多数会在几周内被同行拆掉，也可能真的成立。"
              % "、".join(kws))
    elif (dl and ec and not app) or (q and ec and dl):
        level = "YELLOW"
        zh = ("与椭圆曲线 / ECDLP 直接相关（%s），但摘要没有明确给出优于通用 √n 算法的复杂度声称。列为观察项。"
              % ("、".join(kws) or "主题相关"))
    else:
        level = "GREEN"
        zh = ""
    return level, zh, kws


def build_papers(limit=220):
    log("论文：抓 IACR ePrint 列表…")
    try:
        page = http(EPRINT)
    except Exception as exc:  # noqa: BLE001
        log("论文抓取失败：%s" % exc)
        return {"checked_at": int(time.time()), "total": 0, "red": 0, "yellow": 0,
                "green": 0, "items": [], "error": str(exc)[:200]}
    entries = parse_eprint(page)[:limit]
    items, green = [], 0
    for p in entries:
        level, zh, kws = grade_paper(p)
        if level == "GREEN":
            green += 1
            continue
        items.append({
            "id": p["id"], "src": "IACR ePrint", "title": p["title"],
            "url": p["url"], "level": level, "date": p["date"],
            "cred": "low", "fulltext": False, "zh": zh,
            "keywords": kws, "authors": p["authors"],
        })
    items.sort(key=lambda x: (x["level"] != "RED", x["date"]), reverse=False)
    log("论文：扫描 %d 篇，RED %d / YELLOW %d / GREEN %d"
        % (len(entries), sum(1 for i in items if i["level"] == "RED"),
           sum(1 for i in items if i["level"] == "YELLOW"), green))
    return {
        "checked_at": int(time.time()), "total": len(entries),
        "red": sum(1 for i in items if i["level"] == "RED"),
        "yellow": sum(1 for i in items if i["level"] == "YELLOW"),
        "green": green, "items": items,
        "source": "IACR ePrint",
    }


# ---------------------------------------------------------------- 公钥暴露
TYPE_MAP = {
    "pubkey": ("P2PK", "always"),
    "witness_v1_taproot": ("P2TR", "always"),
    "pubkeyhash": ("P2PKH", "reuse"),
    "witness_v0_keyhash": ("P2WPKH", "reuse"),
    "scripthash": ("P2SH", "reuse"),
    "witness_v0_scripthash": ("P2WSH", "reuse"),
}


def num(s):
    return float(re.sub(r"[,\s]", "", s))


def build_exposure(prev):
    log("暴露：抓 ChainQuery 周报…")
    try:
        page = http(CHAINQUERY, tries=3)
    except Exception as exc:  # noqa: BLE001
        log("暴露抓取失败（沿用上一期）：%s" % exc)
        if prev:
            prev = dict(prev)
            prev["stale"] = True
            return prev
        return {"error": str(exc)[:200]}

    text = strip_tags(page)
    m_total = re.search(r"BTC at risk\s+([\d,]+)\s+~?([\d.]+)% of ([\d,]+) BTC circulating", text)
    m_always = re.search(r"Always-exposed\s+([\d,]+)", text)
    m_reuse = re.search(r"Reuse-exposed\s+([\d,]+)", text)
    m_date = re.search(r"Snapshot date:\s*(\d{4}-\d{2}-\d{2})\s+at block\s+([\d,]+)", text)

    types, aged = [], []
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", page, re.S)
    age_map = {"5+ years": "5y_plus", "1–5 years": "1_5y",
               "1-5 years": "1_5y", "30 days – 1 year": "30d_1y",
               "30 days - 1 year": "30d_1y", "< 30 days": "lt_30d"}
    for row in rows:
        cells = [strip_tags(c) for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", row, re.S)]
        if len(cells) < 5:
            continue
        if cells[0] in TYPE_MAP and cells[1] in ("always", "reuse"):
            name, group = TYPE_MAP[cells[0]]
            try:
                types.append({
                    "key": name, "raw": cells[0], "group": group,
                    "addrs": int(num(cells[2])), "btc": round(num(cells[3]), 2),
                    "pct_supply": None,
                })
            except Exception:  # noqa: BLE001
                pass
        elif cells[0] in age_map:
            try:
                aged.append({
                    "bucket": age_map[cells[0]], "always": round(num(cells[1]), 2),
                    "reuse": round(num(cells[2]), 2), "total": round(num(cells[3]), 2),
                    "pct": round(num(cells[4].replace("%", "")), 2),
                })
            except Exception:  # noqa: BLE001
                pass

    if not (m_total and m_always and m_reuse):
        log("暴露：页面结构变了，沿用上一期")
        return dict(prev, stale=True) if prev else {"error": "页面结构解析失败"}

    total = int(num(m_total.group(1)))
    circ = int(num(m_total.group(3)))
    for t in types:
        t["pct_supply"] = round(t["btc"] / circ * 100, 3) if circ else None

    data = {
        "source": "ChainQuery",
        "source_url": CHAINQUERY,
        "snapshot_date": m_date.group(1) if m_date else "",
        "block": int(num(m_date.group(2))) if m_date else None,
        "circulating": circ,
        "total": total,
        "always": int(num(m_always.group(1))),
        "reuse": int(num(m_reuse.group(1))),
        "pct": float(m_total.group(2)),
        "types": types,
        "aged": aged,
        "fetched_at": int(time.time()),
    }
    log("暴露：%s BTC（%.1f%%），类型 %d 个，时长档 %d 个"
        % (format(total, ","), data["pct"], len(types), len(aged)))
    return data


# ---------------------------------------------------------------- 主流程
state = {}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="")
    ap.add_argument("--also", default="", help="额外写一份（发布目录）")
    ap.add_argument("--skip-papers", action="store_true")
    ap.add_argument("--skip-canary", action="store_true")
    ap.add_argument("--data-dir", default="", help="覆盖 data 目录（测试用）")
    args = ap.parse_args()
    if not args.out:
        args.out = os.path.join(args.data_dir or DATA, "snapshot.json")

    data_dir = args.data_dir or DATA
    catalog_path = os.path.join(data_dir, "catalog.json")
    static_path = os.path.join(data_dir, "static.json")
    with open(catalog_path, encoding="utf-8") as fh:
        catalog = json.load(fh)
    with open(static_path, encoding="utf-8") as fh:
        static = json.load(fh)

    prev = {}
    if os.path.exists(args.out):
        try:
            with open(args.out, encoding="utf-8") as fh:
                prev = json.load(fh)
        except Exception:  # noqa: BLE001
            prev = {}

    snap = {
        "schema": "qday-btchao/v1",
        "generated_at": int(time.time()),
    }

    snap["prices"] = fetch_prices() or (prev.get("prices") or {})
    state["prices"] = snap["prices"]

    snap["canary"] = (prev.get("canary") or build_canary(catalog)) if args.skip_canary else build_canary(catalog)
    snap["papers"] = ({"checked_at": int(time.time()), "total": 0, "items": [], "green": 0,
                       "skipped": True} if args.skip_papers else build_papers())
    if args.skip_papers and prev.get("papers"):
        snap["papers"] = prev["papers"]
    snap["exposure"] = build_exposure(prev.get("exposure") or {})

    snap["circuit"] = static.get("circuit") or {}
    snap["curves"] = static.get("curves") or {}
    if snap["circuit"]:
        snap["circuit"]["checked_at"] = int(time.time())

    # 派生 KPI 里的金丝雀总余额（美元）
    bt = snap.get("prices", {}).get("BTC") or 0
    if bt and snap["canary"].get("btc_watched"):
        snap["canary"]["usd_watched"] = round(snap["canary"]["btc_watched"] * bt, 2)

    body = json.dumps(snap, ensure_ascii=False, separators=(",", ":"))
    for path in [args.out] + ([args.also] if args.also else []):
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            fh.write(body)
            fh.write("\n")
        os.replace(tmp, path)
        log("写入 %s（%.1f KB）" % (path, len(body.encode()) / 1024.0))
    return 0


if __name__ == "__main__":
    sys.exit(main())
