# Item 53: the page sw.js shows when the local server cannot be reached (offline.html in the app
# folder). The worker caches it at install with the headers it was served with, so it is served
# here with its own Content-Security-Policy: the app's CSP forbids inline script, and this page
# must work with nothing else reachable, so its one inline script is allowed by its SHA-256 hash
# (computed from the file as served, so editing the page never needs a second change here).
# The browser hashes the script's text AFTER the HTML parser has turned every CR LF and lone CR
# into LF (HTML "preprocessing the input stream"), so the hash here is taken the same way: a copy
# of offline.html with CRLF line endings (a git checkout with core.autocrlf=true, an editor) would
# otherwise get a hash the browser never computes, and its only script would be blocked.
import base64
import hashlib
import re

OFFLINE_PATH = "/offline.html"
_SCRIPT = re.compile(rb"<script>(.*?)</script>", re.S)


def normalize_newlines(b):
    """CR LF and lone CR -> LF, as the HTML parser does before anything sees the text."""
    return b.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def script_hashes(html_bytes):
    """'sha256-...' for every <script> element without attributes, in order, over the text the
    browser hashes (newlines normalized)."""
    return ["'sha256-" + base64.b64encode(hashlib.sha256(normalize_newlines(s)).digest()).decode("ascii") + "'"
            for s in _SCRIPT.findall(html_bytes)]


def offline_csp(html_bytes):
    scripts = " ".join(script_hashes(html_bytes)) or "'none'"
    return ("default-src 'none'; "
            f"script-src {scripts}; "
            "style-src 'unsafe-inline'; img-src 'self' data:; "
            "connect-src 'self'; "          # Retry asks /api/health
            "base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
