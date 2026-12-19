# Is ChartDesk already running on a port? (plan item 11)
#
# Used by start-server.py, to explain a port it cannot listen on, and by launch/launch.py, to
# decide between starting a server and just opening the app. Stdlib only; it only ever talks to
# 127.0.0.1.
#
#   port_bindable(port)  can a server listen on 127.0.0.1:<port> right now? (bind test, instant)
#   probe(port)          ask GET /api/health there and sort the answer:
#                          ("chartdesk", health dict)  a ChartDesk server answered
#                          ("free", None)              nothing accepted a connection
#                          ("other", "what answered")  another program holds the port
#   bind_failure_message(port, err, probe_result)  the text start-server.py prints when it
#                        cannot listen, and whether it is a "port unavailable" case (exit 3)
#
# Windows takes about 2 s to report a refused connection to 127.0.0.1 (it retries the SYN), so
# probe() gives up on the connect itself after `connect_timeout` (a listener on this machine
# accepts within a millisecond) and reports "free". Callers that need an instant answer use
# port_bindable() first.
import errno
import http.client
import json
import os
import socket

from . import access

APP_NAME = "ChartDesk"           # /api/health carries "app": APP_NAME (server/api.py)
HOST = "127.0.0.1"
HEALTH_PATH = "/api/health"
EXIT_PORT_UNAVAILABLE = 3        # start-server.py's exit code when its port is taken or refused

_IN_USE = {errno.EADDRINUSE, 10048}          # 10048 = WSAEADDRINUSE
_REFUSED = {errno.EACCES, 10013}             # 10013 = WSAEACCES (reserved or excluded port range)


def app_url(port):
    """The address the app is opened at (same origin as server/guards.py server_origin)."""
    return f"http://{HOST}/" if port == 80 else f"http://{HOST}:{port}/"


def is_chartdesk_health(d):
    """True for a ChartDesk /api/health answer. Servers from items 8 to 10 (before the "app"
    field) are recognised by the fields only ChartDesk sends together."""
    if not isinstance(d, dict) or d.get("ok") is not True:
        return False
    if d.get("app") == APP_NAME:
        return True
    return all(k in d for k in ("version", "edition", "crumbState"))


def classify_answer(status, body):
    """(kind, info) for an HTTP answer to GET /api/health."""
    if status == 200:
        try:
            d = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            d = None
        if is_chartdesk_health(d):
            return "chartdesk", d
        return "other", "it answered /api/health, but not as ChartDesk"
    return "other", f"it answered HTTP {status} to /api/health"


def port_bindable(port, host=HOST):
    """True when a server could listen on host:port now: a bind test with the same socket
    options the ChartDesk server uses (exclusive on Windows, SO_REUSEADDR elsewhere). The test
    socket is closed at once and never listens."""
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            s.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        elif os.name != "nt":
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind((host, port))
        return True
    except OSError:
        return False
    finally:
        s.close()


def probe(port, timeout=2.0, connect_timeout=0.5, host=HOST):
    """Ask GET /api/health on host:port. See the module comment for the answers."""
    try:
        sock = socket.create_connection((host, port), timeout=connect_timeout)
    except OSError:                 # refused, or (Windows) still retrying a refused SYN
        return "free", None
    conn = http.client.HTTPConnection(host, port, timeout=timeout)
    try:
        sock.settimeout(timeout)
        conn.sock = sock
        conn.request("GET", HEALTH_PATH, headers={"Accept": "application/json",
                                                  "User-Agent": "ChartDesk-launcher"})
        r = conn.getresponse()
        return classify_answer(r.status, r.read(65536))
    except socket.timeout:
        return "other", f"it accepted a connection but did not answer within {timeout:g} s"
    except (http.client.HTTPException, OSError):
        return "other", "it did not answer with HTTP"
    finally:
        conn.close()


def _ask(port, method, path, headers, timeout, host=HOST):
    """One small request to the local server -> (status, dict or None); (None, None) when nothing
    usable answered."""
    conn = http.client.HTTPConnection(host, port, timeout=timeout)
    try:
        conn.request(method, path, headers={"Accept": "application/json",
                                            "User-Agent": "ChartDesk-launcher", **headers})
        r = conn.getresponse()
        body = r.read(65536)
        try:
            d = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            d = None
        return r.status, d if isinstance(d, dict) else None
    except (http.client.HTTPException, OSError):
        return None, None
    finally:
        conn.close()


def verify(port, token, timeout=2.0):
    """Security pass (server/access.py): True when the listener on the port proves it holds this
    data folder's access token: GET /api/health?nonce=<random> must answer the right "proof".
    A program that only claims to be ChartDesk cannot; nor can a copy using another data folder.
    The token itself is not sent."""
    if not token:
        return False
    nonce = access.new_nonce()
    status, d = _ask(port, "GET", f"{HEALTH_PATH}?nonce={nonce}", {}, timeout)
    return status == 200 and is_chartdesk_health(d) and access.proof_ok(token, nonce, d.get("proof"))


def request_ticket(port, token, timeout=2.0):
    """A single-use unlock ticket from a server already verified with verify(), or None."""
    status, d = _ask(port, "POST", access.TICKET_PATH,
                     {"X-ChartDesk": "1", access.HEADER: token, "Content-Length": "0"}, timeout)
    t = d.get("ticket") if status == 200 and d else None
    return t if isinstance(t, str) and t else None


def _code(err):
    return getattr(err, "winerror", None) or getattr(err, "errno", None)


def other_port(port):
    return port + 1 if port < 65535 else port - 1


def bind_failure_message(port, err, probe_result, command="python start-server.py"):
    """(text, unavailable) for an OSError raised while binding 127.0.0.1:<port>. `probe_result`
    is probe(port) taken after the failure. `unavailable` is True when the port is taken or not
    allowed (start-server.py exits with EXIT_PORT_UNAVAILABLE), False for any other error."""
    kind, info = probe_result if probe_result else ("free", None)
    code = _code(err)
    alt = other_port(port)
    if kind == "chartdesk":
        return (f"ChartDesk is already running on port {port}, so this second copy is not "
                f"needed. Open {app_url(port)} in your browser. To run another copy at the same "
                f"time, give it another port: {command} --port {alt}"), True
    if kind == "other" or code in _IN_USE:
        what = f" ({info})" if info else ""
        return (f"ChartDesk cannot start: port {port} is already in use by another "
                f"program{what}. Close that program, or start ChartDesk on another port: "
                f"{command} --port {alt}"), True
    if code in _REFUSED:
        return (f"ChartDesk cannot start: Windows does not let programs listen on port {port} "
                f"({err}). The port is probably reserved by the system. Start ChartDesk on "
                f"another port: {command} --port {alt}"), True
    return (f"ChartDesk could not listen on 127.0.0.1:{port} ({err}). Is another program using "
            f"that port? Start it with --port <other port>."), False
