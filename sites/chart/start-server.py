# ChartDesk local server, v2 (plan item 8): serves the app and its Yahoo Finance data.
#   GET /api/<route>?...     JSON routes: strict validation, in-memory cache, Yahoo cookie+crumb
#                            (server/api.py). Answers carry X-CD-Cache: hit|miss|stale, X-CD-Age,
#                            X-CD-Clock (how far this PC's clock is off, s).
#   GET /api/health          {ok, version, edition, http, crumb, crumbState, cacheEntries,
#                            lastUpstreamMs, ...}; the first call starts the crumb in the background
#   GET /yahoo/<path+query>  uncached passthrough to query1.finance.yahoo.com, kept as the client's
#                            fallback for chart/spark/search (item 6 allowlist, GET only)
#   /api/userdata, /api/keys the user's data and keys on disk (item 10, server/store_routes.py):
#                            userdata.json (+ backups/) and keys.json in the data folder; every
#                            request needs the header X-ChartDesk: 1 from the same origin
#   /api/desktop-shortcut    item 53 (server/desktop.py): GET status, POST create, DELETE remove the
#                            ChartDesk shortcut on the Desktop / in the Start menu; same header rule
#   POST /api/shutdown       final audit STOP: the app's "Stop ChartDesk" (same header rule): answers,
#                            then the server stops; one line in the output (server.log for the
#                            launcher's hidden server), exit code 0
#   /offline.html, /sw.js    item 53: the page the service worker shows while this server is down
#   anything else            the app's static files (no directory listings)
# HTTP/1.1 keep-alive to the browser; one pooled, cookie-keeping session to Yahoo.
#
# Run:  python start-server.py [--port N] [--userdata DIR] [--verbose] [--http auto|requests|urllib]
#   --userdata  the data folder (default: userdata/ next to this file). Created on the first save.
#               Tests and throwaway instances pass a scratch folder.
#   --verbose   one line per upstream call: route, status, ms, cache result (never the crumb)
#   --http      upstream client; default from env CHARTDESK_HTTP, else auto (requests when
#               importable, the stdlib urllib client otherwise)
# Test-only switch (an environment variable, so no web page can reach it):
#   CHARTDESK_TEST_CRUMB=invalid   acquire a real cookie+crumb, then send a crumb Yahoo refuses:
#                                  crumb routes go through refresh+retry and then answer 503
#   CHARTDESK_TEST_CRUMB=fail      every crumb acquisition fails without contacting Yahoo
# Test-only flag: --allow-test-dirs (item 53) makes the desktop-shortcut routes write only into the
# target_dir folder each request names, and refuse requests without one.
# Edition: <app folder>/edition.txt containing "guest" (written by item 52's build) makes
# /api/health report edition "guest"; without it the edition is "owner".
#
# On start it prints the app's address. When the port is taken it says by what (ChartDesk
# itself or another program, from server/probe.py) and exits with code 3 (item 11).
# One-click start without a console: launch/ChartDesk.vbs (launch/README.txt).
#
# The request guards from item 6 live in server/guards.py, unchanged, and are re-exported here.
import argparse
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from server import VERSION  # noqa: E402
from server.guards import (  # noqa: E402,F401  (re-exported for tests and later items)
    APP_CSP, CANONICAL_HOST, MAX_SEGMENT, MOVE_SCRIPT, PRIVATE_DIRS, YAHOO_EXACT,
    YAHOO_SYMBOL_DIRS, allowed_hosts, canonical_url, classify_host, cross_site_blocked,
    localhost_move_page, private_segments, server_origin, state_change_allowed,
    static_file_allowed, static_path_allowed, wants_move_page, yahoo_path_allowed)
from server.upstream import (  # noqa: E402,F401
    UA, CrumbManager, CrumbUnavailable, RequestsClient, UpstreamError, UrllibClient,
    make_client, valid_crumb)
from server.cache import TTLCache  # noqa: E402,F401
from server.api import (  # noqa: E402,F401
    COOKIE_URL, EDITION_FILE, FRED_BASE, ROUTES, App, read_edition)
from server.api import YAHOO_BASE as UPSTREAM  # noqa: E402,F401
from server.handler import ChartDeskServer, Handler, make_server  # noqa: E402,F401
from server.access import CONSOLE_TICKET_TTL_S, TICKET_PREFIX  # noqa: E402
from server.probe import EXIT_PORT_UNAVAILABLE, app_url, bind_failure_message, probe  # noqa: E402

PORT = 8086
TEST_CRUMB_MODES = ("invalid", "fail")
DEFAULT_USERDATA = os.path.join(HERE, "userdata")


def build(port=PORT, root=HERE, http_kind=None, verbose=False, test_crumb=None, userdata=None,
          **app_kwargs):
    """A ready-to-serve ChartDeskServer (not started). Tests pass upstream bases in app_kwargs.
    `userdata`: the data folder; None = no storage routes (only main() defaults it to
    DEFAULT_USERDATA, so a test can never reach the real folder by forgetting it)."""
    client = make_client(http_kind or os.environ.get("CHARTDESK_HTTP") or "auto")
    app = App(client, root=root, verbose=verbose, test_crumb=test_crumb,
              userdata_dir=os.path.abspath(userdata) if userdata else None, **app_kwargs)
    return make_server(app, port=port, root=root)


def main(argv=None):
    ap = argparse.ArgumentParser(description="ChartDesk local server (serves the app on 127.0.0.1)")
    ap.add_argument("--port", type=int, default=PORT, help=f"port to listen on (default {PORT})")
    ap.add_argument("--userdata", metavar="DIR", default=DEFAULT_USERDATA,
                    help="data folder for userdata.json, backups/ and keys.json "
                         "(default: userdata/ next to start-server.py; created on the first save)")
    ap.add_argument("--verbose", action="store_true",
                    help="print one line per upstream call (route, status, ms, cache result)")
    ap.add_argument("--http", choices=("auto", "requests", "urllib"), default=None,
                    help="upstream HTTP client (default: env CHARTDESK_HTTP, else auto)")
    ap.add_argument("--allow-test-dirs", action="store_true",
                    help="TESTS ONLY: the desktop-shortcut routes write only into a target_dir folder "
                         "each request names (and refuse requests without one), never the real "
                         "Desktop or Start menu")
    args = ap.parse_args(argv)
    test = (os.environ.get("CHARTDESK_TEST_CRUMB") or "").strip().lower() or None
    if test is not None and test not in TEST_CRUMB_MODES:
        sys.exit(f"CHARTDESK_TEST_CRUMB must be one of: {', '.join(TEST_CRUMB_MODES)}")
    if os.path.exists(args.userdata) and not os.path.isdir(args.userdata):
        sys.exit(f"ChartDesk: --userdata {args.userdata} is a file, not a folder")
    try:
        httpd = build(args.port, HERE, args.http, args.verbose, test, userdata=args.userdata,
                      allow_test_dirs=args.allow_test_dirs)
    except (ValueError, ImportError) as e:
        sys.exit(f"ChartDesk: {e}")
    except OSError as e:
        if e.filename is not None:              # a file-system error, not the socket's bind
            sys.exit(f"ChartDesk: {e}")
        # what holds the port: ChartDesk itself or another program (it is listening, so the
        # connection is accepted at once; see server/probe.py)
        text, unavailable = bind_failure_message(args.port, e, probe(args.port, connect_timeout=1.0))
        print(text, file=sys.stderr, flush=True)
        sys.exit(EXIT_PORT_UNAVAILABLE if unavailable else 1)
    print(f"ChartDesk running at {app_url(args.port)}  "
          f"(server {VERSION}, edition {httpd.app.edition}, HTTP client {httpd.app.client.name})",
          flush=True)
    print(f"Data folder: {httpd.app.store.dir}", flush=True)
    if sys.stdout is not None and sys.stdout.isatty():
        # security pass (server/access.py): a browser must be unlocked once for this data folder.
        # On a terminal only (never into a log file): an address with a single-use ticket.
        if httpd.app.token is not None:
            ticket = httpd.app.tickets.issue(CONSOLE_TICKET_TTL_S)
            print(f"First time in this browser? Open this address instead, within "
                  f"{CONSOLE_TICKET_TTL_S // 60} minutes (it works once and unlocks the browser):\n"
                  f"  {app_url(args.port)}{TICKET_PREFIX}{ticket}", flush=True)
        print("Open the address above in a browser. To stop the server, press Ctrl+C here or use "
              "Stop ChartDesk in the app (Settings > About).", flush=True)
    if test:
        print(f"TEST MODE: CHARTDESK_TEST_CRUMB={test}; crumb routes will answer 503", flush=True)
    if args.allow_test_dirs:
        print("TEST MODE: --allow-test-dirs; desktop shortcuts go only into the target_dir a "
              "request names", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    if httpd.stopped_from_app:          # final audit STOP: POST /api/shutdown; the process ends with 0
        print(f"ChartDesk stopped from the app (Stop ChartDesk) at {time.strftime('%Y-%m-%d %H:%M:%S')}.",
              flush=True)


if __name__ == "__main__":
    main()
