#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从链上数据生成 qday 的「金丝雀」地址目录。

金丝雀 = 公钥已经明文写在链上的早期 P2PK coinbase 输出。
这些输出一旦被花掉，只有两种可能：持有人自己动了钱，或者对应私钥被算了出来。
所以它们是离散对数假设最干净的一声哨。

只取真实链上数据，不硬编码任何地址：逐块读 coinbase 交易，解析 scriptPubKey，
认出 P2PK（<33/65 字节公钥> OP_CHECKSIG），记下 txid / vout / 金额 / 造币年月。

用法：
    python3 scripts/qday/build_catalog.py --from 1 --to 200 --out sites/qday/data/catalog.json
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = "https://mempool.space/api"
UA = "qday-btchao/1.0 (+https://qday.btchao.com)"


def get(path, tries=4, raw=False):
    url = API + path
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=20) as r:
                body = r.read().decode().strip()
                return body if raw else json.loads(body)
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(1.2 * (i + 1))
    raise RuntimeError("GET %s 失败：%s" % (path, last))


def parse_p2pk(hex_script):
    """识别 P2PK，返回公钥 hex；不是 P2PK 返回 None。

    压缩公钥：21 <33B> ac（共 35 字节，70 个 hex 字符）
    未压缩：  41 <65B> ac（共 67 字节，134 个 hex 字符）
    """
    if not hex_script or len(hex_script) % 2:
        return None
    if not hex_script.endswith("ac"):
        return None
    n = len(hex_script) // 2
    if n == 35 and hex_script[:2] == "21":
        pub = hex_script[2:-2]
        if pub[:2] in ("02", "03"):
            return pub
    if n == 67 and hex_script[:2] == "41":
        pub = hex_script[2:-2]
        if pub[:2] == "04":
            return pub
    return None


def build(start, end, out_path):
    from concurrent.futures import ThreadPoolExecutor

    items = []

    def one(height):
        try:
            block_hash = get("/block-height/%d" % height, raw=True)
            block = get("/block/%s" % block_hash)
            txids = get("/block/%s/txids" % block_hash)
            coinbase = get("/tx/%s" % txids[0])
        except Exception as exc:  # noqa: BLE001
            sys.stderr.write("跳过区块 %d：%s\n" % (height, exc))
            return None
        vout = (coinbase.get("vout") or [{}])[0]
        pub = parse_p2pk(vout.get("scriptpubkey"))
        if not pub:
            return None
        ts = block.get("timestamp") or coinbase.get("status", {}).get("block_time") or 0
        return {
            "id": "cb-%d" % height,
            "height": height,
            "txid": coinbase["txid"],
            "vout": 0,
            "value": int(vout.get("value") or 0),
            "pubkey": pub,
            "compressed": len(pub) == 66,
            "time": ts,
            "mint": time.strftime("%Y-%m", time.gmtime(ts)) if ts else "",
        }

    # mempool.space 对同一 IP 有速率限制，4 个并发足够快又不至于被 429
    with ThreadPoolExecutor(max_workers=4) as pool:
        for res in pool.map(one, range(start, end + 1)):
            if res:
                items.append(res)
                sys.stderr.write("区块 %d ✓ P2PK\n" % res["height"])
    items.sort(key=lambda x: x["height"])

    catalog = {
        "schema": "qday-canary/v1",
        "source": "mempool.space block coinbase / scriptPubKey P2PK",
        "built_at": int(time.time()),
        "blocks": [start, end],
        "count": len(items),
        "tiers": [
            {
                "key": "genesis",
                "zh": "创世期 coinbase（P2PK）",
                "en": "Genesis-era coinbase (P2PK)",
                "desc": "2009 年最初几十个区块的 coinbase 输出，公钥直接明文写在输出脚本里。"
                        "这批币从未以任何形式隐藏过公钥，是整个链条上量子威胁最直白的样本。",
                "range": [1, 50],
            },
            {
                "key": "early",
                "zh": "早期 coinbase（P2PK）",
                "en": "Early coinbase (P2PK)",
                "desc": "紧接着创世期的 2009 年 coinbase 输出，同样是 P2PK 明文公钥。"
                        "历史上有少量输出已经被花掉，其余仍在原地。",
                "range": [51, 200],
            },
        ],
        "items": items,
    }
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(catalog, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    sys.stderr.write("写入 %s：%d 条\n" % (out_path, len(items)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="start", type=int, default=1)
    ap.add_argument("--to", dest="end", type=int, default=200)
    ap.add_argument("--out", default="sites/qday/data/catalog.json")
    args = ap.parse_args()
    build(args.start, args.end, args.out)


if __name__ == "__main__":
    main()
