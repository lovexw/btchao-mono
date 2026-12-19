# /api/userdata* and /api/keys* (item 10; the key store from item 52). The handler applies
# state_change_allowed() (X-ChartDesk: 1, same origin) to EVERY request here, reads, writes and the
# export alike, then calls StoreRoutes.handle(). Nothing here goes through the upstream cache.
import json
import time

from .api import BadRequest, Query
from .keys import MAX_BODY as KEYS_MAX_BODY, SEND_BODY_MAX, KeyStore, valid_provider_id
from .storage import (BACKUP_MAX_BYTES, CLIENT_BACKUP_KINDS, MAX_BYTES, StoreError, UserDataStore,
                      parse_etag, quoted)

JSON_HEADERS = {"Cache-Control": "no-store"}


def _json(obj):
    return json.dumps(obj).encode("utf-8")


def body_limit(method, path):
    """Largest request body accepted for this method + path (0: none expected)."""
    if method == "PUT" and path == "/api/userdata":
        return MAX_BYTES
    if method == "POST" and path == "/api/userdata/backup":
        return BACKUP_MAX_BYTES
    if method == "POST" and path == "/api/userdata/alerts-heartbeat":
        return 512
    if method == "PUT" and path.startswith("/api/keys/"):
        return KEYS_MAX_BODY
    if method == "POST" and path == "/api/keys/telegram/send":       # item 52: alert delivery
        return SEND_BODY_MAX
    if method == "POST" and path.startswith("/api/keys/"):
        return 1024
    return 0


def is_store_path(path):
    return path in ("/api/userdata", "/api/keys") or path.startswith(("/api/userdata/", "/api/keys/"))


class StoreRoutes:
    def __init__(self, directory, client, clock=time.time, **key_kwargs):
        self.userdata = UserDataStore(directory, clock)
        self.keys = KeyStore(directory, client, clock, **key_kwargs)
        self.clock = clock

    @property
    def dir(self):
        return self.userdata.dir

    def handle(self, method, path, query, headers, body):
        """-> (status, body bytes, headers dict)."""
        try:
            return self._route(method, path, query, headers, body)
        except StoreError as e:
            return e.status, e.body(), dict(JSON_HEADERS)
        except BadRequest as e:
            return 400, _json({"error": "bad_request", "detail": str(e)}), dict(JSON_HEADERS)

    @staticmethod
    def _allow(allow):
        return 405, _json({"error": "method not allowed"}), {**JSON_HEADERS, "Allow": allow}

    def _route(self, method, path, query, headers, body):
        if path == "/api/userdata":
            if method == "GET":
                Query(query, set())
                return self._get(headers)
            if method == "PUT":
                Query(query, set())
                return self._put(headers, body)
            return self._allow("GET, PUT")
        if path == "/api/userdata/info":
            if method != "GET":
                return self._allow("GET")
            Query(query, set())
            return 200, _json(self.userdata.info()), dict(JSON_HEADERS)
        if path == "/api/userdata/export":
            if method != "GET":
                return self._allow("GET")
            return self._export(Query(query, {"keys"}).flag("keys"))
        if path == "/api/userdata/backup":
            if method != "POST":
                return self._allow("POST")
            kind = Query(query, {"kind"}).choice("kind", set(CLIENT_BACKUP_KINDS))
            return 200, _json(self.userdata.save_backup(kind, body)), dict(JSON_HEADERS)
        if path == "/api/userdata/alerts-heartbeat":         # item 31 (storage.py note_heartbeat)
            if method == "GET":                              # fix round 1: the checker's last run only
                Query(query, set())
                return 200, _json(self.userdata.checker_status()), dict(JSON_HEADERS)
            if method != "POST":
                return self._allow("GET, POST")
            Query(query, set())
            return 200, _json(self.userdata.note_heartbeat(body)), dict(JSON_HEADERS)
        if path == "/api/keys":
            if method != "GET":
                return self._allow("GET")
            Query(query, set())
            return 200, _json(self.keys.public()), dict(JSON_HEADERS)
        if path.startswith("/api/keys/"):
            rest = path[len("/api/keys/"):]
            pid, _, sub = rest.partition("/")
            if not valid_provider_id(pid):
                return 404, _json({"error": "unknown_route"}), dict(JSON_HEADERS)
            Query(query, set())
            if sub == "":
                if method == "PUT":
                    return 200, _json(self.keys.set(pid, body)), dict(JSON_HEADERS)
                if method == "DELETE":
                    return 200, _json(self.keys.delete(pid)), dict(JSON_HEADERS)
                return self._allow("PUT, DELETE")
            if sub == "test":
                if method != "POST":
                    return self._allow("POST")
                return 200, _json(self.keys.test(pid)), dict(JSON_HEADERS)
            if sub == "send" and pid == "telegram":         # item 52: one alert message
                if method != "POST":
                    return self._allow("POST")
                return 200, _json(self.keys.send(pid, body)), dict(JSON_HEADERS)
        return 404, _json({"error": "unknown_route"}), dict(JSON_HEADERS)

    def _get(self, headers):
        data, tag, recovered = self.userdata.read()
        h = {**JSON_HEADERS, "ETag": quoted(tag)}
        if recovered:
            h["X-CD-Recovered"] = recovered
        if parse_etag(headers.get("If-None-Match")) == tag:
            return 304, b"", h
        return 200, data if data is not None else b"{}", h

    def _put(self, headers, body):
        reply = self.userdata.write(body, parse_etag(headers.get("If-Match")),
                                    (headers.get("X-CD-Backup") or "").strip() or None)
        return 200, _json(reply), {**JSON_HEADERS, "ETag": quoted(reply["etag"])}

    def _export(self, include_keys):
        data, tag, _ = self.userdata.read()
        if data is None:
            raise StoreError(404, "no_data", "nothing has been saved yet")
        doc = json.loads(data.decode("utf-8"))
        if include_keys:
            doc["keys"] = self.keys.export()
        day = time.strftime("%Y-%m-%d", time.localtime(self.clock()))
        name = f"chartdesk-backup-{day}{'-with-keys' if include_keys else ''}.json"
        out = json.dumps(doc, ensure_ascii=False, indent=1).encode("utf-8")
        return 200, out, {**JSON_HEADERS, "ETag": quoted(tag),
                          "Content-Disposition": f'attachment; filename="{name}"'}
