# In-memory response cache for /api/* (plan item 8).
#
# Keyed by the upstream URL without the crumb. Each entry: (status, body, stored, expires) plus
# the last good (2xx) body seen for that key, kept for stale serving.
#   fetch(key, ttl, loader) -> Served(status, body, cache, age)
#     hit    the entry has not expired (age = seconds since it was stored);
#     miss   this request called the upstream (age 0);
#     stale  the upstream failed (no answer, 5xx, 408, 429) and an earlier good body of ANY age
#            exists: it is served with status 200 and its own age.
#   In-flight de-duplication: concurrent identical misses wait for the one upstream call; a
#   waiter is told "hit" (it did not call the upstream itself), or "stale" like the leader.
#   Errors (4xx/5xx/no answer) are cached for min(ttl, ERROR_TTL) only.
#   A loader may return (status, body, keep): a 2xx is then cached min(ttl, keep) seconds (item 21
#   fix round 2: an empty news answer, server/api.py Keep).
#   Bounded: at most max_entries entries and max_bytes of bodies; the oldest stored go first.
# The loader returns (status, body bytes) or raises upstream.UpstreamError; it must not raise
# anything else (the cache turns any other exception into a 502 so waiters are always released).
import collections
import json
import threading
import time

from .upstream import UpstreamError

ERROR_TTL = 5.0
JSON = "application/json; charset=utf-8"

Served = collections.namedtuple("Served", "status body cache age")


def is_failure(status):
    """An upstream status that means 'Yahoo is not answering properly' (serve stale if we can)."""
    return status >= 500 or status in (408, 429)


def error_body(code, detail=None):
    d = {"error": code}
    if detail:
        d["detail"] = detail
    return json.dumps(d).encode("utf-8")


class _Entry:
    __slots__ = ("status", "body", "stored", "expires", "good", "good_stored", "size")

    def __init__(self, status, body, stored, expires, good, good_stored):
        self.status, self.body, self.stored, self.expires = status, body, stored, expires
        self.good, self.good_stored = good, good_stored
        self.size = len(body) + (len(good) if good is not None and good is not body else 0)


class _Flight:
    __slots__ = ("event", "served")

    def __init__(self):
        self.event = threading.Event()
        self.served = None


class TTLCache:
    def __init__(self, max_entries=500, max_bytes=64 * 1024 * 1024, clock=time.monotonic,
                 wait_timeout=60.0):
        self.max_entries = max_entries
        self.max_bytes = max_bytes
        self.clock = clock
        self.wait_timeout = wait_timeout
        self._lock = threading.Lock()
        self._entries = collections.OrderedDict()      # key -> _Entry, oldest stored first
        self._inflight = {}                             # key -> _Flight
        self._bytes = 0
        self.stats = {"hit": 0, "miss": 0, "stale": 0, "joined": 0}

    def __len__(self):
        return len(self._entries)

    @property
    def bytes(self):
        return self._bytes

    def clear(self):
        with self._lock:
            self._entries.clear()
            self._bytes = 0

    def _from_entry(self, e, now):
        if 200 <= e.status < 300:
            return Served(e.status, e.body, "hit", now - e.stored)
        if is_failure(e.status) and e.good is not None:
            return Served(200, e.good, "stale", now - e.good_stored)
        return Served(e.status, e.body, "hit", now - e.stored)

    def fetch(self, key, ttl, loader):
        with self._lock:
            now = self.clock()
            e = self._entries.get(key)
            if e is not None and now < e.expires:
                s = self._from_entry(e, now)
                self.stats[s.cache] += 1
                return s
            flight = self._inflight.get(key)
            leader = flight is None
            if leader:
                flight = self._inflight[key] = _Flight()
        if not leader:
            if not flight.event.wait(self.wait_timeout):
                return Served(504, error_body("upstream_timeout"), "miss", 0.0)
            s = flight.served
            with self._lock:
                self.stats["joined"] += 1
            return s._replace(cache="hit") if s.cache == "miss" else s

        served = None
        try:
            keep = None
            try:
                out = loader()
                status, body = out[0], out[1]
                if len(out) > 2 and isinstance(out[2], (int, float)) and not isinstance(out[2], bool):
                    keep = out[2]
                failed = is_failure(status)
            except UpstreamError as err:
                status, body, failed = err.status, error_body(err.code, str(err) or None), True
            except Exception as err:  # noqa: BLE001 - a bug must not leave waiters hanging
                status, body, failed = 502, error_body("internal_error", type(err).__name__), True
            with self._lock:
                now = self.clock()
                prev = self._entries.get(key)
                good, good_stored = (prev.good, prev.good_stored) if prev is not None else (None, 0.0)
                if 200 <= status < 300:
                    entry = _Entry(status, body, now, now + (ttl if keep is None else min(ttl, keep)), body, now)
                    served = Served(status, body, "miss", 0.0)
                else:
                    entry = _Entry(status, body, now, now + min(ttl, ERROR_TTL), good, good_stored)
                    if failed and good is not None:
                        served = Served(200, good, "stale", now - good_stored)
                    else:
                        served = Served(status, body, "miss", 0.0)
                self._store(key, entry)
                self.stats[served.cache] += 1
        finally:
            if served is None:
                served = Served(502, error_body("internal_error"), "miss", 0.0)
            with self._lock:
                self._inflight.pop(key, None)
            flight.served = served
            flight.event.set()
        return served

    def _store(self, key, entry):
        old = self._entries.pop(key, None)
        if old is not None:
            self._bytes -= old.size
        if entry.size > self.max_bytes:     # too big to keep at all
            return
        self._entries[key] = entry
        self._bytes += entry.size
        while self._entries and (len(self._entries) > self.max_entries or self._bytes > self.max_bytes):
            _, gone = self._entries.popitem(last=False)
            self._bytes -= gone.size
