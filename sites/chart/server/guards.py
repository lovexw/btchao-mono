# Item 6 (proxy and injection hardening), carried over unchanged by item 8's rewrite.
# Small named pure functions; start-server.py re-exports every name for tests and later items.
#   classify_host()        DNS-rebinding guard: 403 for any Host but 127.0.0.1:<port>, and
#                          localhost:<port> is sent to 127.0.0.1:<port> (one origin, one storage).
#   canonical_url()        the redirect target (keeps path and query).
#   wants_move_page()      a browser opening the app on localhost gets localhost_move_page(),
#                          which carries its cd.* localStorage over before redirecting.
#   yahoo_path_allowed()   /yahoo/ allowlist.
#   cross_site_blocked()   data routes (/yahoo/ and every /api/ route) refuse requests made by
#                          another site's page.
#   state_change_allowed() rule for state-changing routes (PUT /api/userdata, item 10).
#   static_path_allowed()  never serve dot-folders (.git), userdata/ or __pycache__/, checked
#   static_file_allowed()  on the URL text and again on the resolved real path (Windows aliases).
#   APP_CSP                Content-Security-Policy for everything the app serves.
# No Access-Control-Allow-Origin header is ever sent: the app is same-origin.
import base64
import hashlib
import html
import os
import urllib.parse

CANONICAL_HOST = "127.0.0.1"

# ---- /yahoo/ allowlist (plan section 3) -------------------------------------------------
# Exact endpoints (query string is free) ...
YAHOO_EXACT = frozenset({
    "v8/finance/spark",
    "v1/finance/search",
    "ws/insights/v1/finance/insights",
    "v1/finance/screener/predefined/saved",
    "v7/finance/quote",
})
# ... and endpoint folders followed by exactly one segment (a symbol or a region).
YAHOO_SYMBOL_DIRS = (
    "v8/finance/chart/",
    "ws/fundamentals-timeseries/v1/finance/timeseries/",
    "v1/finance/trending/",
    "v6/finance/recommendationsbysymbol/",
    "v10/finance/quoteSummary/",
    "v7/finance/options/",
)
MAX_SEGMENT = 32

# ---- Content-Security-Policy --------------------------------------------------------------
# connect-src is 'self' plus one host: item 7 dropped the public CORS proxy fallback (the app only
# runs when served from here). Item 26: Coinbase's public market-data WebSocket feed (no key; the
# chart's crypto pair moves with its trades, js/stream.js), checked in Coinbase's documentation
# on 2026-11-26. Nothing else may be reached from the page.
# img-src: item 21's news thumbnails, Yahoo's own 140 px copies on https://s.yimg.com (the
# /api/news answer names them; the original pictures on media.zenfs.com are never used). The app
# creates no such <img> unless Settings > Data > News thumbnails is on (off by default), so no
# third-party image is loaded until the user asks. Links to articles are navigations (a new tab),
# which a CSP does not restrict, so they need nothing here.
THUMB_ORIGIN = "https://s.yimg.com"
STREAM_ORIGIN = "wss://ws-feed.exchange.coinbase.com"
APP_CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
           f"img-src 'self' data: blob: {THUMB_ORIGIN}; font-src 'self'; "
           f"connect-src 'self' {STREAM_ORIGIN}; "
           "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'")
# security pass: no page may put the app in a frame (clickjacking): frame-ancestors above plus
# X-Frame-Options on every response; answers of the data routes are JSON and get DATA_CSP.
FRAME_OPTIONS = "DENY"
DATA_CSP = "default-src 'none'; frame-ancestors 'none'"


def allowed_hosts(port):
    """Host header values that reach the app, as {value: kind}."""
    hosts = {f"{CANONICAL_HOST}:{port}": "ok", f"localhost:{port}": "redirect"}
    if port == 80:  # browsers leave the default port out of Host
        hosts.update({CANONICAL_HOST: "ok", "localhost": "redirect"})
    return hosts


def classify_host(host, port):
    """'ok' | 'redirect' | 'forbidden' for a Host header on a server bound to `port`."""
    if not host:
        return "forbidden"
    return allowed_hosts(port).get(host.strip().lower(), "forbidden")


def server_origin(port):
    return f"http://{CANONICAL_HOST}" + ("" if port == 80 else f":{port}")


def canonical_url(port, path):
    """The same path and query on 127.0.0.1:<port>. `path` is the raw request target."""
    if not path or not path.startswith("/"):
        path = "/"  # absolute-form or empty target: send them to the app root
    return server_origin(port) + path


def wants_move_page(command, path, headers):
    """A browser opening the app document on localhost gets the carry-over page; any other
    request on localhost (assets, /yahoo/, curl) gets a plain 301."""
    route = urllib.parse.urlsplit(path or "/").path
    return (command == "GET" and route in ("/", "/index.html")
            and (headers.get("Sec-Fetch-Dest") or "").lower() == "document")


def yahoo_path_allowed(rest):
    """`rest` is what follows /yahoo/ (path + optional query)."""
    path = (rest or "").split("?", 1)[0].split("#", 1)[0]
    if path in YAHOO_EXACT:
        return True
    for d in YAHOO_SYMBOL_DIRS:
        if path.startswith(d):
            seg = path[len(d):]
            if not seg or "/" in seg:
                return False
            dec = urllib.parse.unquote(seg)
            if dec in (".", "..") or len(dec) > MAX_SEGMENT:
                return False
            return not any(c in "/\\" or ord(c) < 32 or ord(c) == 127 for c in dec)
    return False


def cross_site_blocked(headers, port):
    """True when a data request comes from another site's page. Browsers send Origin on
    cross-origin fetches and Sec-Fetch-Site on all of them; curl sends neither."""
    origin = headers.get("Origin")
    if origin is not None and origin != server_origin(port):
        return True
    site = headers.get("Sec-Fetch-Site")
    return site is not None and site.lower() not in ("same-origin", "none")


def state_change_allowed(headers, port):
    """Rule for state-changing routes (PUT /api/userdata from item 10, keys from item 52):
    header X-ChartDesk: 1 (a cross-site page cannot add it without a preflight the server
    never answers) and an Origin that is absent or equals the server origin."""
    if headers.get("X-ChartDesk") != "1":
        return False
    origin = headers.get("Origin")
    if origin is not None and origin != server_origin(port):
        return False
    site = headers.get("Sec-Fetch-Site")
    return site is None or site.lower() == "same-origin"


PRIVATE_DIRS = ("userdata", "__pycache__")


def private_segments(segs):
    """True when a relative path (list of segments) is a dot-entry (.git, .claude) or lies in
    userdata/ or __pycache__/ (userdata will hold keys.json from item 52)."""
    if any(s.startswith(".") for s in segs):
        return True
    # security pass: at any depth (server/__pycache__/ too), not only the first segment
    return any(s.lower() in PRIVATE_DIRS for s in segs)


def static_path_allowed(path):
    """First layer, on the URL text: no private segment (see private_segments), and none of the
    other spellings Windows maps to the same file: a segment containing ':' (NTFS streams such
    as `::$INDEX_ALLOCATION`) or '~' (8.3 short names such as GIT~1), or ending in '.' or a
    space (`userdata.` opens userdata). static_file_allowed then checks the resolved file."""
    route = urllib.parse.unquote(urllib.parse.urlsplit(path or "/").path)
    segs = [s for s in route.replace("\\", "/").split("/") if s]
    if any(":" in s or "~" in s or s[-1] in ". " for s in segs):
        return False
    return not private_segments(segs)


def static_file_allowed(fs_path, root):
    """Second layer, on the file the request resolves to: os.path.realpath canonicalises short
    names, trailing dots, case and links, so the decision is made on the real path. It must lie
    inside `root` and not be private."""
    base = os.path.realpath(root)
    real = os.path.realpath(fs_path)
    try:
        rel = os.path.relpath(real, base)
    except ValueError:  # another drive
        return False
    if rel == os.curdir:
        return True
    segs = rel.replace("\\", "/").split("/")
    if segs[0] == os.pardir or os.path.isabs(rel):
        return False
    return not private_segments(segs)


# ---- localhost -> 127.0.0.1 carry-over page -------------------------------------------------
# Data saved while the app ran on localhost lives in that origin's localStorage, which the
# 127.0.0.1 origin cannot read. This page (served on localhost only) copies the cd.* keys
# into the redirect's #fragment on EVERY visit (it writes nothing, so the localhost data is
# offered again until it lands). js/carry.js on 127.0.0.1 accepts it only when
# document.referrer is this port's localhost origin, writes the keys it does not already have,
# and only then records cd.carryDone there, after which later payloads are ignored.
# cd.carriedTo127 is the flag an earlier build set on the localhost side; it is never carried.
MOVE_SCRIPT = (
    "(function(){var L='cd.carriedTo127',P='#cd-carry=',p=location.port,"
    "t='http://127.0.0.1'+(p?':'+p:'')+location.pathname+location.search,"
    "h=location.hash.indexOf(P)===0?'':location.hash,d=null;"
    "try{var s=window.localStorage,k={},n=0;"
    "for(var i=0;i<s.length;i++){var x=s.key(i);"
    "if(x&&x.indexOf('cd.')===0&&x!==L){k[x]=s.getItem(x);n++;}}"
    "if(n)d=JSON.stringify({v:1,keys:k});}catch(e){}"
    "location.replace(t+(d?P+encodeURIComponent(d):h));})();"
)


def localhost_move_page(port, path):
    """(body bytes, CSP) for the carry-over page. Without JavaScript it still redirects."""
    target = html.escape(canonical_url(port, path), quote=True)
    script_hash = base64.b64encode(hashlib.sha256(MOVE_SCRIPT.encode("utf-8")).digest()).decode()
    body = ("<!doctype html><html><head><meta charset=\"utf-8\"><title>ChartDesk</title>"
            f"<noscript><meta http-equiv=\"refresh\" content=\"0;url={target}\"></noscript>"
            f"<script>{MOVE_SCRIPT}</script></head>"
            f"<body>Opening <a href=\"{target}\">ChartDesk</a>…</body></html>").encode("utf-8")
    csp = f"default-src 'none'; script-src 'sha256-{script_hash}'; base-uri 'none'"
    return body, csp
