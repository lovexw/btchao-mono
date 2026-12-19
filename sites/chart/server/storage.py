# User data on disk (plan item 10): <data dir>/userdata.json plus <data dir>/backups/.
#
#   GET  /api/userdata          the stored document, or {} when there is none (ETag "none").
#                               If-None-Match: <etag> -> 304 when unchanged (the client's focus check).
#   PUT  /api/userdata          replace it. Needs If-Match: <etag of the version the client last saw>
#                               ("none" when there was no file): a stale tab gets 412 with the current
#                               document instead of overwriting it. Body: a schema-2 JSON object,
#                               at most 5 MB. X-CD-Backup: before-import | before-reset | conflict
#                               keeps the version being replaced as backups/<kind>-<date>-<n>.json.
#   POST /api/userdata/backup?kind=browser|conflict   store a copy the browser sends as
#                               backups/<kind>-<date>-<n>.json. browser: its own copy, before it is
#                               replaced by data the server has; conflict: the server's version of data
#                               another window changed at the same time, before this browser's version
#                               replaces it (sent before that PUT, so the copy never depends on it).
#   GET  /api/userdata/info     where the file lives, its size and the backup list
#   GET  /api/userdata/export?keys=0|1   the document as a download; keys only when keys=1
#
# Every write goes to a temporary file in the same folder, is flushed and fsync'ed, then moved over
# the old file with os.replace (atomic on Windows and POSIX): killing the server mid-write leaves the
# previous file intact, never a truncated one. One dated copy per day: before the first write of a
# day the current file is copied to backups/userdata-<date>.json (the state as that day began);
# the newest 30 are kept. A userdata.json that does not parse is never deleted: it is moved to
# backups/unreadable-<date>-<n>.json and the GET says so (X-CD-Recovered).
#
# Writers in other processes (item 31's alert script): every change of the folder happens under
# FolderLock, an OS lock on <data dir>/userdata.lock that the server takes too, so the If-Match
# check and the write are one step for every process. A script records its change with
# UserDataStore(dir).update(fn), which re-reads the file under that lock and writes fn's result;
# a browser that saved meanwhile is not overwritten, and the browser's next save gets 412 and
# merges the script's change. Never write userdata.json directly.
#
# Item 31: POST /api/userdata/alerts-heartbeat {tab, prices}: the browser tab that evaluates the
# alerts says it is watching, at least every 45 s (js/alerts-model.js CHECKER). Stored under
# FolderLock in <data dir>/alerts-heartbeat.json as {at, pricesAt, tab} (ms; pricesAt: the last one
# that said prices: a tab that polls them, not in Manual), so a program that checks the alerts while
# no tab does (the owner's background checker) leaves alone what a recent heartbeat covers; taken
# under the same lock as its write, a heartbeat is either seen by that write or stored after it.
# The answer names that checker's last run (<data dir>/alert-check.json, which only it writes).
# GET on the same route answers that last run alone and stores nothing (fix round 1: a tab that sends
# no heartbeat still says where the alerts are checked).
import hashlib
import json
import os
import re
import threading
import time

if os.name == "nt":
    import msvcrt
else:
    import fcntl

MAX_BYTES = 5 * 1024 * 1024          # PUT /api/userdata body
BACKUP_MAX_BYTES = 12 * 1024 * 1024  # POST backup body (a browser snapshot carries its raw keys too)
DAILY_KEEP = 30
EVENT_KEEP = 100                     # per kind; the oldest beyond this are removed
FILE = "userdata.json"
LOCK_FILE = "userdata.lock"
LOCK_TIMEOUT_S = 10.0
BACKUP_DIR = "backups"
NONE_ETAG = "none"
SCHEMA = 2
EVENT_KINDS = ("browser", "conflict", "before-import", "before-reset", "unreadable")
CLIENT_BACKUP_KINDS = ("browser", "conflict")          # POST /api/userdata/backup
PUT_BACKUP_KINDS = ("before-import", "before-reset", "conflict")   # X-CD-Backup on PUT
HEARTBEAT_FILE = "alerts-heartbeat.json"   # item 31: the evaluating tab's "I am watching"
CHECKER_FILE = "alert-check.json"          # item 31: the background checker's last run (it writes it)
TAB_RE = re.compile(r"^[A-Za-z0-9]{1,32}$")
DAILY_RE = re.compile(r"^userdata-(\d{4}-\d{2}-\d{2})\.json$")
EVENT_RE = re.compile(r"^(%s)-(\d{4}-\d{2}-\d{2})-(\d{1,6})\.json$" % "|".join(map(re.escape, EVENT_KINDS)))
TMP_MARK = ".tmp-"

# Known top-level sections and their JSON types (plan 4.3 plus what items 28-35 need). Unknown keys
# are kept (later items may add sections); `keys` is refused: credentials live in keys.json only.
SECTION_TYPES = {
    "settings": dict, "view": dict, "indicators": list, "watchlists": list,
    "activeWatchlist": (str, type(None)), "drawings": dict, "portfolio": dict, "alerts": list,
    "alertLog": list, "notes": dict, "theses": dict, "layouts": list, "updatedAt": (str, type(None)),
}


class StoreError(Exception):
    def __init__(self, status, code, detail=None, extra=None):
        super().__init__(detail or code)
        self.status, self.code, self.detail, self.extra = status, code, detail, extra or {}

    def body(self):
        d = {"error": self.code}
        if self.detail:
            d["detail"] = self.detail
        d.update(self.extra)
        return json.dumps(d).encode("utf-8")


def etag_of(data):
    """Strong validator of the stored bytes; "none" when there is no file."""
    if data is None:
        return NONE_ETAG
    return hashlib.sha256(data).hexdigest()[:24]


def quoted(tag):
    return f'"{tag}"'


def parse_etag(value):
    """'"abc"' / 'W/"abc"' / 'abc' -> 'abc'; None when absent or empty."""
    if value is None:
        return None
    v = value.strip()
    if v.startswith("W/"):
        v = v[2:]
    v = v.strip().strip('"').strip()
    return v or None


def atomic_write(path, data, mode=None, retries=10):
    """Write `data` to `path` so that a reader (or a crash) only ever sees the old or the new file:
    temp file in the same folder, flush + fsync, os.replace. On Windows os.replace fails while
    another process has the target open without delete sharing (antivirus, a reader): retry."""
    folder = os.path.dirname(path) or "."
    os.makedirs(folder, exist_ok=True)
    tmp = f"{path}{TMP_MARK}{os.getpid()}-{threading.get_ident()}"
    # security pass: outside Windows every file of the data folder is its owner's only (0600
    # unless `mode` says otherwise), and from its first byte: the temp file is CREATED with that
    # mode instead of being narrowed after the data was written (keys.json was readable by other
    # accounts for a moment). On Windows the folder's inherited access list applies.
    perm = 0o600 if mode is None else mode
    try:
        try:
            os.remove(tmp)                      # a leftover of a crashed write under the same name
        except OSError:
            pass
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), perm)
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        if os.name != "nt":
            os.chmod(tmp, perm)                 # the umask may have narrowed it further; make it exact
        for attempt in range(retries):
            try:
                os.replace(tmp, path)
                break
            except PermissionError:
                if attempt == retries - 1:
                    raise
                time.sleep(0.02 * (attempt + 1))
        if os.name != "nt":
            try:
                fd = os.open(folder, os.O_RDONLY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
            except OSError:
                pass
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


def remove_stale_temps(folder, older_than_s=3600, now=None):
    """Temp files a killed server left behind (the real file is intact). Only old ones: another
    server process on the same folder may be writing right now."""
    now = time.time() if now is None else now
    try:
        names = os.listdir(folder)
    except OSError:
        return 0
    n = 0
    for name in names:
        if TMP_MARK in name:
            p = os.path.join(folder, name)
            try:
                if now - os.path.getmtime(p) > older_than_s:
                    os.remove(p)
                    n += 1
            except OSError:
                pass
    return n


class FolderLock:
    """Exclusive lock on a data folder shared by every process that changes it (the server, item
    31's script): a one-byte lock on <dir>/userdata.lock, msvcrt on Windows, flock elsewhere. The
    OS drops it when the holder dies, so a killed process never leaves the folder locked. Waits up
    to `timeout` seconds, then raises StoreError 503 (the browser retries a 5xx later)."""

    def __init__(self, folder, timeout=LOCK_TIMEOUT_S):
        self.folder = folder
        self.path = os.path.join(folder, LOCK_FILE)
        self.timeout = timeout
        self.fd = None

    def _try(self, fd):
        if os.name == "nt":
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        else:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def __enter__(self):
        os.makedirs(self.folder, exist_ok=True)
        fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        deadline = time.monotonic() + self.timeout
        while True:
            try:
                self._try(fd)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    os.close(fd)
                    raise StoreError(503, "busy", "another program is changing the data folder; try again") from None
                time.sleep(0.02)
        self.fd = fd
        return self

    def __exit__(self, *exc):
        fd, self.fd = self.fd, None
        try:
            if os.name == "nt":
                os.lseek(fd, 0, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            pass
        finally:
            os.close(fd)
        return False


def read_json_file(path, tries=5):
    """A small JSON file another process replaces atomically: its object, or None when it is
    missing or does not parse. Windows refuses to open a file while os.replace swaps it in: tried
    again a few times."""
    for attempt in range(tries):
        try:
            with open(path, "rb") as f:
                data = f.read()
            break
        except FileNotFoundError:
            return None
        except PermissionError:
            if attempt == tries - 1:
                return None
            time.sleep(0.02 * (attempt + 1))
    try:
        obj = json.loads(data.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    return obj if isinstance(obj, dict) else None


def parse_json_object(body, what="body"):
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError:
        raise StoreError(400, "bad_request", f"{what} is not UTF-8") from None
    try:
        obj = json.loads(text)
    except ValueError as e:
        raise StoreError(400, "bad_request", f"{what} is not valid JSON ({str(e)[:80]})") from None
    except RecursionError:      # security pass: thousands of nested brackets
        raise StoreError(400, "bad_request", f"{what} is nested too deeply") from None
    if not isinstance(obj, dict):
        raise StoreError(400, "bad_request", f"{what} must be a JSON object")
    return obj


def validate_doc(obj):
    """None when `obj` is an acceptable schema-2 document, else the reason."""
    schema = obj.get("schema")
    if isinstance(schema, bool) or schema != SCHEMA:
        return f"schema must be {SCHEMA} (got {json.dumps(schema)[:20]})"
    if "keys" in obj:
        return "keys belong in the key store (PUT /api/keys/<provider>), not in userdata.json"
    for name, types in SECTION_TYPES.items():
        if name in obj and not isinstance(obj[name], types):
            return f"{name} has the wrong type"
    for sym, lst in (obj.get("drawings") or {}).items():
        if not isinstance(lst, list):
            return f"drawings[{sym[:24]!r}] must be a list"
    for wl in obj.get("watchlists") or []:
        if not isinstance(wl, dict) or not isinstance(wl.get("sections", []), list):
            return "each watchlist must be an object with a sections list"
    return None


def serialize(obj):
    """What is stored: indented (readable by people and by item 31's script), UTF-8."""
    try:
        return json.dumps(obj, ensure_ascii=False, indent=1).encode("utf-8")
    except UnicodeEncodeError:
        raise StoreError(400, "bad_request", "body contains characters that are not valid Unicode") from None


class UserDataStore:
    """userdata.json and its backups. All file access goes through one lock: Windows refuses to
    replace a file another thread is reading, and the If-Match check and the write must be one step.
    Every change also holds FolderLock, which orders this process against other processes."""

    def __init__(self, directory, clock=time.time):
        self.dir = os.path.abspath(directory)
        self.path = os.path.join(self.dir, FILE)
        self.backup_dir = os.path.join(self.dir, BACKUP_DIR)
        self.clock = clock
        self.lock = threading.Lock()
        remove_stale_temps(self.dir)
        remove_stale_temps(self.backup_dir)      # a backup is written the same way (atomic_write)

    def today(self):
        return time.strftime("%Y-%m-%d", time.localtime(self.clock()))

    # ---- reading ----
    def _read_locked(self):
        """(bytes | None, recovered backup name | None)."""
        try:
            with open(self.path, "rb") as f:
                data = f.read()
        except FileNotFoundError:
            return None, None
        try:
            obj = json.loads(data.decode("utf-8"))
            if not isinstance(obj, dict):
                raise ValueError("not an object")
        except (ValueError, UnicodeDecodeError):
            name = self._event_name_locked("unreadable")
            os.makedirs(self.backup_dir, exist_ok=True)
            os.replace(self.path, os.path.join(self.backup_dir, name))   # kept, never deleted
            return None, name
        return data, None

    def read(self):
        """(bytes | None, etag, recovered name | None)."""
        with self.lock:
            data, rec = self._read_locked()
        return data, etag_of(data), rec

    # ---- backups ----
    def _list_backups(self):
        try:
            return os.listdir(self.backup_dir)
        except OSError:
            return []

    def _event_name_locked(self, kind):
        day = self.today()
        n = 0
        for name in self._list_backups():
            m = EVENT_RE.match(name)
            if m and m.group(1) == kind and m.group(2) == day:
                n = max(n, int(m.group(3)))
        return f"{kind}-{day}-{n + 1}.json"

    def _events_of(self, kind):
        out = []
        for name in self._list_backups():
            m = EVENT_RE.match(name)
            if m and m.group(1) == kind:
                out.append(((m.group(2), int(m.group(3))), name))
        return [name for _, name in sorted(out)]

    def _save_event_locked(self, kind, data):
        """Store `data` as backups/<kind>-<date>-<n>.json. The same content as the newest backup of
        that kind is not stored twice (its name is returned)."""
        existing = self._events_of(kind)
        if existing:
            try:
                with open(os.path.join(self.backup_dir, existing[-1]), "rb") as f:
                    if f.read() == data:
                        return existing[-1]
            except OSError:
                pass
        name = self._event_name_locked(kind)
        atomic_write(os.path.join(self.backup_dir, name), data)
        for old in self._events_of(kind)[:-EVENT_KEEP]:
            try:
                os.remove(os.path.join(self.backup_dir, old))
            except OSError:
                pass
        return name

    def _daily_locked(self, current):
        """Before the first write of the day, keep the current file as backups/userdata-<date>.json."""
        name = f"userdata-{self.today()}.json"
        path = os.path.join(self.backup_dir, name)
        if os.path.exists(path):
            return None
        atomic_write(path, current)
        days = sorted(n for n in self._list_backups() if DAILY_RE.match(n))
        for old in days[:-DAILY_KEEP]:
            try:
                os.remove(os.path.join(self.backup_dir, old))
            except OSError:
                pass
        return name

    # ---- writing ----
    def write(self, body, if_match, backup_kind=None):
        """Replace userdata.json with `body` if `if_match` is the current etag. Returns the reply."""
        if if_match is None:
            raise StoreError(428, "precondition_required",
                             'send If-Match with the ETag you last read ("none" when there was no file)')
        if backup_kind is not None and backup_kind not in PUT_BACKUP_KINDS:
            raise StoreError(400, "bad_request", "X-CD-Backup: one of " + ", ".join(PUT_BACKUP_KINDS))
        obj = parse_json_object(body)
        why = validate_doc(obj)
        if why:
            raise StoreError(400, "bad_request", why)
        out = serialize(obj)
        with self.lock, FolderLock(self.dir):
            cur, _ = self._read_locked()
            tag = etag_of(cur)
            if if_match != tag:
                doc = json.loads(cur.decode("utf-8")) if cur is not None else None
                raise StoreError(412, "conflict", "the data changed since you read it",
                                 {"etag": tag, "doc": doc})
            return self._replace_locked(cur, out, obj, backup_kind)

    def _replace_locked(self, cur, out, obj, backup_kind):
        kept = None
        if cur is not None:
            if backup_kind:
                kept = self._save_event_locked(backup_kind, cur)
            self._daily_locked(cur)
        atomic_write(self.path, out)
        return {"ok": True, "etag": etag_of(out), "updatedAt": obj.get("updatedAt"),
                "bytes": len(out), "backup": kept}

    def update(self, fn, backup_kind=None, lock_timeout=LOCK_TIMEOUT_S):
        """Read-modify-write for a program other than the browser (item 31's script recording
        lastFiredAt). Under both locks: read the current document (None when there is no file),
        call fn(doc) and store what it returns (None leaves the file as it is). Every other writer,
        in any process, waits meanwhile, so fn must only apply the change (and must not call this
        store): do the slow part (quote requests) before calling update. The browser's next save
        then gets 412 and merges. `lock_timeout`: how long to wait for another process's lock
        before giving up (StoreError 503 "busy"; nothing written).
        Returns the write reply, or None when fn returned None."""
        if backup_kind is not None and backup_kind not in PUT_BACKUP_KINDS:
            raise StoreError(400, "bad_request", "backup kind: one of " + ", ".join(PUT_BACKUP_KINDS))
        with self.lock, FolderLock(self.dir, lock_timeout):
            cur, _ = self._read_locked()
            obj = fn(json.loads(cur.decode("utf-8")) if cur is not None else None)
            if obj is None:
                return None
            if not isinstance(obj, dict):
                raise StoreError(400, "bad_request", "the document must be a JSON object")
            why = validate_doc(obj)
            if why:
                raise StoreError(400, "bad_request", why)
            return self._replace_locked(cur, serialize(obj), obj, backup_kind)

    # ---- item 31: the alert heartbeat ----
    def note_heartbeat(self, body):
        """POST /api/userdata/alerts-heartbeat: body {tab: id, prices: bool}. Stores {at, pricesAt,
        tab} under FolderLock and answers {ok, at, pricesAt, checker: {lastRun, lastChecked} | null}."""
        obj = parse_json_object(body)
        tab, prices = obj.get("tab"), obj.get("prices")
        if not isinstance(tab, str) or not TAB_RE.match(tab):
            raise StoreError(400, "bad_request", "tab: 1-32 letters or digits")
        if not isinstance(prices, bool):
            raise StoreError(400, "bad_request", "prices: true or false")
        path = os.path.join(self.dir, HEARTBEAT_FILE)
        with self.lock, FolderLock(self.dir):
            now = int(round(self.clock() * 1000))
            kept = (read_json_file(path) or {}).get("pricesAt")
            if not isinstance(kept, int) or isinstance(kept, bool):
                kept = None
            hb = {"at": now, "pricesAt": now if prices else kept, "tab": tab}
            atomic_write(path, json.dumps(hb).encode("utf-8"))
        return {"ok": True, "at": hb["at"], "pricesAt": hb["pricesAt"], "checker": self._checker()}

    def checker_status(self):
        """GET /api/userdata/alerts-heartbeat (item 31 fix round 1): {ok, checker} for a tab that
        sends no heartbeat (another tab evaluates, or it has no enabled alert) but says where the
        alerts are checked. Reads one small file; stores nothing, so it is never taken for a tab
        that watches."""
        return {"ok": True, "checker": self._checker()}

    def _checker(self):
        """The background checker's last run from <data dir>/alert-check.json, or None."""
        ck = read_json_file(os.path.join(self.dir, CHECKER_FILE))
        num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
        if not isinstance(ck, dict) or not num(ck.get("lastRun")):
            return None
        return {"lastRun": ck["lastRun"], "lastChecked": ck.get("lastChecked") if num(ck.get("lastChecked")) else None}

    def save_backup(self, kind, body):
        if kind not in CLIENT_BACKUP_KINDS:
            raise StoreError(400, "bad_request", "kind: one of " + ", ".join(CLIENT_BACKUP_KINDS))
        obj = parse_json_object(body)
        if "keys" in obj:
            raise StoreError(400, "bad_request", "a backup sent by the browser must not contain keys")
        data = serialize(obj)
        with self.lock, FolderLock(self.dir):
            name = self._save_event_locked(kind, data)
        return {"ok": True, "name": name, "bytes": len(data)}

    def info(self):
        with self.lock:
            data, _ = self._read_locked()
            names = self._list_backups()
            backups = []
            for name in names:
                if not (DAILY_RE.match(name) or EVENT_RE.match(name)):
                    continue
                try:
                    st = os.stat(os.path.join(self.backup_dir, name))
                except OSError:
                    continue
                backups.append({"name": name, "bytes": st.st_size, "modified": int(st.st_mtime)})
        updated = None
        if data is not None:
            try:
                updated = json.loads(data.decode("utf-8")).get("updatedAt")
            except ValueError:
                pass
        backups.sort(key=lambda b: b["modified"], reverse=True)
        return {"dir": self.dir, "file": self.path, "exists": data is not None,
                "bytes": len(data) if data is not None else 0, "updatedAt": updated,
                "etag": etag_of(data), "backupDir": self.backup_dir, "backups": backups[:200],
                "backupCount": len(backups)}
