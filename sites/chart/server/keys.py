# Key store (plan item 52's first two bullets, built with item 10): <data dir>/keys.json.
#
#   GET    /api/keys                   every provider with, per field, {set, masked}; never a value
#   PUT    /api/keys/<provider>        set its fields (JSON body {field: value}); others are kept
#   DELETE /api/keys/<provider>        remove it from the file
#   POST   /api/keys/<provider>/test   one harmless call to the provider; reports success or the
#                                      provider's own error text, never the key
#   POST   /api/keys/telegram/send     (item 52) one message {"text"} to the stored chat with the
#                                      stored bot: alert delivery. Takes the text only (never a token
#                                      or a chat id), at most SEND_MAX a minute (429), errors scrubbed
#
# Keys are used server-side only: no route returns a value, except the backup export when the user
# ticks "include keys" (GET /api/userdata/export?keys=1, a file download). Values are never logged
# and never appear in an error text (scrub()). keys.json is written atomically like userdata.json
# and is git-ignored with the rest of userdata/. ChartDesk works with no key at all.
#
# PROVIDERS is the registry (mirrored by the settings UI, which renders what GET /api/keys says).
# The authorized FRED route can use the saved key and fall back to the public CSV.
import collections
import json
import os
import re
import threading
import time
import urllib.parse

from .storage import StoreError, atomic_write, parse_json_object
from .upstream import TOOL_UA, UpstreamError

FILE = "keys.json"
MAX_BODY = 8 * 1024
TELEGRAM_BASE = "https://api.telegram.org/"
FRED_API_BASE = "https://api.stlouisfed.org/"
TEST_TIMEOUT = 8.0
MASK = "••••"      # ••••
# item 52: POST /api/keys/telegram/send (alert delivery); Telegram's own limit is about one message
# a second to a chat and 20 a minute to a group
SEND_MAX = 12                     # messages ...
SEND_WINDOW_S = 60.0              # ... per this many seconds, per KeyStore (one server, one checker run)
SEND_TEXT_MAX = 3500              # characters (Telegram takes 4096)
SEND_BODY_MAX = 16 * 1024

PROVIDERS = (
    {"id": "telegram", "name": "Telegram",
     "unlocks": "Alert messages to your own Telegram chat, sent straight from ChartDesk on this "
                "computer (used by price alerts).",
     "help": "https://core.telegram.org/bots/tutorial#obtain-your-bot-token",
     "helpText": "Create a bot with @BotFather, then send it a message and use your chat id.",
     "optional": True, "test": "getMe (checks the bot token; sends no message)",
     "fields": (
         {"id": "token", "label": "Bot token", "secret": True,
          "pattern": r"^\d{3,15}:[A-Za-z0-9_-]{20,100}$",
          "hint": "From @BotFather: digits, a colon, then about 35 letters"},
         {"id": "chatId", "label": "Chat id", "secret": True,
          "pattern": r"^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$",
          "hint": "Your user or group id (digits, groups start with -), or @channelname"},
     )},
    {"id": "fred", "name": "FRED (St. Louis Fed)",
     "unlocks": "Use the official FRED API for charts and the Macro panel. ChartDesk uses the public "
                "CSV when no key is set or the API is unavailable.",
     "help": "https://fred.stlouisfed.org/docs/api/api_key.html",
     "helpText": "Free: sign in at FRED and request an API key.",
     "optional": True, "test": "one small series request (DGS10, 1 observation)",
     "fields": (
         {"id": "apiKey", "label": "API key", "secret": True, "pattern": r"^[a-z0-9]{32}$",
          "hint": "32 lowercase letters and digits"},
     )},
)
BY_ID = {p["id"]: p for p in PROVIDERS}
_PID = re.compile(r"[a-z]{1,20}")


def mask(value):
    """'••••' plus the last 4 characters (16+ long), the last 2 (8-15), or nothing (shorter)."""
    if not value:
        return ""
    n = len(value)
    show = 4 if n >= 16 else 2 if n >= 8 else 0
    return MASK + (value[-show:] if show else "")


_URL_SECRET = re.compile(r"(/bot)[^/\s?#'\"]+|((?:api_key|apikey|token|key)=)[^&\s'\"]+", re.I)


def scrub(text, secrets=(), limit=200):
    """An error text safe to return or log: every secret value (and its URL-encoded form) and any
    bot<token> path or api_key=/token= query value replaced."""
    s = str(text)
    for v in secrets:
        if v:
            for form in {v, urllib.parse.quote(v, safe=""), urllib.parse.quote(v)}:
                s = s.replace(form, MASK)
    s = _URL_SECRET.sub(lambda m: (m.group(1) or m.group(2)) + MASK, s)
    return s[:limit]


def now_iso(clock):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(clock()))


class KeyStore:
    def __init__(self, directory, client, clock=time.time, telegram_base=TELEGRAM_BASE,
                 fred_api_base=FRED_API_BASE):
        self.dir = os.path.abspath(directory)
        self.path = os.path.join(self.dir, FILE)
        self.client = client
        self.clock = clock
        self.bases = {"telegram": telegram_base, "fred": fred_api_base}
        self.lock = threading.Lock()
        self.testing = set()
        self.sent = collections.deque()      # item 52: when the last messages went (send's limit)

    # ---- file ----
    def _load_locked(self):
        try:
            with open(self.path, "rb") as f:
                data = f.read()
        except FileNotFoundError:
            return {"version": 1, "providers": {}}
        try:
            obj = json.loads(data.decode("utf-8"))
            if not isinstance(obj, dict) or not isinstance(obj.get("providers"), dict):
                raise ValueError("bad shape")
        except (ValueError, UnicodeDecodeError):
            # never delete it (it holds the user's keys): move it aside next to keys.json
            aside = os.path.join(self.dir, "keys.unreadable-%d.json" % int(self.clock()))
            os.replace(self.path, aside)
            return {"version": 1, "providers": {}}
        return obj

    def _save_locked(self, obj):
        atomic_write(self.path, json.dumps(obj, indent=1).encode("utf-8"), mode=0o600)

    # ---- public view ----
    def _entry(self, p, stored):
        vals = (stored or {}).get("fields") or {}
        fields = []
        for f in p["fields"]:
            v = vals.get(f["id"])
            fields.append({"id": f["id"], "label": f["label"], "secret": f["secret"], "hint": f["hint"],
                           "set": bool(v), "masked": mask(v) if v else ""})
        configured = bool(vals) and all(vals.get(f["id"]) for f in p["fields"])
        test = (stored or {}).get("test")
        status = "unset" if not configured else "untested" if not test else "ok" if test.get("ok") else "error"
        return {"id": p["id"], "name": p["name"], "unlocks": p["unlocks"], "help": p["help"],
                "helpText": p["helpText"], "optional": p["optional"], "testDoes": p["test"],
                "fields": fields, "configured": configured,
                "masked": fields[0]["masked"] if configured else "",
                "status": status, "test": test, "setAt": (stored or {}).get("setAt")}

    def public(self):
        with self.lock:
            obj = self._load_locked()
        return {"providers": [self._entry(p, obj["providers"].get(p["id"])) for p in PROVIDERS]}

    def provider(self, pid):
        p = BY_ID.get(pid)
        if p is None:
            raise StoreError(404, "unknown_provider", f"no provider {pid[:20]!r}")
        return p

    # ---- changes ----
    def set(self, pid, body):
        p = self.provider(pid)
        obj_in = parse_json_object(body)
        allowed = {f["id"]: f for f in p["fields"]}
        new = {}
        for k, v in obj_in.items():
            f = allowed.get(k)
            if f is None:
                raise StoreError(400, "bad_request", f"unknown field {k[:30]!r} for {pid}")
            if not isinstance(v, str):
                raise StoreError(400, "bad_request", f"{k} must be text")
            v = v.strip()
            if not re.fullmatch(f["pattern"], v):     # never echo the value
                raise StoreError(400, "bad_request", f"{f['label']} does not look right: {f['hint']}")
            new[k] = v
        if not new:
            raise StoreError(400, "bad_request", "send at least one field")
        with self.lock:
            obj = self._load_locked()
            cur = dict((obj["providers"].get(pid) or {}).get("fields") or {})
            cur.update(new)
            missing = [f["label"] for f in p["fields"] if not cur.get(f["id"])]
            if missing:
                raise StoreError(400, "bad_request", "also needed: " + ", ".join(missing))
            obj["providers"][pid] = {"fields": cur, "setAt": now_iso(self.clock), "test": None}
            self._save_locked(obj)
            stored = obj["providers"][pid]
        return self._entry(p, stored)

    def delete(self, pid):
        p = self.provider(pid)
        with self.lock:
            obj = self._load_locked()
            had = pid in obj["providers"]
            if had:
                del obj["providers"][pid]
                self._save_locked(obj)
        return {"ok": True, "removed": had, "provider": self._entry(p, None)}

    def secrets(self, pid):
        """Server-side use only (items 25, 30, 31): the provider's fields, or None."""
        with self.lock:
            obj = self._load_locked()
        st = obj["providers"].get(pid)
        return dict(st["fields"]) if st and st.get("fields") else None

    def export(self):
        """For the backup export with "include keys" ticked: {provider: {field: value}}."""
        with self.lock:
            obj = self._load_locked()
        return {pid: dict(v.get("fields") or {}) for pid, v in obj["providers"].items()
                if pid in BY_ID and v.get("fields")}

    # ---- the test call ----
    def test(self, pid):
        p = self.provider(pid)
        vals = self.secrets(pid)
        if not vals or not all(vals.get(f["id"]) for f in p["fields"]):
            raise StoreError(409, "not_set", f"{p['name']} has no key yet")
        with self.lock:
            if pid in self.testing:
                raise StoreError(409, "busy", "a test of this provider is already running")
            self.testing.add(pid)
        try:
            ok, message = getattr(self, "_test_" + pid)(vals)
        finally:
            with self.lock:
                self.testing.discard(pid)
        message = scrub(message, vals.values())
        result = {"ok": ok, "at": now_iso(self.clock), "message": message}
        with self.lock:
            obj = self._load_locked()
            st = obj["providers"].get(pid)
            if st and st.get("fields") == vals:          # unchanged meanwhile: remember the outcome
                st["test"] = result
                self._save_locked(obj)
        return {**result, "provider": self._entry(p, {"fields": vals, "test": result})}

    def _call(self, url, secrets):
        try:
            return self.client.get(url, accept="application/json", timeout=TEST_TIMEOUT, ua=TOOL_UA), None
        except UpstreamError as e:
            return None, scrub(str(e), secrets)

    @staticmethod
    def _json(r):
        try:
            d = json.loads(r.body.decode("utf-8"))
            return d if isinstance(d, dict) else {}
        except (ValueError, UnicodeDecodeError, AttributeError):
            return {}

    def _test_telegram(self, vals):
        url = self.bases["telegram"] + "bot" + vals["token"] + "/getMe"
        r, err = self._call(url, vals.values())
        if r is None:
            return False, f"No answer from Telegram ({err})"
        d = self._json(r)
        if r.status == 200 and d.get("ok") is True:
            user = (d.get("result") or {}).get("username")
            return True, "Connected as @" + str(user)[:64] if user else "Telegram accepted the token"
        desc = d.get("description")
        return False, (f"Telegram: {str(desc)[:120]} (HTTP {r.status})" if desc
                       else f"Telegram answered HTTP {r.status}")

    def _test_fred(self, vals):
        # FRED stalls browser and unknown User-Agents (item 8): _call sends upstream.TOOL_UA
        q = urllib.parse.urlencode({"series_id": "DGS10", "api_key": vals["apiKey"], "file_type": "json",
                                    "limit": 1, "sort_order": "desc"})
        r, err = self._call(self.bases["fred"] + "fred/series/observations?" + q, vals.values())
        if r is None:
            return False, f"No answer from FRED ({err})"
        d = self._json(r)
        if r.status == 200 and isinstance(d.get("observations"), list):
            return True, "FRED accepted the key"
        msg = d.get("error_message")
        return False, (f"FRED: {str(msg)[:140]} (HTTP {r.status})" if msg
                       else f"FRED answered HTTP {r.status}")


    # ---- item 52: one Telegram message with the stored bot (alert delivery) ----
    def send(self, pid, body):
        """POST /api/keys/telegram/send {"text": "..."}: one message to the stored chat with the
        stored bot. The browser sends the text only: any other field (a token, a chat id) is refused,
        so nothing but the key store decides where it goes. At most SEND_MAX a minute (429 beyond);
        an error text never holds the token or the chat id (scrub). -> {ok, at}."""
        if pid != "telegram":
            raise StoreError(404, "unknown_route", "only Telegram sends messages")
        return self.send_text(telegram_text_of(parse_json_object(body)))

    def send_text(self, text):
        """The same for a caller in this process or another one (scripts/chartdesk_alert_check.py)."""
        vals = self.secrets("telegram")
        if not vals or not vals.get("token") or not vals.get("chatId"):
            raise StoreError(409, "not_set", "Telegram is not set up (Settings > Keys & connections)")
        now = self.clock()
        with self.lock:
            while self.sent and now - self.sent[0] >= SEND_WINDOW_S:
                self.sent.popleft()
            if len(self.sent) >= SEND_MAX:
                wait = max(1, int(SEND_WINDOW_S - (now - self.sent[0])) + 1)
                raise StoreError(429, "rate_limited", f"too many Telegram messages: at most {SEND_MAX} a minute; "
                                                      f"the next one in {wait} s")
            self.sent.append(now)
        q = urllib.parse.urlencode({"chat_id": vals["chatId"], "text": text, "disable_web_page_preview": "true"})
        # Telegram's Bot API takes GET as well as POST (its documentation); the HTTP clients have GET only
        r, err = self._call(self.bases["telegram"] + "bot" + vals["token"] + "/sendMessage?" + q, vals.values())
        if r is None:
            raise StoreError(502, "send_failed", f"No answer from Telegram ({err})")
        d = self._json(r)
        if r.status == 200 and d.get("ok") is True:
            return {"ok": True, "at": now_iso(self.clock)}
        desc = d.get("description")
        raise StoreError(502, "send_failed", scrub(f"Telegram: {str(desc)[:160]} (HTTP {r.status})" if desc
                                                   else f"Telegram answered HTTP {r.status}", vals.values()))


def telegram_text_of(obj):
    """The message of a send body: {"text": 1..SEND_TEXT_MAX characters} and nothing else."""
    extra = [k for k in obj if k != "text"]
    if extra:
        raise StoreError(400, "bad_request", f"unknown field {extra[0][:30]!r}: send the text only")
    text = obj.get("text")
    if not isinstance(text, str):
        raise StoreError(400, "bad_request", "text must be text")
    text = text.strip()
    if not text or len(text) > SEND_TEXT_MAX:
        raise StoreError(400, "bad_request", f"text must be 1 to {SEND_TEXT_MAX} characters")
    if re.search(r"[\x00-\x08\x0b-\x1f\x7f]", text):
        raise StoreError(400, "bad_request", "text has control characters")
    return text


def valid_provider_id(pid):
    return bool(_PID.fullmatch(pid or ""))
