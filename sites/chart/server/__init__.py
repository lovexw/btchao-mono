"""ChartDesk local server, version 2 (plan item 8). Entry point: start-server.py.

Modules:
  guards    item 6 request guards (Host, cross-site, static paths, CSP, localhost carry-over)
  upstream  the HTTP client to Yahoo (requests.Session when importable, urllib otherwise) and
            the cookie + crumb manager
  cache     in-memory TTL cache with in-flight de-duplication and stale-on-error
  api       /api/* routes: parameter validation, upstream URL, TTL, response reduction, health
  handler   the HTTP/1.1 request handler and the threading server
  probe     is ChartDesk already running on a port? (start-server.py's port-taken message and
            launch/launch.py, item 11)
  desktop   /api/desktop-shortcut: the desktop / Start-menu shortcut to the launcher (item 53)
  offline   the Content-Security-Policy of offline.html, the service worker's page (item 53)
"""

VERSION = "2.1.0"
