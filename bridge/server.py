#!/usr/bin/env python3
"""Optional authenticated local companion server for ApplyPilot.

Security controls:
- Binds strictly to 127.0.0.1
- Sends NO CORS headers (browser webpages cannot read responses)
- Requires X-Bridge-Token header (constant-time compare)
- Rejects unexpected Origin headers (only chrome-extension:// allowed)
- Enforces Content-Type: application/json on POST (blocks text/plain CSRF)
- Strict docKey allowlist (no path traversal)
- Thread-safe atomic writes to profile.json
"""

import hmac
import json
import os
import re
import secrets
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

HOST = "127.0.0.1"
PORT = int(os.environ.get("BRIDGE_PORT", "8765"))
DATA_DIR = Path(os.environ.get("BRIDGE_DATA_DIR", Path(__file__).parent / "data")).resolve()
ALLOWED_EXT_ID = os.environ.get("ALLOWED_EXTENSION_ID", "").strip()
BRIDGE_TOKEN = os.environ.get("BRIDGE_TOKEN", "").strip() or secrets.token_hex(24)

PROFILE_LOCK = threading.Lock()

ALLOWED_DOCS = {
    "resume_primary": "resume_primary.pdf",
    "resume_secondary": "resume_secondary.pdf",
    "cover_letter": "cover_letter.pdf",
    "transcript": "transcript.pdf",
}

SENSITIVE_RE = re.compile(
    r"\b(password|otp|cvv|card\s+number|ssn|passport|aadhaa?r|pan\s+number|bank|iban|terms|consent)\b",
    re.IGNORECASE,
)


def atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


class BridgeHandler(BaseHTTPRequestHandler):
    def _send_json(self, status: int, body: dict) -> None:
        raw = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _is_authorized(self) -> bool:
        origin = self.headers.get("Origin", "").strip()
        if origin:
            if ALLOWED_EXT_ID:
                if origin != f"chrome-extension://{ALLOWED_EXT_ID}":
                    return False
            elif not origin.startswith("chrome-extension://"):
                return False

        token = self.headers.get("X-Bridge-Token", "").strip()
        return bool(token) and hmac.compare_digest(token, BRIDGE_TOKEN)

    def do_GET(self) -> None:
        if not self._is_authorized():
            self._send_json(401, {"error": "Unauthorized"})
            return

        path = urlparse(self.path).path

        if path == "/health":
            self._send_json(200, {"ok": True})
            return

        if path == "/profile":
            profile_path = DATA_DIR / "profile.json"
            with PROFILE_LOCK:
                if not profile_path.is_file():
                    self._send_json(404, {"error": "profile.json not found in data dir"})
                    return
                try:
                    data = json.loads(profile_path.read_text(encoding="utf-8"))
                except Exception:
                    self._send_json(500, {"error": "Malformed profile.json"})
                    return
            self._send_json(200, data)
            return

        if path.startswith("/document/"):
            doc_key = path[len("/document/"):]
            filename = ALLOWED_DOCS.get(doc_key)
            if not filename:
                self._send_json(400, {"error": "Invalid document key"})
                return
            file_path = (DATA_DIR / filename).resolve()
            if file_path.parent != DATA_DIR or not file_path.is_file():
                self._send_json(404, {"error": "Document not found"})
                return
            blob = file_path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Length", str(len(blob)))
            self.send_header("X-Filename", filename)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(blob)
            return

        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        if not self._is_authorized():
            self._send_json(401, {"error": "Unauthorized"})
            return

        if urlparse(self.path).path != "/qa-cache":
            self._send_json(404, {"error": "Not found"})
            return

        content_type = self.headers.get("Content-Type", "").split(";")[0].strip().lower()
        if content_type != "application/json":
            self._send_json(415, {"error": "Content-Type must be application/json"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid Content-Length"})
            return

        if length <= 0 or length > 65536:
            self._send_json(413, {"error": "Invalid payload size"})
            return

        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            self._send_json(400, {"error": "Invalid JSON"})
            return

        question = str(body.get("question", "")).strip().lower()
        answer = str(body.get("answer", "")).strip()
        if not question or not answer or SENSITIVE_RE.search(question) or SENSITIVE_RE.search(answer):
            self._send_json(400, {"error": "Rejected empty or sensitive Q&A"})
            return

        profile_path = DATA_DIR / "profile.json"
        with PROFILE_LOCK:
            profile = json.loads(profile_path.read_text(encoding="utf-8")) if profile_path.is_file() else {}
            profile.setdefault("custom_qa_cache", {})[question] = answer
            atomic_write_json(profile_path, profile)
        self._send_json(200, {"ok": True})


if __name__ == "__main__":
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Bridge listening on http://{HOST}:{PORT}")
    print(f"Data dir:     {DATA_DIR}")
    print(f"Bridge token: {BRIDGE_TOKEN}")
    ThreadingHTTPServer((HOST, PORT), BridgeHandler).serve_forever()
