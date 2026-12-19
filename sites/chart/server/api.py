# /api/* routes (plan section 4.2, item 8): strict parameter validation, the upstream URL each
# route asks for, its cache TTL, and the reductions (/api/summary flattens Yahoo's {raw, fmt}
# values, /api/insights keeps only the fields in plan 3.1, /api/fred turns CSV or API data into
# [{date, value}]). Everything else is passed through as Yahoo sent it, after checking it is JSON.
#
# Every routed answer carries X-CD-Cache (hit | miss | stale) and X-CD-Age (seconds), and
# X-CD-Clock (item 38 fix round 1): the seconds to add to this PC's clock to have Yahoo's (0.00 when
# it is right; absent until an answer told).
# Validation errors are 400 JSON {"error": "bad_request", "detail": ...}; an unknown route is
# 404 JSON {"error": "unknown_route"}; a crumb route without a crumb is 503
# {"error": "crumb_unavailable"} (unless a cached copy can be served stale).
import datetime
import json
import math
import os
import re
import threading
import time
import urllib.parse

from . import VERSION, access
from .cache import TTLCache, Served, error_body, is_failure
from .upstream import TOOL_UA, ClockOffset, CrumbManager, CrumbUnavailable, UpstreamError

YAHOO_BASE = "https://query1.finance.yahoo.com/"
COOKIE_URL = "https://fc.yahoo.com"
FRED_BASE = "https://fred.stlouisfed.org/"
EDITION_FILE = "edition.txt"        # item 52's guest build writes "guest" here; absent = owner

# ---- TTLs (seconds, plan 4.2) ----
TTL_CHART_LIVE = 4          # window touches "now"
TTL_CHART_PAST = 600        # window ended in the past: those bars no longer change
TTL_QUOTE = 4
TTL_SPARK = 60              # plan: 60 s. See SPARK note below.
TTL_SUMMARY = 6 * 3600
TTL_SUMMARY_CALENDAR = 3600
TTL_TIMESERIES = 12 * 3600
TTL_SEARCH = 60
TTL_SEARCH_EMPTY = 5         # item 32 fix round 1: an answer with no quotes (see reduce_search)
TTL_NEWS = 300
TTL_NEWS_EMPTY = 30         # item 21 fix round 2: an answer with no headlines (see reduce_news)
TTL_INSIGHTS = 6 * 3600
TTL_OPTIONS = 60
TTL_SCREENER = 60
TTL_TRENDING = 300
TTL_SIMILAR = 24 * 3600
TTL_FRED = 6 * 3600
FRED_CSV_TIMEOUT = 16.0   # a full public daily series can take longer than Yahoo's 8 s
# SPARK: item 8 kept 15 s while the spark close was the watchlist price (polled every 30 s). Since
# item 13 the prices come from /api/quote and spark draws the sparklines only (every 5 min), so
# the plan's 60 s. Without a crumb the watchlist falls back to spark prices, which are then up to
# 60 s + one poll old.

# ---- fixed parameter sets ----
SYMBOL_RE = re.compile(r"^[A-Za-z0-9^.=&\-]{1,20}$")     # & for M&M.NS, - for BRK-B
INTERVALS = frozenset("1m 2m 5m 15m 30m 60m 90m 1h 1d 5d 1wk 1mo 3mo".split())
RANGES = frozenset("1d 5d 1mo 3mo 6mo 1y 2y 5y 10y ytd max".split())
# item 18: a chart may also ask for the session counts of the chart's spans (js/history-model.js SPANS: "Nd" is
# N sessions, e.g. range=10d&interval=5m = the last ten sessions; checked 2026-11-26)
CHART_RANGES = RANGES | frozenset("2d 7d 10d 20d 30d 60d".split())
IV_SECONDS = {"1m": 60, "2m": 120, "5m": 300, "15m": 900, "30m": 1800, "60m": 3600,
              "90m": 5400, "1h": 3600, "1d": 86400, "5d": 432000, "1wk": 604800,
              "1mo": 2678400, "3mo": 7948800}
SUMMARY_MODULES = frozenset("""
    assetProfile summaryProfile summaryDetail defaultKeyStatistics financialData calendarEvents
    earnings earningsHistory earningsTrend recommendationTrend upgradeDowngradeHistory price
    quoteType fundProfile topHoldings fundPerformance majorHoldersBreakdown
    institutionOwnership fundOwnership insiderHolders insiderTransactions
    netSharePurchaseActivity incomeStatementHistory incomeStatementHistoryQuarterly
    balanceSheetHistory balanceSheetHistoryQuarterly cashflowStatementHistory
    cashflowStatementHistoryQuarterly secFilings indexTrend industryTrend sectorTrend esgScores
""".split())
TIMESERIES_TYPE_RE = re.compile(r"^[A-Za-z][A-Za-z0-9]{0,63}$")
SCREENER_IDS = frozenset({"day_gainers", "day_losers", "most_actives"})
TRENDING_REGIONS = frozenset({"US", "GB", "CA", "AU", "IN", "DE", "FR", "HK", "SG", "ES", "IT"})
FRED_ID_RE = re.compile(r"^[A-Za-z0-9_]{1,40}$")
MAX_EPOCH = 9999999999
# item 18 fix round 1: a chart window may start before 1970 (Yahoo serves those bars with a negative period1: ^GSPC
# from 1927-12-30); 1900-01-01, js/history-model.js EARLIEST_TS
MIN_CHART_EPOCH = -2208988800
QUOTE_MAX = 50
SPARK_MAX = 100
SPARK_CHUNK = 20            # Yahoo: "Number of symbols needs to be less than or equal to 20"


class BadRequest(Exception):
    pass


def qsym(sym):
    """A symbol as one URL path segment or query value: ^GSPC -> %5EGSPC, M&M.NS -> M%26M.NS."""
    return urllib.parse.quote(sym, safe="")


class Query:
    """A query string where every name may appear once and unknown names are refused."""

    def __init__(self, qs, allowed):
        try:
            pairs = urllib.parse.parse_qsl(qs or "", keep_blank_values=True, max_num_fields=32)
        except ValueError:
            raise BadRequest("malformed query string") from None
        self.v = {}
        for k, val in pairs:
            if k not in allowed:
                raise BadRequest(f"unknown parameter: {k[:40]}")
            if k in self.v:
                raise BadRequest(f"repeated parameter: {k}")
            self.v[k] = val

    def has(self, name):
        return name in self.v

    def symbol(self, name="symbol"):
        s = self.v.get(name, "").strip()
        if not SYMBOL_RE.match(s):
            raise BadRequest(f"{name}: 1-20 characters from A-Z a-z 0-9 ^ . = & -")
        return s

    def symbols(self, name, max_n):
        raw = self.v.get(name, "")
        out = []
        for part in raw.split(","):
            s = part.strip()
            if not s:
                continue
            if not SYMBOL_RE.match(s):
                raise BadRequest(f"{name}: bad symbol {s[:24]!r} (1-20 characters from A-Z a-z 0-9 ^ . = & -)")
            if s not in out:
                out.append(s)
        if not out:
            raise BadRequest(f"{name}: at least one symbol is required")
        if len(out) > max_n:
            raise BadRequest(f"{name}: at most {max_n} symbols")
        return out

    def choice(self, name, options, default=None):
        if name not in self.v:
            if default is None:
                raise BadRequest(f"{name} is required")
            return default
        val = self.v[name]
        if val not in options:
            raise BadRequest(f"{name}: one of {', '.join(sorted(options))}")
        return val

    def integer(self, name, lo, hi, default=None):
        if name not in self.v:
            return default
        val = self.v[name]
        if not re.fullmatch(r"-?\d{1,10}", val) or not lo <= int(val) <= hi:
            raise BadRequest(f"{name}: a whole number from {lo} to {hi}")
        return int(val)

    def flag(self, name):
        val = self.v.get(name, "0").lower()
        if val not in ("0", "1", "true", "false", ""):
            raise BadRequest(f"{name}: 1 or 0")
        return val in ("1", "true")

    def names(self, name, check, max_n, what):
        out = []
        for part in self.v.get(name, "").split(","):
            s = part.strip()
            if not s:
                continue
            if not check(s):
                raise BadRequest(f"{name}: unknown {what} {s[:40]!r}")
            if s not in out:
                out.append(s)
        if not out:
            raise BadRequest(f"{name}: at least one {what} is required")
        if len(out) > max_n:
            raise BadRequest(f"{name}: at most {max_n}")
        return sorted(out)      # one cache key whatever order the client used

    def text(self, name, max_len):
        val = self.v.get(name, "").strip()
        if not val:
            raise BadRequest(f"{name} is required")
        if len(val) > max_len or any(ord(c) < 32 or ord(c) == 127 for c in val):
            raise BadRequest(f"{name}: at most {max_len} printable characters")
        return val


class Plan:
    """One upstream call: where (base 'yahoo' | 'fred' + path), how long to keep the answer,
    whether it needs the crumb, the Accept header, how to turn a 2xx body into ours, and the
    User-Agent to send (None: the client's browser UA, which Yahoo expects)."""
    __slots__ = ("route", "base", "path", "ttl", "crumb", "accept", "reduce", "ua", "fallback")

    def __init__(self, route, base, path, ttl, crumb=False, accept="application/json", reduce=None,
                 ua=None, fallback=None):
        self.route, self.base, self.path, self.ttl = route, base, path, ttl
        self.crumb, self.accept, self.reduce, self.ua = crumb, accept, reduce, ua
        # final audit NEWS: a smaller ask (a Plan without a fallback of its own) tried ONCE when this
        # plan's answer ran out of time (NewsTimedOut); its answer is served for this request
        self.fallback = fallback


class Keep:
    """What a reduction returns for a body to be kept `ttl` seconds instead of the plan's TTL (the
    shorter of the two; item 21 fix round 2: an empty news answer)."""
    __slots__ = ("body", "ttl")

    def __init__(self, body, ttl):
        self.body, self.ttl = body, ttl


class Multi:
    """Several plans answered as one response (spark beyond Yahoo's 20-symbol limit; item 15
    fix round 1: timeseries with an older window)."""
    __slots__ = ("plans", "combine")

    def __init__(self, plans, combine):
        self.plans, self.combine = plans, combine


# ---- reductions ----

def flatten_values(v):
    """Yahoo quoteSummary values: {raw, fmt[, longFmt]} -> raw, {} (Yahoo's 'no value') -> None."""
    if isinstance(v, dict):
        if "raw" in v and set(v) <= {"raw", "fmt", "longFmt"}:
            return v["raw"]
        if not v:
            return None
        return {k: flatten_values(x) for k, x in v.items()}
    if isinstance(v, list):
        return [flatten_values(x) for x in v]
    return v


# Item 15: Yahoo's upgradeDowngradeHistory is every rating change since 2012 (AAPL: 971 entries,
# 199 KB of the answer, checked 2026-11-21); the Financials tab shows the last five. Keep only the
# newest UPGRADES_KEEP (by epochGradeDate), so every symbol's one summary request stays small.
UPGRADES_KEEP = 20


def trim_upgrades(mods):
    udh = mods.get("upgradeDowngradeHistory") if isinstance(mods, dict) else None
    hist = udh.get("history") if isinstance(udh, dict) else None
    if not isinstance(hist, list):
        return mods
    def when(x):
        t = x.get("epochGradeDate") if isinstance(x, dict) else None
        return t if isinstance(t, (int, float)) and not isinstance(t, bool) else -1
    udh["history"] = sorted((x for x in hist if isinstance(x, dict)), key=when, reverse=True)[:UPGRADES_KEEP]
    return mods


def reduce_summary(symbol):
    def run(body):
        d = json.loads(body)
        qs = d.get("quoteSummary") or {}
        res = qs.get("result") or []
        if not isinstance(res, list) or (res and not isinstance(res[0], dict)):
            raise ValueError("unexpected quoteSummary shape")
        out = {"symbol": symbol, "modules": trim_upgrades(flatten_values(res[0])) if res else {}}
        if qs.get("error"):
            out["error"] = qs["error"]
        return json.dumps(out).encode("utf-8")
    return run


INSIGHT_FIELDS = {
    "technicalEvents": ("provider", "shortTerm", "midTerm", "longTerm"),
    "keyTechnicals": ("provider", "support", "resistance", "stopLoss"),
    "valuation": ("provider", "description", "discount", "relativeValue"),
    "recommendation": ("provider", "targetPrice", "rating"),
}


def reduce_insights(symbol):
    """Keep instrumentInfo's outlook / levels / valuation / target fields and companySnapshot;
    drop the ~140 KB of research reports."""
    def run(body):
        d = json.loads(body)
        r = (d.get("finance") or {}).get("result") or {}
        if not isinstance(r, dict):
            raise ValueError("unexpected insights shape")
        ii = r.get("instrumentInfo") if isinstance(r.get("instrumentInfo"), dict) else {}
        info = {}
        for part, keys in INSIGHT_FIELDS.items():
            src = ii.get(part)
            info[part] = {k: src.get(k) for k in keys} if isinstance(src, dict) else None
        out = {"symbol": r.get("symbol") or symbol, "instrumentInfo": info,
               "companySnapshot": r.get("companySnapshot") if isinstance(r.get("companySnapshot"), dict) else None}
        return json.dumps(out).encode("utf-8")
    return run


def fred_row(day, raw):
    """One observation. A missing value is distinct from zero and from a broken response."""
    if not isinstance(day, str) or len(day) != 10 or datetime.date.fromisoformat(day).isoformat() != day:
        raise ValueError("bad FRED date")
    if raw is None or raw in ("", "."):
        value = None
    else:
        if isinstance(raw, bool):
            raise ValueError("bad FRED value")
        value = float(raw)
        if not math.isfinite(value):
            raise ValueError("bad FRED value")
    return {"date": day, "value": value}


def fred_body(rows):
    # A header-only response, or a truncated series with no usable values,
    # must never replace six hours of valid cached observations.
    if not any(r["value"] is not None for r in rows):
        raise ValueError("no observations")
    if any(r["date"] <= rows[i - 1]["date"] for i, r in enumerate(rows) if i):
        raise ValueError("unordered observations")
    return json.dumps(rows, separators=(",", ":")).encode("utf-8")


def parse_fred_csv(body, series=None):
    """FRED fredgraph.csv (header `observation_date,<ID>` or `DATE,<ID>`) -> [{date, value}];
    a missing value ('.' or empty) is null."""
    text = body.decode("utf-8-sig", "replace") if isinstance(body, bytes) else body
    lines = text.splitlines()
    head = [h.strip().lower() for h in (lines[0].split(",") if lines else [])]
    if len(head) != 2 or head[0] not in ("date", "observation_date") or (series and head[1] != series.lower()):
        raise ValueError("not a FRED CSV")
    out = []
    for line in lines[1:]:
        if not line.strip():
            continue
        day, value = line.split(",")
        out.append(fred_row(day.strip(), value.strip()))
    return out


def fred_api_body(body):
    data = json.loads(body)
    rows = data["observations"]
    if not isinstance(rows, list) or data.get("count", len(rows)) != len(rows):
        raise ValueError("incomplete observations")
    return fred_body([fred_row(r["date"], r["value"]) for r in rows])


def json_checked(body, route):
    """Reject unusable market data before it can replace a valid cached answer."""
    def invalid(value):
        raise ValueError("non-finite JSON number")

    data = json.loads(body, parse_constant=invalid)
    if not isinstance(data, dict):
        raise ValueError("expected a market data object")
    if route in ("quote", "chart"):
        container = data.get("chart" if route == "chart" else "quoteResponse")
        if not isinstance(container, dict) or not isinstance(container.get("result"), list):
            raise ValueError("missing market data result")
        rows = container["result"]
        if not all(isinstance(r, dict) for r in rows) or (route == "chart" and not rows):
            raise ValueError("bad market data result")
    if route == "spark":
        if isinstance(data.get("spark"), dict):
            rows = data["spark"].get("result")
            if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
                raise ValueError("bad spark result")
        elif not any(isinstance(r, dict) and isinstance(r.get("close"), list) for r in data.values()):
            raise ValueError("missing spark series")
    return body


def combine_spark(parts):
    """One answer for the 20-symbol chunks of a /api/spark request.

    Yahoo answers a chunk 4xx (404 "Not Found") only when NONE of its symbols has data (a
    delisted or unknown ticker alone in the last chunk; a chunk mixing good and bad symbols is a
    200 that leaves the bad ones out). So a 4xx chunk is skipped, exactly like Yahoo itself
    leaves a bad symbol out, and the other chunks still answer. A chunk Yahoo FAILED on (5xx,
    408, 429, no answer) with no cached copy to serve stale still decides the answer, so the
    client's feed health sees the outage (a chunk served stale is a 200 and merges, labelled
    stale). Only when every chunk was a 4xx is the first of them the answer."""
    if len(parts) == 1:
        return parts[0]
    for p in parts:
        if is_failure(p.status):
            return p        # Yahoo is not answering: the first failed chunk decides the answer
    ok = [p for p in parts if 200 <= p.status < 300]
    if not ok:
        return parts[0]     # no symbol in any chunk has data: Yahoo's own answer for that
    merged = {}
    for p in ok:
        d = json.loads(p.body)
        if isinstance(d, dict) and isinstance(d.get("spark"), dict):     # v7-style chunk
            res = merged.setdefault("spark", {"result": [], "error": None})["result"]
            res.extend(d["spark"].get("result") or [])
        elif isinstance(d, dict):
            merged.update(d)
    caches = {p.cache for p in parts}
    cache = "stale" if "stale" in caches else "miss" if "miss" in caches else "hit"
    return Served(200, json.dumps(merged).encode("utf-8"), cache, max(p.age for p in ok))


# ---- routes: (query string, now) -> Plan | Multi ----

def r_chart(qs, now):
    q = Query(qs, {"symbol", "interval", "range", "period1", "period2", "prepost"})
    sym = q.symbol()
    iv = q.choice("interval", INTERVALS)
    prepost = q.flag("prepost")
    if q.has("range"):
        if q.has("period1") or q.has("period2"):
            raise BadRequest("use range, or period1 and period2, not both")
        window = [("range", q.choice("range", CHART_RANGES))]
        ttl = TTL_CHART_LIVE
    else:
        p1, p2 = q.integer("period1", MIN_CHART_EPOCH, MAX_EPOCH), q.integer("period2", MIN_CHART_EPOCH, MAX_EPOCH)
        if p1 is None or p2 is None:
            raise BadRequest("range, or period1 and period2, is required")
        if p1 >= p2:
            raise BadRequest("period1 must be before period2")
        window = [("period1", p1), ("period2", p2)]
        # the window still holds the bar that is forming now (plus 10 min of clock slack)
        ttl = TTL_CHART_LIVE if p2 + IV_SECONDS[iv] + 600 >= now else TTL_CHART_PAST
    params = window + [("interval", iv), ("includePrePost", "true" if prepost else "false"),
                       ("events", "div,split")]
    return Plan("chart", "yahoo", f"v8/finance/chart/{qsym(sym)}?" + urllib.parse.urlencode(params), ttl)


def r_quote(qs, now):
    q = Query(qs, {"symbols"})
    syms = q.symbols("symbols", QUOTE_MAX)
    return Plan("quote", "yahoo", "v7/finance/quote?symbols=" + ",".join(map(qsym, syms)),
                TTL_QUOTE, crumb=True)


def r_spark(qs, now):
    q = Query(qs, {"symbols", "range", "interval"})
    syms = q.symbols("symbols", SPARK_MAX)
    rng = q.choice("range", RANGES, "1d")
    iv = q.choice("interval", INTERVALS, "5m")
    plans = [Plan("spark", "yahoo", "v8/finance/spark?symbols=" + ",".join(map(qsym, syms[i:i + SPARK_CHUNK]))
                  + f"&range={rng}&interval={iv}", TTL_SPARK)
             for i in range(0, len(syms), SPARK_CHUNK)]
    return plans[0] if len(plans) == 1 else Multi(plans, combine_spark)


def r_summary(qs, now):
    q = Query(qs, {"symbol", "modules"})
    sym = q.symbol()
    mods = q.names("modules", SUMMARY_MODULES.__contains__, 20, "module")
    ttl = TTL_SUMMARY_CALENDAR if "calendarEvents" in mods else TTL_SUMMARY
    return Plan("summary", "yahoo", f"v10/finance/quoteSummary/{qsym(sym)}?modules={','.join(mods)}",
                ttl, crumb=True, reduce=reduce_summary(sym))


def combine_timeseries(parts):
    """One answer for /api/timeseries's two windows (item 15 fix round 1): the current window and
    the older one (TIMESERIES_BACK). The current window decides any answer that is not a 2xx (a
    failure, a 4xx: the client sees what it saw before the older window existed), and (final audit
    A3) a 2xx without a single point (the client then keeps the statements it shows); an older window
    that is not a 2xx, or a body that is not Yahoo's shape, is left out (the oldest bars then lack
    their growth, nothing else). Otherwise each type's points from both, the older first (the
    client keeps one point per date, js/financials-model.js parseTimeseries), and a type only the
    older window has is added. The cache label is the weakest of the parts used, the age the
    oldest."""
    cur = parts[0]
    if len(parts) == 1 or not 200 <= cur.status < 300:
        return cur
    used = [cur] + [p for p in parts[1:] if 200 <= p.status < 300]
    if len(used) == 1:
        return cur
    try:
        doc = json.loads(cur.body)
        result = doc["timeseries"]["result"]
        if not isinstance(result, list):
            return cur

        def type_of(r):
            t = r.get("meta", {}).get("type") if isinstance(r, dict) else None
            return t[0] if isinstance(t, list) and t and isinstance(t[0], str) else None

        # final audit A3: a current window without a single point (an empty 200: the older window lies inside it,
        # so Yahoo had a bad moment) decides too. The client keeps the statements it shows on an empty answer
        # (js/financials.js); the older window's points alone would replace them with the older quarters only.
        if not any(isinstance(r.get(type_of(r)), list) and r.get(type_of(r)) for r in result if type_of(r)):
            return cur
        by_type = {type_of(r): r for r in result if type_of(r)}
        for p in used[1:]:
            older = json.loads(p.body)["timeseries"]["result"]
            for r in older if isinstance(older, list) else []:
                t = type_of(r)
                if not t or not isinstance(r.get(t), list):
                    continue
                mine = by_type.get(t)
                if mine is None:
                    result.append(r)
                    by_type[t] = r
                    continue
                mine[t] = r[t] + (mine.get(t) if isinstance(mine.get(t), list) else [])
                ts_old, ts_new = r.get("timestamp"), mine.get("timestamp")
                if isinstance(ts_old, list) and isinstance(ts_new, list):
                    mine["timestamp"] = list(dict.fromkeys(ts_old + ts_new))
        body = json.dumps(doc).encode("utf-8")
    except (ValueError, TypeError, KeyError, AttributeError, IndexError):
        return cur
    caches = {p.cache for p in used}
    cache = "stale" if "stale" in caches else "miss" if "miss" in caches else "hit"
    return Served(200, body, cache, max(p.age for p in used))


# Item 15 fix round 1: Yahoo's fundamentals-timeseries answers only the newest few points of each
# type in a window (AAPL, 2026-11-21: five quarters and four years, while it holds seven and five),
# so the oldest bars had no point a year earlier to grow from. Without a window of its own, the
# route also asks the same types for a window ending TIMESERIES_BACK earlier and answers both as
# one (combine_timeseries). 440 days: the older window then starts at the quarter a year before
# the oldest of the five shown and the year before the oldest of the four (the newest quarter
# being up to 5 months old, the newest year up to 14). Both are cached TTL_TIMESERIES: one more
# upstream call per symbol per 12 h, and still one request from the client.
TIMESERIES_BACK = 440 * 86400


def r_timeseries(qs, now):
    q = Query(qs, {"symbol", "types", "period1", "period2"})
    sym = q.symbol()
    types = q.names("types", TIMESERIES_TYPE_RE.match, 40, "type")
    own_window = q.has("period1") or q.has("period2")
    p1 = q.integer("period1", 0, MAX_EPOCH, 0)
    p2 = q.integer("period2", 0, MAX_EPOCH, (int(now) // 86400 + 1) * 86400)   # end of today: one key a day
    if p1 >= p2:
        raise BadRequest("period1 must be before period2")
    s = qsym(sym)

    def plan(end):
        return Plan("timeseries", "yahoo",
                    f"ws/fundamentals-timeseries/v1/finance/timeseries/{s}?symbol={s}&type={','.join(types)}"
                    f"&period1={p1}&period2={end}", TTL_TIMESERIES)
    if own_window or p2 - TIMESERIES_BACK <= p1:
        return plan(p2)
    return Multi([plan(p2), plan(p2 - TIMESERIES_BACK)], combine_timeseries)


def reduce_search(body):
    """Item 32 fix round 1: Yahoo's search sometimes answers a real ticker with no quotes at all
    (seen live 2026-11-22 while a pasted list was checked: q=MSFT answered {"count": 0, "quotes": []},
    and MSFT first a minute later). Such an answer passes unchanged but is kept TTL_SEARCH_EMPTY
    seconds only (Keep), so typing the symbol again, or adding it again, reaches Yahoo instead of
    the cached nothing for a minute. An answer with quotes is kept TTL_SEARCH, byte for byte."""
    d = json.loads(body)
    if not isinstance(d, dict):
        raise ValueError("unexpected search shape")
    if not d.get("quotes"):
        return Keep(body, TTL_SEARCH_EMPTY)
    return body


def r_search(qs, now):
    q = Query(qs, {"q", "count"})
    text = q.text("q", 64)
    n = q.integer("count", 1, 25, 10)
    params = [("q", text), ("quotesCount", n), ("newsCount", 0), ("listsCount", 0)]
    return Plan("search", "yahoo", "v1/finance/search?" + urllib.parse.urlencode(params), TTL_SEARCH, reduce=reduce_search)


class NewsTimedOut(UpstreamError):
    """Item 21: Yahoo's search answered 200 with no headlines because its news lookup ran out of
    time (a failure, not "no news")."""
    status = 504
    code = "upstream_timeout"


def reduce_news(body):
    """Item 21: Yahoo's search answers an EMPTY `news` list when its news lookup runs out of time.
    Seen live 2026-11-22: q=Ethereum answered `"news": []` with totalTime 613 against
    timeTakenForNews 600 (the lookup's budget), while q=Bitcoin answered 20 headlines in 50 ms and
    q=BTC-USD none in 50 ms (really none). Such an answer is raised as NewsTimedOut (504), so the
    cache keeps it ERROR_TTL seconds only (not TTL_NEWS) and serves an earlier good answer stale
    instead; the client retries a failure after a minute. Anything else passes through unchanged.
    Fix round 2: a FAST empty answer is not always "no news" either. Seen by a checker 2026-11-22
    in one watchlist fill: SPY and AMZN answered `"news": []` in 41 / 48 ms (budget 600), and a
    minute later 19 headlines each. Its body cannot be told from a real none (q=BTC-USD, 0 in
    58 ms), so it passes unchanged but is kept TTL_NEWS_EMPTY seconds only (Keep): the client asks
    once more after its RETRY_MS (60 s) before it says "No news" (news-model.js takeNews)."""
    d = json.loads(body)
    if not isinstance(d, dict):
        raise ValueError("unexpected search shape")
    total, budget = d.get("totalTime"), d.get("timeTakenForNews")
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
    if not d.get("news"):
        if num(total) and num(budget) and budget > 0 and total >= budget:
            raise NewsTimedOut("Yahoo's news search ran out of time")
        return Keep(body, TTL_NEWS_EMPTY)
    return body


# Final audit NEWS: the app asks 50 headlines (js/news-model.js NEWS_COUNT). A larger count brings
# Yahoo's answer nearer its news budget (AAPL 2026-12-01: count 20 answered in 39 ms, count 50 in
# 436 ms against timeTakenForNews 600), and an answer that runs out of time has NO headlines
# (reduce_news: NewsTimedOut). So a request for more than NEWS_FALLBACK_COUNT that runs out of time
# asks Yahoo once more with NEWS_FALLBACK_COUNT (the count the app used before) and serves that
# answer for the same request: cached under the request's own key like any answer (TTL_NEWS with
# headlines, TTL_NEWS_EMPTY for a fast empty one), so the next refresh asks the full count again.
# When the smaller ask runs out of time too, or fails, item 21's rules apply unchanged (the last good
# copy served stale, else the 504; kept ERROR_TTL). Never more than that one extra request.
NEWS_FALLBACK_COUNT = 20


def news_plan(sym, n):
    params = [("q", sym), ("quotesCount", 0), ("newsCount", n), ("listsCount", 0)]
    return Plan("news", "yahoo", "v1/finance/search?" + urllib.parse.urlencode(params), TTL_NEWS, reduce=reduce_news,
                fallback=news_plan(sym, NEWS_FALLBACK_COUNT) if n > NEWS_FALLBACK_COUNT else None)


def r_news(qs, now):
    q = Query(qs, {"symbol", "count"})
    sym = q.symbol()
    n = q.integer("count", 1, 50, 10)
    return news_plan(sym, n)


def r_insights(qs, now):
    q = Query(qs, {"symbol"})
    sym = q.symbol()
    return Plan("insights", "yahoo", f"ws/insights/v1/finance/insights?symbol={qsym(sym)}",
                TTL_INSIGHTS, reduce=reduce_insights(sym))


def r_options(qs, now):
    q = Query(qs, {"symbol", "date"})
    sym = q.symbol()
    date = q.integer("date", 0, MAX_EPOCH)
    path = f"v7/finance/options/{qsym(sym)}" + (f"?date={date}" if date is not None else "")
    return Plan("options", "yahoo", path, TTL_OPTIONS, crumb=True)


def r_screener(qs, now):
    q = Query(qs, {"id", "count"})
    sid = q.choice("id", SCREENER_IDS)
    n = q.integer("count", 1, 100, 25)
    return Plan("screener", "yahoo", f"v1/finance/screener/predefined/saved?scrIds={sid}&count={n}",
                TTL_SCREENER)


def r_trending(qs, now):
    q = Query(qs, {"region", "count"})
    region = q.choice("region", TRENDING_REGIONS, "US")
    n = q.integer("count", 1, 50, 20)
    return Plan("trending", "yahoo", f"v1/finance/trending/{region}?count={n}", TTL_TRENDING)


def r_similar(qs, now):
    q = Query(qs, {"symbol"})
    sym = q.symbol()
    return Plan("similar", "yahoo", f"v6/finance/recommendationsbysymbol/{qsym(sym)}", TTL_SIMILAR)


def r_fred(qs, now):
    q = Query(qs, {"id"})
    sid = q.v.get("id", "").strip()
    if not FRED_ID_RE.match(sid):
        raise BadRequest("id: a FRED series id such as DGS10")
    # FRED stalls a browser User-Agent until the read times out (upstream.TOOL_UA): send a plain one
    return Plan("fred", "fred", f"graph/fredgraph.csv?id={sid}", TTL_FRED,
                accept="text/csv,*/*", reduce=lambda b: fred_body(parse_fred_csv(b, sid)), ua=TOOL_UA)


ROUTES = {"chart": r_chart, "quote": r_quote, "spark": r_spark, "summary": r_summary,
          "timeseries": r_timeseries, "search": r_search, "news": r_news,
          "insights": r_insights, "options": r_options, "screener": r_screener,
          "trending": r_trending, "similar": r_similar, "fred": r_fred}
# GET /api/health is answered by App.health(). /api/userdata* and /api/keys* (item 10, the key
# store from item 52) are App.handle_store() -> server/store_routes.py, behind state_change_allowed.
# /api/desktop-shortcut (item 53) is App.handle_desktop() -> server/desktop.py, behind the same rule.
# POST /api/shutdown (final audit STOP) is server/handler.py's, behind the same rule; App.stop_info()
# is its answer.


def read_edition(root):
    """'guest' when <root>/edition.txt says guest (written by item 52's build), else 'owner'."""
    if not root:
        return "owner"
    try:
        with open(os.path.join(root, EDITION_FILE), encoding="utf-8") as f:
            value = f.read(64).strip().lower()
    except OSError:
        return "owner"
    return "guest" if value == "guest" else "owner"


class App:
    """Everything behind /api/* and /yahoo/: one shared upstream client, the crumb manager, the
    cache and the counters /api/health reports. The HTTP handler only parses and replies."""

    def __init__(self, client, root=None, yahoo_base=YAHOO_BASE, cookie_url=COOKIE_URL,
                 fred_base=FRED_BASE, test_crumb=None, verbose=False, log=None, cache=None,
                 clock=time.time, warm_crumb=True, userdata_dir=None, allow_test_dirs=False,
                 **key_bases):
        """userdata_dir: the data folder (userdata.json, backups/, keys.json); None = no storage
        routes (they answer 503). key_bases: telegram_base / fred_api_base for the key tests.
        allow_test_dirs: item 53's test switch (--allow-test-dirs): the desktop-shortcut routes
        then take a target_dir and insist on one; otherwise they refuse any client path."""
        self.client = client
        self.store = None
        # security pass: the data folder's access token (server/access.py); None without a folder
        self.token = None
        self.tickets = access.Tickets()
        if userdata_dir:
            self.token = access.load_or_create(userdata_dir)
            from .store_routes import StoreRoutes      # here: store_routes imports this module
            self.store = StoreRoutes(userdata_dir, client, clock, **key_bases)
        from .desktop import Shortcuts                 # item 53 (desktop imports this module too)
        app_root = os.path.abspath(root or os.getcwd())
        self.desktop = Shortcuts(app_root, userdata_dir=userdata_dir,
                                 default_userdata=os.path.join(app_root, "userdata"),
                                 test_dirs=allow_test_dirs)
        self.bases = {"yahoo": yahoo_base, "fred": fred_base}
        self.cache = cache if cache is not None else TTLCache()
        self.verbose = verbose
        self._print = log or (lambda line: print(line, flush=True))
        self.crumbs = CrumbManager(client, cookie_url, yahoo_base + "v1/test/getcrumb",
                                   test_mode=test_crumb, log=self.vlog)
        self.edition = read_edition(root)
        self.version = VERSION
        self.clock = clock
        self.warm_crumb = warm_crumb
        self.offset = ClockOffset()     # item 38 fix round 1
        self.last_upstream_ms = None
        self.upstream_calls = 0
        self._count_lock = threading.Lock()
        # Across all local tabs, at most one extra worker for batched sparklines.
        self._spark_worker = threading.BoundedSemaphore(1)

    def vlog(self, line):
        if self.verbose:
            self._print(line)

    # -- upstream --
    def _get(self, url, accept, note=None, ua=None, timeout=None):
        t0, sent = time.perf_counter(), self.offset.now()
        try:
            r = self.client.get(url, accept=accept, ua=ua, timeout=timeout)
            if url.startswith(self.bases["yahoo"]):
                self.offset.note(r.headers, sent)
            return r
        finally:
            ms = round((time.perf_counter() - t0) * 1000)
            with self._count_lock:
                self.upstream_calls += 1
                self.last_upstream_ms = ms
            if note is not None:
                note["calls"] = note.get("calls", 0) + 1

    def _get_with_crumb(self, url, accept, note=None):
        sep = "&" if "?" in url else "?"
        crumb = self.crumbs.get()
        if crumb is None:
            raise CrumbUnavailable("no crumb (crumbless mode)")
        r = self._get(url + sep + "crumb=" + urllib.parse.quote(crumb, safe=""), accept, note)
        if r.status != 401:
            return r
        fresh = self.crumbs.refresh(crumb)            # refresh once ...
        if fresh is None:
            raise CrumbUnavailable("no crumb after a 401 (crumbless mode)")
        r = self._get(url + sep + "crumb=" + urllib.parse.quote(fresh, safe=""), accept, note)
        if r.status == 401:                           # ... and retry once
            self.crumbs.rejected(fresh)
            raise CrumbUnavailable("Yahoo refused a fresh crumb")
        return r

    def _load(self, plan, url, note):
        t0 = time.perf_counter()
        try:
            r = (self._get_with_crumb(url, plan.accept, note) if plan.crumb
                 else self._get(url, plan.accept, note, plan.ua,
                                timeout=FRED_CSV_TIMEOUT if plan.base == "fred" else None))
        except UpstreamError as e:
            note.update(status=e.status, ms=round((time.perf_counter() - t0) * 1000))
            raise
        note.update(status=r.status, ms=round((time.perf_counter() - t0) * 1000))
        if 200 <= r.status < 300:
            try:
                body = plan.reduce(r.body) if plan.reduce else json_checked(r.body, plan.route)
            except NewsTimedOut:
                if plan.fallback is None:
                    raise
                # final audit NEWS: the full count ran out of Yahoo's time: ask the smaller count
                # once (its plan has no fallback: no loop) and answer this request with it.
                # Fix round 1: the inner call times only its own request; the log line shows the
                # whole request's time and the first ask's in its note (`fallback`: that ask's ms)
                note["fallback"] = note["ms"]
                try:
                    return self._load(plan.fallback, self.bases[plan.fallback.base] + plan.fallback.path, note)
                finally:
                    note["ms"] = round((time.perf_counter() - t0) * 1000)
            except (ValueError, TypeError, AttributeError, KeyError, IndexError):
                raise UpstreamError(("FRED" if plan.base == "fred" else "Yahoo")
                                    + " sent a body ChartDesk cannot read") from None
            if isinstance(body, Keep):          # kept the shorter of its own TTL and the plan's
                return r.status, body.body, body.ttl
            return r.status, body
        try:
            json.loads(r.body)
            body = r.body
        except ValueError:
            # the client already prefixes "HTTP <status>": the detail names the source instead
            source = "FRED" if plan.base == "fred" else "Yahoo"
            body = error_body("upstream_error", f"{source} answered with an error")
        return r.status, body

    def _spark_parts(self, plans):
        """Overlap independent requests without changing chunk keys or result order.

        The handler works too. Contending tabs use their own handler, so no pool
        can queue up behind a blocked request or delay desktop shutdown.
        """
        jobs = iter(enumerate(plans))
        parts = [None] * len(plans)
        errors = []
        lock = threading.Lock()
        stop = threading.Event()

        def work():
            while not stop.is_set():
                with lock:
                    job = next(jobs, None)
                if job is None:
                    return
                i, plan = job
                try:
                    result = parts[i] = self.serve(plan)
                except Exception as exc:
                    # A worker error must not look like a successful partial list.
                    with lock:
                        errors.append(exc)
                    stop.set()
                    return
                if is_failure(result.status):
                    stop.set()   # combine_spark will report the failure

        if not self._spark_worker.acquire(blocking=False):
            work()
        else:
            try:
                worker = threading.Thread(target=work, name="spark-batch", daemon=True)
                worker.start()
                try:
                    work()
                finally:
                    worker.join()
            finally:
                self._spark_worker.release()
        if errors:
            raise errors[0]
        return [part for part in parts if part is not None]

    def serve(self, plan):
        if isinstance(plan, Multi):
            if plan.combine is combine_spark:
                return combine_spark(self._spark_parts(plan.plans))
            return plan.combine([self.serve(p) for p in plan.plans])
        url = self.bases[plan.base] + plan.path
        note = {}
        served = self.cache.fetch(url, plan.ttl, lambda: self._load(plan, url, note))
        if note.get("calls"):
            self.vlog(f"[upstream] {plan.route:<10} {note.get('status')} {note.get('ms', 0):>5} ms "
                      f"{served.cache:<5} {plan.path}"
                      + (f" (out of time after {note['fallback']} ms: asked again with {plan.fallback.path})"
                         if note.get("fallback") is not None else ""))
        elif note:      # the loader ran but sent nothing (crumbless mode)
            self.vlog(f"[no call]  {plan.route:<10} {note.get('status')}          {served.cache:<5} {plan.path}")
        return served

    def serve_fred(self, plan, authorized):
        """Only unlocked app requests can use the stored key. Keep credentials out of
        Plans, logs, cache keys, exceptions and response bodies, including provider errors."""
        keys = self.store.keys if authorized and self.store else None
        try:
            key = (keys.secrets("fred") or {}).get("apiKey") if keys else None
        except (OSError, ValueError, TypeError, AttributeError):
            key = None
        if not key:
            return self.serve(plan), "csv"
        sid = urllib.parse.parse_qs(urllib.parse.urlsplit(plan.path).query)["id"][0]

        def load():
            query = urllib.parse.urlencode({"series_id": sid, "file_type": "json", "sort_order": "asc",
                                           "limit": 100000, "api_key": key})
            try:
                r = self._get(keys.bases["fred"] + "fred/series/observations?" + query,
                              "application/json", ua=TOOL_UA, timeout=7)
                if r.status == 200:
                    return 200, fred_api_body(r.body)
            except (UpstreamError, ValueError, TypeError, AttributeError, KeyError, OverflowError):
                pass
            raise UpstreamError("FRED API unavailable")

        api = self.cache.fetch(("fred-api", sid), plan.ttl, load)
        if api.status == 200 and api.cache != "stale":
            return api, "api"
        public = self.serve(plan)
        if api.status == 200 and (public.status != 200 or (public.cache == "stale" and api.age < public.age)):
            return api, "api"
        return public, "csv-fallback"

    # -- HTTP entry points --
    def handle(self, route, qs, *, allow_fred_key=False):
        """GET /api/<route>?<qs> -> (status, body bytes, extra headers)."""
        if route == "health":
            return 200, json.dumps(self.health(qs)).encode("utf-8"), {}
        fn = ROUTES.get(route)
        if fn is None:
            return 404, error_body("unknown_route", f"/api/{route[:40]}"), {}
        try:
            plan = fn(qs, self.clock())
        except BadRequest as e:
            return 400, error_body("bad_request", str(e)), {}
        if route == "fred":
            s, source = self.serve_fred(plan, allow_fred_key)
        else:
            s = self.serve(plan)
        headers = {"X-CD-Cache": s.cache, "X-CD-Age": str(int(s.age))}
        if route == "fred":
            headers["X-CD-FRED"] = source
        off = self.offset.seconds()
        if off is not None:
            headers["X-CD-Clock"] = f"{off:.2f}"
        return s.status, s.body, headers

    def handle_store(self, method, path, query, headers, body):
        """/api/userdata* and /api/keys* -> (status, body bytes, headers). The handler has already
        applied state_change_allowed()."""
        if self.store is None:
            return 503, error_body("no_userdata", "this server was started without a data folder"), {}
        return self.store.handle(method, path, query, headers, body)

    def handle_desktop(self, method, path, query, body, port):
        """/api/desktop-shortcut (item 53) -> (status, body bytes, headers). The handler has
        already applied state_change_allowed(); `port` is the port this server is bound to."""
        return self.desktop.handle(method, path, query, body, port)

    def stop_info(self):
        """The answer to POST /api/shutdown (final audit STOP; the handler stops the server after
        sending it): what the page needs to say how to start ChartDesk again on this computer."""
        return {"ok": True, "stopping": True, "app": "ChartDesk", "platform": self.desktop.kind,
                "edition": self.edition}

    def passthrough(self, rest):
        """/yahoo/<rest> (kept for compatibility, item 6's allowlist already applied): one
        uncached upstream call through the shared client."""
        t0 = time.perf_counter()
        try:
            r = self._get(self.bases["yahoo"] + rest, "application/json")
            status, body = r.status, r.body or error_body("upstream_error")
        except UpstreamError as e:
            status, body = 502, error_body("proxy failure", str(e))
        self.vlog(f"[upstream] {'yahoo/':<10} {status} {round((time.perf_counter() - t0) * 1000):>5} ms "
                  f"pass  {rest.split('?', 1)[0]}")
        return status, body

    def handle_access(self, method, path, body, headers):
        """/api/access/ticket and /api/access/unlock (server/access.py) -> (status, body bytes,
        headers). The handler has already applied state_change_allowed(). ticket: needs the token,
        answers a single-use ticket. unlock: trades a ticket for the token (no token needed: that
        is the point)."""
        if method != "POST":
            return 405, error_body("method not allowed"), {"Allow": "POST"}
        if self.token is None:
            return 503, error_body("no_userdata", "this server was started without a data folder"), {}
        if path == access.TICKET_PATH:
            if not access.token_ok(headers, self.token):
                return 401, error_body("locked", access.LOCKED_DETAIL), {}
            return 200, json.dumps({"ticket": self.tickets.issue()}).encode("utf-8"), {}
        try:
            obj = json.loads(body.decode("utf-8")) if body else None
        except (ValueError, UnicodeDecodeError, RecursionError):
            obj = None
        ticket = obj.get("ticket") if isinstance(obj, dict) else None
        if not self.tickets.redeem(ticket):
            return 403, error_body("bad_ticket", "this unlock link was already used or is too old; "
                                                 "start ChartDesk again the usual way"), {}
        return 200, json.dumps({"token": self.token}).encode("utf-8"), {}

    def health(self, qs=""):
        proof = None
        if self.token is not None and qs:
            nonce = (urllib.parse.parse_qs(qs).get("nonce") or [""])[0]
            if access.valid_nonce(nonce):
                proof = access.health_proof(self.token, nonce)
        st = self.crumbs.state()
        if self.warm_crumb and st["crumbState"] == "none":
            self.crumbs.warm()              # lazy: the first look at health starts it, never waits
            st = self.crumbs.state()
        # "app" lets a launcher tell a running ChartDesk from another program on the port (item 11);
        # "platform" (final audit STOP): this computer's, so the page can say how to start ChartDesk
        # again here (windows | macos | linux | other; server/desktop.py platform_kind)
        return {"ok": True, "app": "ChartDesk", "version": self.version, "edition": self.edition,
                "platform": self.desktop.kind, "http": self.client.name, **st,
                "cacheEntries": len(self.cache), "cacheBytes": self.cache.bytes,
                "lastUpstreamMs": self.last_upstream_ms, "upstreamCalls": self.upstream_calls,
                "testMode": f"crumb-{self.crumbs.test_mode}" if self.crumbs.test_mode else None,
                "userdata": self.store is not None,
                # security pass: "locked" = the private routes need the data folder's token;
                # "proof" answers ?nonce= so a launcher can tell this server from an impostor
                "locked": self.token is not None, **({"proof": proof} if proof else {})}
