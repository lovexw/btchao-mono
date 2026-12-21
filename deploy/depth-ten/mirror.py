#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""depth.btchao.com 数据镜像：把上游六所 10 分钟挂单均值增量拉回甲骨文，落成站点同源静态文件。

上游是原作者 @PhyrexNi 的云端（onrender），只对 GitHub Pages 源开放 CORS，页面不能直连，
且国内直连很慢；所以由甲骨文每 30 秒跑一次本脚本：

  上游 /public-ten/latest ──增量(?after=)──▶ 本脚本 ──▶ 发布目录 /ten/latest.json（同源，Cloudflare 后）
                                                   └──▶ 月度归档 archive-YYYY-MM.jsonl（保留超过 7 天的历史）

窗口与上游一致：最近 1008 段（7 天），每段 10 分钟，500 美元一档。缺段补 n=0 的空行，
保证行在时间上连续（前端 parseBatch 会校验 rows.length × 间隔 = end - start）。
上游返回的原始行结构： [t(ms), n(0-10), depth 或 null, entries 或 null]。
"""

import argparse
import json
import os
import sys
import tempfile
import time
import urllib.request

ENDPOINT = os.environ.get(
    "DEPTH_TEN_UPSTREAM",
    "https://btc-spot-minute-sg-0qlf.onrender.com/public-ten/latest",
)
STATE_DIR = os.environ.get("DEPTH_TEN_STATE", "/opt/btchao-state/depth-ten")
OUT_FILE = os.environ.get(
    "DEPTH_TEN_OUT",
    "/opt/1panel/apps/openresty/openresty/www/btchao/depth/ten/latest.json",
)
USER_AGENT = "btchao-depth-mirror/1.0 (+https://depth.btchao.com/)"

INTERVAL = 600_000          # 10 分钟（毫秒）
WINDOW = 1008               # 上游保留 7 天：1008 段
VENUES = ["binance", "coinbase", "okx", "bybit", "kraken", "upbit"]
PLACEHOLDER = (0, None, None)


def fetch_json(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise ValueError("upstream http %s" % resp.status)
        return json.loads(resp.read().decode("utf-8"))


def validate(batch):
    """只做结构校验，不改 upstream 的数值口径。"""
    if not isinstance(batch, dict):
        raise ValueError("upstream payload is not an object")
    if batch.get("version") != 1:
        raise ValueError("unexpected version %r" % batch.get("version"))
    if batch.get("interval") != INTERVAL or batch.get("step") != 500:
        raise ValueError("unexpected interval/step")
    if batch.get("venues") != VENUES:
        raise ValueError("unexpected venues %r" % (batch.get("venues"),))
    rows = batch.get("rows")
    if not isinstance(rows, list):
        raise ValueError("rows is not a list")
    prev = None
    for row in rows:
        if not isinstance(row, list) or len(row) != 4:
            raise ValueError("bad row shape")
        t = row[0]
        if not isinstance(t, int) or t % INTERVAL or t <= 0:
            raise ValueError("bad row time %r" % (t,))
        if prev is not None and t != prev + INTERVAL:
            raise ValueError("rows are not contiguous at %r" % (t,))
        prev = t
    return rows


def placeholder(t):
    return [t, PLACEHOLDER[0], PLACEHOLDER[1], PLACEHOLDER[2]]


def merge_rows(base, fresh):
    """把新段接到本地窗口尾部；中途缺的段补空行，保持时间连续。"""
    rows = list(base)
    last_t = rows[-1][0] if rows else None
    for row in fresh:
        if last_t is not None and row[0] <= last_t:
            continue
        if last_t is not None:
            t = last_t + INTERVAL
            while t < row[0]:
                rows.append(placeholder(t))
                t += INTERVAL
        rows.append(row)
        last_t = row[0]
    return rows


def trim(rows):
    return rows[-WINDOW:]


def build_payload(rows):
    return {
        "version": 1,
        "interval": INTERVAL,
        "start": rows[0][0],
        "end": rows[-1][0] + INTERVAL,
        "venues": VENUES,
        "step": 500,
        "rows": rows,
    }


def atomic_write(path, data_bytes):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=directory)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data_bytes)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def read_json(path):
    try:
        with open(path, "rb") as f:
            return json.loads(f.read().decode("utf-8"))
    except (OSError, ValueError):
        return None


def load_meta(state_dir):
    meta = read_json(os.path.join(state_dir, "meta.json"))
    if isinstance(meta, dict) and isinstance(meta.get("last_t"), int):
        return meta
    return None


def load_tail_rows(state_dir):
    tail = read_json(os.path.join(state_dir, "tail.json"))
    if isinstance(tail, dict) and isinstance(tail.get("rows"), list) and tail["rows"]:
        return tail["rows"]
    out = read_json(OUT_FILE)
    if isinstance(out, dict) and isinstance(out.get("rows"), list) and out["rows"]:
        return out["rows"]
    return []


def append_archive(state_dir, rows):
    """按月（GMT+8）追加新段到 jsonl 归档，给 7 天窗口以外的长期历史留底。"""
    if not rows:
        return
    archive_dir = os.path.join(state_dir, "archive")
    os.makedirs(archive_dir, exist_ok=True)
    by_month = {}
    for row in rows:
        month = time.strftime("%Y-%m", time.gmtime(row[0] / 1000 + 8 * 3600))
        by_month.setdefault(month, []).append(row)
    for month, items in sorted(by_month.items()):
        path = os.path.join(archive_dir, "rows-%s.jsonl" % month)
        last_t = -1
        if os.path.exists(path):
            try:
                with open(path, "rb") as f:
                    f.seek(0, os.SEEK_END)
                    size = f.tell()
                    f.seek(max(0, size - 4096))
                    tail = f.read().decode("utf-8", "ignore").strip().splitlines()
                if tail:
                    last_t = json.loads(tail[-1])[0]
            except (OSError, ValueError):
                last_t = -1
        lines = [json.dumps(r, separators=(",", ":")) for r in items if r[0] > last_t]
        if not lines:
            continue
        with open(path, "a", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")


def save(state_dir, rows, state_dir_fallback=True):
    payload = build_payload(rows)
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    atomic_write(OUT_FILE, data)
    if state_dir_fallback:
        atomic_write(os.path.join(state_dir, "tail.json"), data)
    meta = {"last_t": rows[-1][0], "end": payload["end"], "rows": len(rows), "updated": int(time.time())}
    atomic_write(os.path.join(state_dir, "meta.json"), (json.dumps(meta) + "\n").encode("utf-8"))
    return payload


def run(dry_run=False):
    os.makedirs(STATE_DIR, exist_ok=True)
    meta = load_meta(STATE_DIR)
    last_t = meta["last_t"] if meta else None

    # 上一次写盘后发布目录被清掉（例如手工清空）时，先用本地副本恢复
    if last_t is not None and not os.path.exists(OUT_FILE) and not dry_run:
        rows = load_tail_rows(STATE_DIR)
        if rows:
            save(STATE_DIR, trim(rows))
            print("[depth-ten] restored %s from local tail (%d rows)" % (OUT_FILE, len(trim(rows))), flush=True)

    url = ENDPOINT + ("?after=%d" % (last_t + INTERVAL) if last_t is not None else "")
    batch = fetch_json(url)
    fresh = validate(batch)
    if last_t is not None:
        fresh = [r for r in fresh if r[0] > last_t]
    if last_t is not None and not fresh:
        return 0, 0

    base = load_tail_rows(STATE_DIR) if last_t is not None else []
    if last_t is not None and base and base[-1][0] != last_t:
        # meta 与 tail 不一致（极少见）：以更晚的为准，避免倒回旧窗口
        last_t = base[-1][0]
        fresh = [r for r in fresh if r[0] > last_t]
        if not fresh:
            return 0, 0
    rows = trim(merge_rows(base, fresh))
    if dry_run:
        print("[depth-ten] dry-run: %d fresh rows, window %d rows, %s → %s" % (
            len(fresh), len(rows), time.strftime("%Y-%m-%d %H:%M", time.gmtime(rows[0][0] / 1000 + 8 * 3600)),
            time.strftime("%Y-%m-%d %H:%M", time.gmtime((rows[-1][0] + INTERVAL) / 1000 + 8 * 3600))), flush=True)
        return len(rows), len(fresh)
    payload = save(STATE_DIR, rows)
    append_archive(STATE_DIR, fresh)
    print("[depth-ten] +%d row(s), window %d rows, end %s GMT+8" % (
        len(fresh), len(rows),
        time.strftime("%Y-%m-%d %H:%M", time.gmtime(payload["end"] / 1000 + 8 * 3600))), flush=True)
    return len(rows), len(fresh)


def main():
    ap = argparse.ArgumentParser(description="mirror six-venue 10-minute BTC spot depth for depth.btchao.com")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    try:
        run(dry_run=args.dry_run)
    except Exception as exc:  # noqa: BLE001
        print("[depth-ten] mirror failed: %s: %s" % (type(exc).__name__, exc), file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
