# Upstream HTTP: one shared client with a cookie jar for every call the server makes, and the
# Yahoo cookie + crumb manager.
#
# Two clients with the same interface, get(url, accept, timeout) -> Response:
#   RequestsClient  requests.Session: cookie jar plus a pool of kept-alive TLS connections (no
#                   handshake per call). Used when `requests` is importable.
#   UrllibClient    stdlib only: urllib.request.build_opener(HTTPCookieProcessor(CookieJar())).
#                   Cookies, redirects, gzip and errors work the same; there is no connection
#                   pool, so every call pays a fresh TLS handshake (the cache hides most of it).
# make_client("auto" | "requests" | "urllib") picks one; env CHARTDESK_HTTP / --http force it.
# Neither client ever raises for an HTTP status: a 4xx/5xx is a Response. Only "no answer"
# (DNS, refused, reset, timeout, TLS, undecodable body) raises UpstreamError.
#
# Never log or return the crumb or a cookie: error texts go through scrub() first.
#
# ClockOffset (item 38 fix round 1): how far this PC's clock is off, from the answers' Date headers.
import collections
import email.utils
import gzip
import http.client
import http.cookiejar
import math
import re
import sys
import threading
import time
import urllib.error
import urllib.request
import zlib

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36")
# FRED stalls browser-looking agents (this Chrome UA, even a bare "Mozilla/5.0") and unknown ones
# ("ChartDesk/2.0") until the read times out, but answers plain library agents at once (checked
# 2026-11-14: curl/8, Python-urllib/3.x and python-requests all 200 in about 0.2 s). Yahoo, on
# the other hand, wants the browser UA. So a plan names its agent: None = UA, or TOOL_UA.
TOOL_UA = "Python-urllib/%d.%d" % sys.version_info[:2]
CONNECT_TIMEOUT = 5.0
READ_TIMEOUT = 8.0      # below the browser's 12 s, so a hung Yahoo comes back as stale data / 502
# Item 25: a kept-alive connection that went dead while nobody used it (a router or firewall forgets
# an idle one after some minutes, without telling either side) fails the next request at once. That
# request is sent once more, on a fresh connection, when it failed within this long (s).
RESEND_WITHIN = 2.0


class UpstreamError(Exception):
    """The upstream did not answer. `status`/`code` is what the API reports for it."""
    status = 502
    code = "upstream_unreachable"


class CrumbUnavailable(UpstreamError):
    status = 503
    code = "crumb_unavailable"


class Response:
    __slots__ = ("status", "body", "headers")

    def __init__(self, status, body, headers=None):
        self.status = status
        self.body = body
        self.headers = headers or {}


_PRIVATE_PARAM = re.compile(r"((?:crumb|api_key)=)[^&\s)'\"]*", re.I)
_API_KEY_QUERY = re.compile(r"[?&]api_key=", re.I)


def scrub(text, limit=200):
    """Hide crumbs and provider keys before truncating an upstream error."""
    return _PRIVATE_PARAM.sub(r"\1<hidden>", str(text))[:limit]


def describe(exc):
    return scrub(f"{type(exc).__name__}: {exc}")


def connection_dropped(exc):
    """requests' ConnectionError for a connection the other side dropped without an answer ("Connection
    aborted"): not a refusal, a DNS failure or a timeout."""
    return bool(exc.args) and type(exc.args[0]).__name__ == "ProtocolError"


class RequestsClient:
    name = "requests"

    def __init__(self, timeout=READ_TIMEOUT):
        import requests
        from requests.adapters import HTTPAdapter
        self._exc = (requests.RequestException, OSError, ValueError)
        self._dropped = requests.ConnectionError
        self.timeout = timeout
        self.session = requests.Session()
        adapter = HTTPAdapter(pool_connections=4, pool_maxsize=16, max_retries=0)
        self.session.mount("https://", adapter)
        self.session.mount("http://", adapter)
        self.session.headers["User-Agent"] = UA

    def get(self, url, accept="application/json", timeout=None, ua=None):
        headers = {"Accept": accept}
        if ua:
            headers["User-Agent"] = ua           # per call; the session keeps UA for everything else
        t0 = time.monotonic()

        def send():
            return self.session.get(url, headers=headers, timeout=(CONNECT_TIMEOUT, timeout or self.timeout),
                                    allow_redirects=not _API_KEY_QUERY.search(url))
        try:
            try:
                r = send()
            except self._dropped as e:                # (GETs only: asking again changes nothing)
                if not connection_dropped(e) or time.monotonic() - t0 > RESEND_WITHIN:
                    raise
                r = send()
            body = r.content
        except self._exc as e:
            raise UpstreamError(describe(e)) from None
        return Response(r.status_code, body, {k.lower(): v for k, v in r.headers.items()})

    def cookie_count(self):
        return len(self.session.cookies)


class ProviderRedirects(urllib.request.HTTPRedirectHandler):
    """Keep API-key requests at the configured endpoint, including connection tests."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if _API_KEY_QUERY.search(req.full_url):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class UrllibClient:
    name = "urllib"

    def __init__(self, timeout=READ_TIMEOUT):
        self.timeout = timeout
        self.jar = http.cookiejar.CookieJar()
        # HTTPCookieProcessor runs before HTTPErrorProcessor, so cookies set on a 404
        # (fc.yahoo.com answers 404 and sets the session cookie) are kept too.
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar), ProviderRedirects())

    def get(self, url, accept="application/json", timeout=None, ua=None):
        req = urllib.request.Request(url, headers={
            "User-Agent": ua or UA, "Accept": accept, "Accept-Encoding": "gzip"})
        try:
            try:
                with self.opener.open(req, timeout=timeout or self.timeout) as r:
                    status, headers, body = r.status, r.headers, r.read()
            except urllib.error.HTTPError as e:      # a 4xx/5xx is an answer, not a failure
                status, headers = e.code, e.headers
                try:
                    body = e.read()
                finally:
                    e.close()
            enc = (headers.get("Content-Encoding") or "").strip().lower()
            if enc == "gzip":
                body = gzip.decompress(body)
            elif enc == "deflate":
                body = zlib.decompress(body)
        except (urllib.error.URLError, OSError, http.client.HTTPException, ValueError,
                EOFError, zlib.error) as e:
            raise UpstreamError(describe(e)) from None
        return Response(status, body, {k.lower(): v for k, v in headers.items()})

    def cookie_count(self):
        return len(self.jar)


class ClockOffset:
    """How far this PC's clock is behind the data source's (seconds; negative: ahead of it), from
    the Date header (whole seconds) of the answers the server gets anyway. A PC whose clock is a
    minute off would otherwise count the bar countdown to the wrong moment (js/clock.js).

    An answer made in the second D, asked for at `sent` and here at `received`, both on the
    monotonic clock, says: the true time less the monotonic one is at least D - received, and at
    most D + 1 - sent. One a cache of the source's kept (its Age is not 0) says the first only: its
    Age may say too much (Yahoo's, 2026-11-24: D + Age up to 2 s ahead of the time), so it is
    not added. The bounds of the last KEEP_S seconds together leave a fraction of a second; a clock
    they cannot tell from right is right (0). Held against the monotonic clock, they stand when the
    PC's clock is put right meanwhile."""

    KEEP_S = 900.0

    def __init__(self, wall=time.time, mono=time.monotonic):
        self._wall, self._mono = wall, mono
        self._lock = threading.Lock()
        self._bounds = collections.deque(maxlen=256)      # (received, at least, at most)

    def now(self):
        return self._mono()

    def note(self, headers, sent):
        """One answer's headers, its request sent at `sent` (now() before it)."""
        received = self._mono()
        try:
            made = email.utils.parsedate_to_datetime(headers.get("date") or "").timestamp()
        except (TypeError, ValueError, IndexError, OverflowError):
            return
        fresh = (headers.get("age") or "0").strip() == "0"
        with self._lock:
            self._bounds.append((received, made - received, made + 1 - sent if fresh else math.inf))

    def seconds(self):
        """What to add to this PC's clock, or None when no answer of late told."""
        now = self._mono()
        with self._lock:
            kept = [b for b in self._bounds if now - b[0] <= self.KEEP_S]
        if not kept:
            return None
        here = self._wall() - now
        least, most = max(b[1] for b in kept) - here, min(b[2] for b in kept) - here
        if least <= 0 <= most:
            return 0.0
        # (most under least: an answer some cache kept without saying so, whose Date is too early)
        return least if most < least or most == math.inf else (least + most) / 2


def make_client(kind="auto", timeout=READ_TIMEOUT):
    """'auto' (requests when importable, else urllib), 'requests' or 'urllib'."""
    kind = (kind or "auto").strip().lower()
    if kind not in ("auto", "requests", "urllib"):
        raise ValueError(f"unknown HTTP client {kind!r} (auto, requests, urllib)")
    if kind in ("auto", "requests"):
        try:
            import requests  # noqa: F401
        except ImportError:
            if kind == "requests":
                raise
        else:
            return RequestsClient(timeout)
    return UrllibClient(timeout)


# ---- cookie + crumb (plan section 3.2) ---------------------------------------------------------

def valid_crumb(text):
    """Accept a getcrumb body only if it looks like a crumb: 8-20 printable ASCII characters,
    no '<' or '{' (an HTML or JSON error page is not a crumb)."""
    return (isinstance(text, str) and 8 <= len(text) <= 20
            and all(32 < ord(c) < 127 for c in text) and not any(c in "<{" for c in text))


TEST_BAD_CRUMB = "cdTestBad00"     # well-formed, never valid: what --test crumb mode "invalid" sends


class CrumbManager:
    """Lazy crumb for the Yahoo routes that need one (v7 quote, v10 quoteSummary, v7 options).

    get()             the crumb, acquiring it on first use under a lock (concurrent callers wait
                      for the one acquisition); None while in crumbless mode.
    refresh(bad)      the upstream answered 401 to `bad`: acquire a new crumb once (if another
                      thread already replaced it, that one is returned without a new call).
    rejected(crumb)   the retry with a fresh crumb got 401 too: crumbless mode, unless another
                      thread has meanwhile installed a newer crumb (that one is kept).
    Acquisition: GET cookie_url (fc.yahoo.com answers 404 but sets the cookie; status ignored),
    then GET crumb_url with that cookie and Accept */* (Yahoo answers 406 to Accept:
    application/json). Failure -> crumbless mode: crumb routes answer 503 at once, without
    contacting Yahoo, for CRUMBLESS_S (Yahoo refused or sent garbage) or NETWORK_RETRY_S (no
    answer at all: a laptop waking up should not lose quotes for 10 minutes).
    test_mode (env CHARTDESK_TEST_CRUMB, never reachable from a page): "invalid" acquires for real
    and then uses TEST_BAD_CRUMB, so Yahoo refuses it; "fail" fails every acquisition offline."""

    CRUMBLESS_S = 600.0
    NETWORK_RETRY_S = 60.0

    def __init__(self, client, cookie_url, crumb_url, clock=time.monotonic, test_mode=None,
                 log=None):
        self._client = client
        self._cookie_url = cookie_url
        self._crumb_url = crumb_url
        self._clock = clock
        self._lock = threading.Lock()
        self._crumb = None
        self._until = 0.0
        self._reason = None
        self.test_mode = test_mode
        self.acquiring = False
        self.acquisitions = 0
        self._log = log or (lambda msg: None)

    def get(self):
        with self._lock:
            if self._crumb:
                return self._crumb
            if self._clock() < self._until:
                return None
            return self._acquire_locked()

    def refresh(self, bad):
        with self._lock:
            if self._crumb and self._crumb != bad:
                return self._crumb
            self._crumb = None
            if self._clock() < self._until:
                return None
            return self._acquire_locked()

    def rejected(self, crumb):
        with self._lock:
            if self._crumb not in (None, crumb):
                # another request has since installed a newer crumb (refresh() of a later 401):
                # this verdict is about the old one, so keep the newer crumb, like refresh() does
                return
            self._crumbless("a fresh crumb was refused (HTTP 401)", self.CRUMBLESS_S)

    def warm(self):
        """Start an acquisition in the background if none was tried yet (used by /api/health so
        the first quote does not wait for it). Never blocks."""
        if self._crumb or self.acquiring or self._clock() < self._until:
            return False
        threading.Thread(target=self.get, name="crumb-warm", daemon=True).start()
        return True

    def state(self):
        now = self._clock()
        if self._crumb:
            mode = "ok"
        elif self.acquiring:
            mode = "acquiring"
        elif now < self._until:
            mode = "crumbless"
        else:
            mode = "none"
        return {"crumb": bool(self._crumb), "crumbState": mode,
                "crumbRetryIn": max(0, round(self._until - now)) if mode == "crumbless" else 0,
                "crumbReason": self._reason if mode == "crumbless" else None}

    # -- internals (lock held) --
    def _crumbless(self, reason, seconds):
        self._crumb = None
        self._until = self._clock() + seconds
        self._reason = reason
        self._log(f"crumb unavailable ({reason}); crumb routes answer 503 for {int(seconds)} s")
        return None

    def _acquire_locked(self):
        self.acquiring = True
        self.acquisitions += 1
        try:
            if self.test_mode == "fail":
                return self._crumbless("test mode: acquisition forced to fail", self.CRUMBLESS_S)
            try:
                self._client.get(self._cookie_url, accept="text/html,*/*")   # status ignored
                r = self._client.get(self._crumb_url, accept="*/*")
            except UpstreamError as e:
                return self._crumbless(f"no answer: {e}", self.NETWORK_RETRY_S)
            text = (r.body or b"").decode("utf-8", "replace").strip()
            if r.status != 200 or not valid_crumb(text):
                return self._crumbless(f"getcrumb answered HTTP {r.status} without a crumb",
                                       self.CRUMBLESS_S)
            if self.test_mode == "invalid":
                text = TEST_BAD_CRUMB
            self._crumb = text
            self._until = 0.0
            self._reason = None
            self._log("crumb acquired" + (" (test mode: replaced by an invalid one)"
                                          if self.test_mode == "invalid" else ""))
            return text
        finally:
            self.acquiring = False
