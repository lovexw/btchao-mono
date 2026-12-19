# Access token (security pass, 2026-12-05). The guards in server/guards.py keep other WEB SITES
# away from the private routes; they do nothing against another PROGRAM or another user account
# on this computer, which can send any header it likes to 127.0.0.1. So every private route
# (/api/userdata*, /api/keys*, /api/desktop-shortcut, /api/shutdown) also needs a secret only
# this copy's data folder holds:
#
#   <data folder>/access-token   one random token per data folder, created owner-only (0600)
#                                the first time a server or the launcher uses the folder
#   X-ChartDesk-Token: <token>   the header every private request must carry (401 "locked" else)
#
# How a browser gets it, without the token ever being put in a URL or a command line:
#   1. the launcher (which can read the file) proves the listener really is this copy's server:
#      GET /api/health?nonce=<hex> answers "proof": HMAC-SHA256(token, nonce). A program that
#      merely answers "I am ChartDesk" on the port cannot compute it (health_proof).
#   2. the launcher asks POST /api/access/ticket (with the token) for a ticket: random, single
#      use, short lived (Tickets), and opens the app at ...#cd-ticket=<ticket>.
#   3. the page (js/access.js) trades the ticket at POST /api/access/unlock for the token and
#      keeps it in this browser's storage for 127.0.0.1:<port>; later visits need no ticket.
# start-server.py run by hand prints such an address itself (a longer-lived ticket, on a
# terminal only, never into a log file).
#
# A server started without a data folder (tests) has no token and skips the check.
import hashlib
import hmac
import os
import re
import secrets
import threading
import time

TOKEN_FILE = "access-token"
HEADER = "X-ChartDesk-Token"
TICKET_PREFIX = "#cd-ticket="
TICKET_PATH = "/api/access/ticket"
UNLOCK_PATH = "/api/access/unlock"
MAX_BODY = 256
TICKET_TTL_S = 120              # a launcher's ticket: the browser uses it within moments
CONSOLE_TICKET_TTL_S = 600      # the one start-server.py prints on a terminal
MAX_TICKETS = 32

_TOKEN = re.compile(r"[A-Za-z0-9_-]{32,128}")
_NONCE = re.compile(r"[0-9a-f]{32,64}")
LOCKED_DETAIL = ("this browser is not unlocked for this copy of ChartDesk yet. Close this tab and "
                 "start ChartDesk the usual way (its Start file or its shortcut): it opens unlocked.")


def is_access_path(path):
    return path in (TICKET_PATH, UNLOCK_PATH)


def token_path(directory):
    return os.path.join(directory, TOKEN_FILE)


def private_dir(directory):
    """Create the data folder if needed; outside Windows keep it to its owner (0700). On Windows
    the folder inherits its parent's access list (a user's profile is already private)."""
    os.makedirs(directory, exist_ok=True)
    if os.name != "nt":
        try:
            os.chmod(directory, 0o700)
        except OSError:
            pass


def read_token(directory):
    """The data folder's token, or None when there is none (or the file is not a token)."""
    try:
        with open(token_path(directory), "r", encoding="ascii") as f:
            text = f.read(512).strip()
    except (OSError, UnicodeDecodeError):
        return None
    return text if _TOKEN.fullmatch(text) else None


def load_or_create(directory):
    """The data folder's token; made on first use. The file is created owner-only from its first
    byte (O_EXCL + 0600), so no other account can read it even for a moment. Two processes
    starting together agree: the one that loses the O_EXCL race reads the winner's token."""
    private_dir(directory)
    path = token_path(directory)
    for _ in range(5):
        have = read_token(directory)
        if have:
            return have
        token = secrets.token_urlsafe(32)
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            # another process is writing it right now, or the file is damaged
            time.sleep(0.05)
            if read_token(directory):
                continue
            try:
                os.remove(path)
            except OSError:
                pass
            continue
        with os.fdopen(fd, "w", encoding="ascii") as f:
            f.write(token + "\n")
            f.flush()
            os.fsync(f.fileno())
        return token
    raise OSError(f"cannot create {path}")


def token_ok(headers, token):
    """True when the request carries the token (always True for a server without one)."""
    if token is None:
        return True
    got = headers.get(HEADER)
    if not got:
        return False
    return hmac.compare_digest(got.strip().encode("utf-8", "replace"), token.encode("ascii"))


def new_nonce():
    return secrets.token_hex(16)


def valid_nonce(s):
    return isinstance(s, str) and bool(_NONCE.fullmatch(s))


def health_proof(token, nonce):
    """What /api/health?nonce=<nonce> answers as "proof": only a holder of the token can."""
    return hmac.new(token.encode("ascii"), ("chartdesk-health:" + nonce).encode("ascii"),
                    hashlib.sha256).hexdigest()


def proof_ok(token, nonce, proof):
    return isinstance(proof, str) and hmac.compare_digest(proof, health_proof(token, nonce))


class Tickets:
    """Single-use, short-lived tickets a page trades for the token (see the module comment)."""

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._lock = threading.Lock()
        self._live = {}                         # ticket -> expiry

    def issue(self, ttl=TICKET_TTL_S):
        now = self._clock()
        with self._lock:
            for t in [t for t, exp in self._live.items() if exp <= now]:
                del self._live[t]
            while len(self._live) >= MAX_TICKETS:           # oldest out
                del self._live[min(self._live, key=self._live.get)]
            ticket = secrets.token_urlsafe(24)
            self._live[ticket] = now + ttl
        return ticket

    def redeem(self, ticket):
        """True once for a live ticket; it is gone afterwards either way."""
        if not isinstance(ticket, str) or not ticket:
            return False
        now = self._clock()
        with self._lock:
            hit = None
            for t in self._live:
                if hmac.compare_digest(t.encode("ascii"), ticket.encode("utf-8", "replace")):
                    hit = t
            if hit is None:
                return False
            exp = self._live.pop(hit)
        return exp > now
