# HTTP layer: HTTP/1.1 with keep-alive (every response carries Content-Length, including
# redirects, errors, the localhost carry-over page, 304s and HEAD answers), item 6's guards in
# front of everything, /api/* and /yahoo/ handed to server.api.App, static files otherwise
# (no directory listings).
# Final audit, part STOP: POST /api/shutdown (the app's "Stop ChartDesk") answers, then stops the
# server: ChartDeskServer.stop_from_app / server_close below.
import datetime
import email.utils
import functools
import http.server
import json
import os
import re
import socket
import socketserver
import sys
import threading
import time
import traceback
import urllib.parse

from . import access
from .guards import (APP_CSP, DATA_CSP, FRAME_OPTIONS, canonical_url, classify_host, cross_site_blocked,
                     localhost_move_page, state_change_allowed, static_file_allowed,
                     static_path_allowed, wants_move_page, yahoo_path_allowed)
from .store_routes import body_limit, is_store_path
from .desktop import MAX_BODY as DESKTOP_MAX_BODY, is_desktop_path
from .offline import OFFLINE_PATH, offline_csp

JSON_CT = "application/json; charset=utf-8"
_ROUTE = re.compile(r"[a-z]{1,20}")
LINGER_S = 2.0                         # a closing connection waits at most this long for the client's close
LINGER_BYTES = 32 * 1024 * 1024        # and drops at most this much of what the client still sends
SHUTDOWN_PATH = "/api/shutdown"        # final audit STOP: POST stops this server ("Stop ChartDesk" in the app)
CLOSE_WAIT_S = 2.0                     # server_close waits at most this long for the handler threads
STOPPING_BODY = b'{"error": "stopping", "detail": "ChartDesk was stopped from the app"}'


def is_shutdown_path(path):
    return path == SHUTDOWN_PATH


def linger(sock, seconds=LINGER_S, max_bytes=LINGER_BYTES, clock=time.monotonic):
    """After the server's half-close: read and drop what the client still sends until it closes
    its side (recv answers b""), for at most `seconds` and `max_bytes`. Returns the bytes dropped."""
    deadline = clock() + seconds
    got = 0
    try:
        while got < max_bytes:
            left = deadline - clock()
            if left <= 0:
                break
            sock.settimeout(left)
            chunk = sock.recv(65536)
            if not chunk:
                break
            got += len(chunk)
    except OSError:                    # a timeout, or the client reset the connection
        pass
    return got


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"      # keep-alive: module loads and polls reuse connections
    timeout = 60                       # an idle kept-alive connection is closed after a minute

    # Pin the types the app depends on. On Windows, mimetypes reads the registry,
    # which can map .js to text/plain; browsers refuse to run ES modules served
    # with a non-JavaScript type.
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".ico": "image/x-icon",                       # item 11 (the shortcut icon, item 53)
        ".webmanifest": "application/manifest+json",  # item 11 (install as an app)
    }

    def guess_type(self, path):
        ext = os.path.splitext(str(path))[1].lower()
        if ext in self.extensions_map:
            return self.extensions_map[ext]
        return super().guess_type(path)

    @property
    def app(self):
        return self.server.app

    # ---- request guards (item 6, unchanged) --------------------------------------------------
    @property
    def port(self):
        return self.server.server_address[1]  # the port actually bound, not the default

    def handle_one_request(self):
        """One request of the connection. Between two of them a kept-alive connection is idle:
        ChartDeskServer.server_close half-closes idle connections at once and lets a busy one finish
        its answer (final audit STOP)."""
        try:
            super().handle_one_request()
        finally:
            note = getattr(self.server, "note_busy", None)
            if note is not None:
                note(self.connection, False)
        if getattr(self.server, "stopping", False):
            self.close_connection = True        # stopping: no next request on this connection

    def parse_request(self):
        """Runs before every method handler (including unsupported methods)."""
        note = getattr(self.server, "note_busy", None)
        if note is not None:
            note(self.connection, True)         # a request line arrived (final audit STOP)
        if not super().parse_request():
            return False
        kind = classify_host(self.headers.get("Host"), self.port)
        if kind == "ok":
            if getattr(self.server, "stopping", False):
                # final audit STOP: stopped from the app; nothing more is served while it winds down
                self.close_connection = True
                self.drop_unread_body()
                self.send_bytes(503, STOPPING_BODY, JSON_CT, {"Cache-Control": "no-store", "Connection": "close"})
                return False
            return True
        self.close_connection = True
        if kind == "redirect":
            if wants_move_page(self.command, self.path, self.headers):
                body, csp = localhost_move_page(self.port, self.path)
                self.send_bytes(200, body, "text/html; charset=utf-8", {
                    "Content-Security-Policy": csp, "Referrer-Policy": "origin",
                    "Cache-Control": "no-store"})
            else:
                # no-store: the browser must not remember the redirect for this host:port
                self.send_bytes(301, b"", "text/plain; charset=utf-8", {
                    "Location": canonical_url(self.port, self.path),
                    "Cache-Control": "no-store"})
        else:
            self.send_bytes(403, b"Forbidden host\n", "text/plain; charset=utf-8")
        return False

    def send_bytes(self, status, body, ctype, headers=None):
        try:
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError):
            self.close_connection = True  # client gave up; nothing to do

    def send_json_error(self, status, message, headers=None):
        self.send_bytes(status, json.dumps({"error": message}).encode("utf-8"),
                        "application/json; charset=utf-8", headers)

    def not_found(self):
        self.send_bytes(404, b"File not found\n", "text/plain; charset=utf-8")

    # A failed request line is answered before self.path exists: these must not raise.
    def is_proxy_path(self):
        return getattr(self, "path", "").startswith("/yahoo/")

    def is_api_path(self):
        return getattr(self, "path", "").startswith("/api/")

    def is_data_path(self):
        return self.is_proxy_path() or self.is_api_path()

    # ---- methods -------------------------------------------------------------------------
    def do_GET(self):
        if self.is_proxy_path():
            rest = self.path[len("/yahoo/"):]
            if cross_site_blocked(self.headers, self.port):
                return self.send_json_error(403, "cross-site request refused")
            if not yahoo_path_allowed(rest):
                return self.send_json_error(403, "path not allowed")
            return self.proxy(rest)
        if self.is_api_path():
            if cross_site_blocked(self.headers, self.port):
                return self.send_json_error(403, "cross-site request refused")
            if is_store_path(urllib.parse.urlsplit(self.path).path):
                return self.store_request()
            if is_desktop_path(urllib.parse.urlsplit(self.path).path):
                return self.desktop_request()
            if is_shutdown_path(urllib.parse.urlsplit(self.path).path):
                return self.shutdown_request_route()    # guarded, then 405 (POST only)
            if access.is_access_path(urllib.parse.urlsplit(self.path).path):
                return self.access_request()            # guarded, then 405 (POST only)
            return self.api_get()
        f = self.send_head()
        if f:
            try:
                self.copyfile(f, self.wfile)
            except (ConnectionError, TimeoutError):
                self.close_connection = True
            finally:
                f.close()

    def do_HEAD(self):
        if self.is_api_path() and is_store_path(urllib.parse.urlsplit(self.path).path):
            return self.store_request()         # guarded, then 405 with the route's own Allow
        if self.is_api_path() and is_desktop_path(urllib.parse.urlsplit(self.path).path):
            return self.desktop_request()
        if self.is_api_path() and is_shutdown_path(urllib.parse.urlsplit(self.path).path):
            return self.shutdown_request_route()
        if self.is_api_path() and access.is_access_path(urllib.parse.urlsplit(self.path).path):
            return self.access_request()
        if self.is_data_path():
            return self.method_not_allowed()
        super().do_HEAD()

    def method_not_allowed(self):
        # Allow lists what this resource supports: /yahoo/ and /api/ are GET only (HEAD is
        # refused too), static files also answer HEAD.
        if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
            self.close_connection = True    # the body is never read: it must not become the next request
        allow = "GET" if self.is_data_path() else "GET, HEAD"
        self.send_json_error(405, "method not allowed", {"Allow": allow})

    def other_method(self):
        """PUT/POST/DELETE/PATCH/OPTIONS: only the user-data and key routes (item 10), the
        desktop-shortcut route (item 53) and POST /api/shutdown (final audit STOP) accept any of
        them, always behind state_change_allowed(); everything else is 405."""
        if self.is_api_path() and is_store_path(urllib.parse.urlsplit(self.path).path):
            return self.store_request()
        if self.is_api_path() and is_desktop_path(urllib.parse.urlsplit(self.path).path):
            return self.desktop_request()
        if self.is_api_path() and is_shutdown_path(urllib.parse.urlsplit(self.path).path):
            return self.shutdown_request_route()
        if self.is_api_path() and access.is_access_path(urllib.parse.urlsplit(self.path).path):
            return self.access_request()
        return self.method_not_allowed()

    def locked(self):
        """Security pass (server/access.py): True, after answering 401, when a private route is
        asked without this data folder's token. Called after state_change_allowed()."""
        if access.token_ok(self.headers, getattr(self.app, "token", None)):
            return False
        self.drop_unread_body()
        self.send_bytes(401, json.dumps({"error": "locked", "detail": access.LOCKED_DETAIL}).encode("utf-8"),
                        JSON_CT, {"Cache-Control": "no-store"})
        return True

    # ---- /api/access/* (security pass) ----------------------------------------------------------
    def access_request(self):
        """POST /api/access/ticket (token needed) and POST /api/access/unlock (a ticket for the
        token). The write guard first (X-ChartDesk: 1, same origin), so no other site reaches them."""
        parts = urllib.parse.urlsplit(self.path)
        no_store = {"Cache-Control": "no-store"}
        if not state_change_allowed(self.headers, self.port):
            self.drop_unread_body()
            return self.send_json_error(403, "refused: only the ChartDesk page may use this route "
                                             "(header X-ChartDesk: 1, same origin)", no_store)
        if parts.query:
            self.drop_unread_body()
            return self.send_bytes(400, b'{"error": "bad_request", "detail": "no parameters"}', JSON_CT, no_store)
        body = self.read_body(access.MAX_BODY if self.command == "POST" else 0, parts.path)
        if body is None:
            return
        status, out, headers = self.app.handle_access(self.command, parts.path, body, self.headers)
        self.send_bytes(status, out, JSON_CT, {**no_store, **headers})

    do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = other_method

    # ---- /api/userdata* and /api/keys* (item 10) ----------------------------------------------
    def store_request(self):
        parts = urllib.parse.urlsplit(self.path)
        if not state_change_allowed(self.headers, self.port):
            self.drop_unread_body()
            return self.send_json_error(403, "refused: only the ChartDesk page may use this route "
                                             "(header X-ChartDesk: 1, same origin)",
                                        {"Cache-Control": "no-store"})
        if self.locked():
            return
        body = self.read_body(body_limit(self.command, parts.path), parts.path)
        if body is None:
            return                              # answered (411/413/400) or the client went away
        try:
            status, out, headers = self.app.handle_store(self.command, parts.path, parts.query,
                                                         self.headers, body)
        except Exception:  # noqa: BLE001 - answer, never drop the connection silently
            traceback.print_exc(file=sys.stderr)
            status, out, headers = 500, b'{"error": "internal_error"}', {}
        if status == 304:
            # no Content-Length: RFC 9110 8.6 allows only the 200's length there; a 304 has no body
            try:
                self.send_response(304)
                for k, v in headers.items():
                    self.send_header(k, v)
                self.end_headers()
            except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError):
                self.close_connection = True
            return
        self.send_bytes(status, out, JSON_CT, {"Cache-Control": "no-store", **headers})

    # ---- /api/desktop-shortcut (item 53) -------------------------------------------------------
    def desktop_request(self):
        """Same guard as the store routes (X-ChartDesk: 1, same origin) for every method, reads
        included: the answer names folders in the user's profile, and POST/DELETE write there."""
        parts = urllib.parse.urlsplit(self.path)
        if not state_change_allowed(self.headers, self.port):
            self.drop_unread_body()
            return self.send_json_error(403, "refused: only the ChartDesk page may use this route "
                                             "(header X-ChartDesk: 1, same origin)",
                                        {"Cache-Control": "no-store"})
        if self.locked():
            return
        limit = DESKTOP_MAX_BODY if self.command in ("POST", "DELETE") else 0
        body = self.read_body(limit, parts.path)
        if body is None:
            return
        try:
            status, out, headers = self.app.handle_desktop(self.command, parts.path, parts.query,
                                                           body, self.port)
        except Exception:  # noqa: BLE001 - answer, never drop the connection silently
            traceback.print_exc(file=sys.stderr)
            status, out, headers = 500, b'{"error": "internal_error"}', {}
        self.send_bytes(status, out, JSON_CT, {"Cache-Control": "no-store", **headers})

    # ---- POST /api/shutdown (final audit STOP) --------------------------------------------------
    def shutdown_request_route(self):
        """The app's "Stop ChartDesk". The guard of every write (X-ChartDesk: 1, same origin) for
        every method, so no other site and no plain link can reach it; then POST only (405), no
        query (400), no body (413). It answers first ({ok, stopping, platform, edition}: what the
        page needs to say how to start ChartDesk again on this computer; Connection: close), and
        the server stops once that answer's connection is closed (ChartDeskServer.stop_from_app).
        From the answer on, every other request gets 503 "stopping"."""
        parts = urllib.parse.urlsplit(self.path)
        no_store = {"Cache-Control": "no-store"}
        if not state_change_allowed(self.headers, self.port):
            self.drop_unread_body()
            return self.send_json_error(403, "refused: only the ChartDesk page may stop the server "
                                             "(header X-ChartDesk: 1, same origin)", no_store)
        if self.locked():
            return
        if self.command != "POST":
            self.drop_unread_body()
            return self.send_json_error(405, "method not allowed", {"Allow": "POST", **no_store})
        if parts.query:
            self.drop_unread_body()
            return self.send_bytes(400, b'{"error": "bad_request", "detail": "/api/shutdown takes no parameters"}',
                                   JSON_CT, no_store)
        body = self.read_body(0, parts.path)
        if body is None:
            return                              # answered (411/413/400) or the client went away
        out = json.dumps(self.app.stop_info()).encode("utf-8")
        stop = getattr(self.server, "stop_from_app", None)
        if stop is not None:
            stop(self.connection)
        self.close_connection = True
        self.send_bytes(200, out, JSON_CT, {"Connection": "close", **no_store})

    def drop_unread_body(self):
        if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
            self.close_connection = True    # never read: it must not become the next request

    def read_body(self, limit, path):
        """The request body (b"" when none), or None after answering 411/413/400. A body larger
        than `limit` is refused before it is read, and the connection is closed."""
        if self.headers.get("Transfer-Encoding"):
            self.close_connection = True
            self.send_json_error(411, "send Content-Length (chunked bodies are not accepted)")
            return None
        cl = self.headers.get("Content-Length")
        if cl is None:
            if self.command == "PUT" or path == "/api/userdata/backup":
                self.send_json_error(411, "Content-Length is required")
                return None
            return b""
        try:
            n = int(cl)
            if n < 0:
                raise ValueError
        except ValueError:
            self.close_connection = True
            self.send_json_error(400, "bad Content-Length")
            return None
        if n == 0:
            return b""
        if n > limit:
            self.close_connection = True
            self.send_bytes(413, json.dumps({"error": "too_large", "detail": f"at most {limit} bytes"}
                                            ).encode("utf-8"), JSON_CT, {"Cache-Control": "no-store"})
            return None
        try:
            data = self.rfile.read(n)
        except (OSError, ValueError):
            self.close_connection = True
            return None
        if len(data) != n:
            self.close_connection = True
            return None
        return data

    def proxy(self, rest):
        status, body = self.app.passthrough(rest)
        self.send_bytes(status, body, JSON_CT, {"Cache-Control": "no-store",
                                                "X-CD-Cache": "miss", "X-CD-Age": "0"})

    def api_get(self):
        parts = urllib.parse.urlsplit(self.path)
        route = parts.path[len("/api/"):]
        if not _ROUTE.fullmatch(route):
            return self.send_bytes(404, b'{"error": "unknown_route"}', JSON_CT, {"Cache-Control": "no-store"})
        try:
            if route == "fred":
                allowed = (state_change_allowed(self.headers, self.port)
                           and access.token_ok(self.headers, self.app.token))
                status, body, headers = self.app.handle(route, parts.query, allow_fred_key=allowed)
            else:
                status, body, headers = self.app.handle(route, parts.query)
        except Exception:  # noqa: BLE001 - answer, never drop the connection silently
            traceback.print_exc(file=sys.stderr)
            status, body, headers = 500, b'{"error": "internal_error"}', {}
        self.send_bytes(status, body, JSON_CT, {"Cache-Control": "no-store", **headers})

    # ---- static files ----------------------------------------------------------------------
    def in_data_folder(self, fs_path):
        """True when the file lies in the data folder (--userdata). The default userdata/ is
        already private by name; this covers a folder given another name inside the app root."""
        store = getattr(self.app, "store", None)
        if store is None:
            return False
        # On macOS normcase is a no-op even on case-insensitive volumes. Compare
        # directory identity so aliases and Unicode spellings follow the filesystem.
        data = os.path.realpath(store.dir)
        real = os.path.realpath(fs_path)
        if real == data or real.startswith(data.rstrip(os.sep) + os.sep):
            return True
        try:
            target = os.stat(data)
        except FileNotFoundError:
            return False
        except OSError:
            return True
        while real:
            try:
                if os.path.samestat(target, os.stat(real)):
                    return True
            except FileNotFoundError:
                pass
            except OSError:
                return True
            parent = os.path.dirname(real)
            if parent == real:
                break
            real = parent
        return False

    def public_file(self, path):
        return static_file_allowed(path, self.directory) and not self.in_data_folder(path)

    def send_head(self):
        path = self.translate_path(self.path)
        if not static_path_allowed(self.path) or not self.public_file(path):
            self.not_found()
            return None
        if os.path.isdir(path):
            parts = urllib.parse.urlsplit(self.path)
            if not parts.path.endswith("/"):
                self.send_bytes(301, b"", "text/plain; charset=utf-8", {
                    "Location": urllib.parse.urlunsplit(("", "", parts.path + "/", parts.query, ""))})
                return None
            index = os.path.join(path, "index.html")
            if not self.public_file(index) or not os.path.isfile(index):
                self.not_found()            # no directory listings
                return None
            path = index
        if path.endswith(("/", os.sep)):
            self.not_found()
            return None
        try:
            f = open(path, "rb")
        except OSError:
            self.not_found()
            return None
        try:
            fs = os.fstat(f.fileno())
            # item 53: the offline page (cached by sw.js, shown while the server is down) has its
            # own CSP that allows exactly its inline script, by hash; on a 304 too, because a 304's
            # headers replace the stored response's headers
            page_csp = None
            if urllib.parse.urlsplit(self.path).path == OFFLINE_PATH:
                page_csp = offline_csp(f.read())
                f.seek(0)
            if self.not_modified_since(fs.st_mtime):
                # no body; Content-Length is the 200's (RFC 9110 8.6) so keep-alive framing is explicit
                self.send_response(304)
                self.send_header("Content-Length", str(fs.st_size))
                self.send_header("Last-Modified", self.date_time_string(fs.st_mtime))
                if page_csp:
                    self.send_header("Content-Security-Policy", page_csp)
                self.end_headers()
                f.close()
                return None
            self.send_response(200)
            self.send_header("Content-Type", self.guess_type(path))
            self.send_header("Content-Length", str(fs.st_size))
            self.send_header("Last-Modified", self.date_time_string(fs.st_mtime))
            if page_csp:
                self.send_header("Content-Security-Policy", page_csp)
            self.end_headers()
            return f
        except BaseException:
            f.close()
            raise

    def not_modified_since(self, mtime):
        ims = self.headers.get("If-Modified-Since")
        if not ims or "If-None-Match" in self.headers:
            return False
        try:
            when = email.utils.parsedate_to_datetime(ims)
        except (TypeError, IndexError, OverflowError, ValueError):
            return False
        if when.tzinfo is None:
            when = when.replace(tzinfo=datetime.timezone.utc)
        if when.tzinfo is not datetime.timezone.utc:
            return False
        last = datetime.datetime.fromtimestamp(mtime, datetime.timezone.utc).replace(microsecond=0)
        return last <= when

    # ---- headers on every response -----------------------------------------------------------
    def send_response(self, *args, **kwargs):
        self._sent_headers = set()
        super().send_response(*args, **kwargs)

    def send_header(self, keyword, value):
        getattr(self, "_sent_headers", set()).add(keyword.lower())
        super().send_header(keyword, value)

    def end_headers(self):
        sent = getattr(self, "_sent_headers", set())
        defaults = [("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "same-origin"),
                    ("X-Frame-Options", FRAME_OPTIONS)]             # security pass: never framed
        if not self.is_data_path():
            # Never let the browser cache the app shell while iterating.
            defaults += [("Cache-Control", "no-cache"), ("Content-Security-Policy", APP_CSP)]
        else:
            defaults += [("Content-Security-Policy", DATA_CSP)]     # security pass: JSON answers
        for k, v in defaults:
            if k.lower() not in sent:
                self.send_header(k, v)
        super().end_headers()

    def log_message(self, fmt, *args):
        pass  # keep the console quiet (--verbose logs upstream calls, see server.api)


class ChartDeskServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    # Several tabs can reconnect together on startup. Older Python versions
    # accept just five pending connections before the OS can refuse the rest.
    request_queue_size = max(64, http.server.ThreadingHTTPServer.request_queue_size)
    # On Windows SO_REUSEADDR lets a second server bind the same port and steal connections.
    allow_reuse_address = os.name != "nt"

    def __init__(self, address, handler, app):
        self.app = app
        # final audit STOP: POST /api/shutdown was answered (stop_from_app): every new request gets 503
        self.stopping = False
        self.stopped_from_app = False
        self._stop_conn = None
        self._open = {}                    # connection -> busy (a request is being answered): server_close
        self._open_lock = threading.Lock()
        self._close_lock = threading.Lock()
        self._closed = False
        super().__init__(address, handler)

    def note_busy(self, conn, busy):
        """Handler: a request line arrived on `conn` (busy) / its answer is out (idle, waiting for the
        next request of a kept-alive connection)."""
        with self._open_lock:
            if conn in self._open:
                self._open[conn] = busy

    def process_request_thread(self, request, client_address):
        with self._open_lock:
            self._open[request] = False
        try:
            super().process_request_thread(request, client_address)
        finally:
            with self._open_lock:
                self._open.pop(request, None)
                last = request is self._stop_conn
            if last:
                # the answer to POST /api/shutdown is out and its connection closed: end the serve
                # loop and close (another thread: shutdown() waits for serve_forever to return)
                threading.Thread(target=self._stop, name="chartdesk-stop", daemon=True).start()

    def stop_from_app(self, conn):
        """Final audit STOP: POST /api/shutdown is being answered on `conn`. From now on every new
        request gets 503 (Handler.parse_request); once that connection is closed (the answer
        flushed, the client's close seen or LINGER_S passed), serve_forever ends and the server
        closes. start-server.py then prints one line and exits with code 0. False when a stop was
        already asked for."""
        with self._open_lock:
            if self.stopping:
                return False
            self.stopping = self.stopped_from_app = True
            self._stop_conn = conn
        return True

    def _stop(self):
        self.shutdown()                    # serve_forever returns (within its 0.5 s poll)
        self.server_close()

    def server_close(self):
        """Final audit STOP. Close the listening socket (the port is free from here); then, for at
        most CLOSE_WAIT_S: half-close each connection that is idle (a kept-alive browser connection
        waiting for its next request: the browser sees the end and closes its side, which ends its
        handler thread, instead of that thread waiting up to Handler.timeout), let a request being
        answered finish (its connection closes after it: `stopping`), and return once no connection
        is left; at the deadline, half-close the rest. Handler threads are daemon threads, so one
        still running never keeps the process alive. Safe to call twice (the stop's own thread and
        start-server.py both do); a second call waits for the first to finish."""
        with self._close_lock:
            if self._closed:
                return
            self._closed = True
            self.stopping = True
            socketserver.TCPServer.server_close(self)
            ended = set()
            deadline = time.monotonic() + CLOSE_WAIT_S
            while True:
                last = time.monotonic() >= deadline
                with self._open_lock:
                    if not self._open:
                        break
                    todo = [c for c, busy in self._open.items() if c not in ended and (last or not busy)]
                for c in todo:
                    ended.add(c)
                    try:
                        c.shutdown(socket.SHUT_WR)
                    except OSError:
                        pass
                if last:
                    break
                time.sleep(0.02)
            super().server_close()          # ThreadingMixIn: joins only non-daemon threads (none here)

    def server_bind(self):
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        socketserver.TCPServer.server_bind(self)     # not HTTPServer's: its getfqdn() can stall
        self.server_name, self.server_port = self.server_address[:2]

    def shutdown_request(self, request):
        """Close a connection as RFC 9112 9.6 asks: half-close (the answer is sent, then FIN), then
        read and drop what the client still sends until it closes too (`linger`). Closing a socket
        whose receive queue still holds request bytes (the body of a PUT refused with 403, 405 or
        413 before it was read) makes Windows send a reset instead, and the client then loses the
        answer it had not read yet (ConnectionAbortedError, WinError 10053)."""
        try:
            request.shutdown(socket.SHUT_WR)
        except OSError:
            pass
        else:
            linger(request)
        self.close_request(request)

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionError, TimeoutError)):
            return          # a browser dropped a connection (reload, aborted fetch): routine
        if self.stopping and isinstance(exc, OSError):
            return          # final audit STOP: a connection server_close half-closed under its handler
        sys.stderr.write("ChartDesk: error while handling a request:\n")
        traceback.print_exc(file=sys.stderr)


def make_server(app, port=8086, root=None, host="127.0.0.1"):
    """Bind 127.0.0.1:<port> (0 = any free port) serving `root` with `app` behind /api/."""
    handler = functools.partial(Handler, directory=root or os.getcwd())
    return ChartDeskServer((host, port), handler, app)
