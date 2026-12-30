#!/usr/bin/env python3
"""Optional authenticated local companion server for ApplyPilot.

Security controls:
- Binds strictly to 127.0.0.1; Host header must be 127.0.0.1/localhost (blocks DNS rebinding)
- Sends NO CORS headers and rejects OPTIONS with 403
- Requires X-Bridge-Token header (constant-time compare)
- Requires --extension-id (or ALLOWED_EXTENSION_ID) pinning before serving authenticated endpoints
- Rejects unexpected Origin headers (exact chrome-extension://<pinned_id> match only)
- Enforces Content-Type: application/json on POST (blocks text/plain CSRF) + size limit
- Strict docKey allowlist (no path traversal) + 8 MB cap + %PDF- signature validation
- Blocks sensitive, identity, consent, demographic, legal, and work-authorization keys from /qa-cache
- Thread-safe atomic writes to profile.json without leaking filesystem paths in errors
"""

import argparse
import hmac
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

DEFAULT_DATA_DIR = Path(os.environ.get("BRIDGE_DATA_DIR", Path(__file__).parent / "data")).resolve()
MAX_BODY = 20_000
MAX_DOC_BYTES = 8 * 1024 * 1024

ALLOWED_DOCS = {
    "resume_primary": ["resume_primary.pdf"],
    "resume_secondary": ["resume_secondary.pdf", "resume_alt.pdf"],
    "cover_letter": ["cover_letter.pdf"],
    "transcript": ["transcript.pdf"],
}

PROTECTED_RE = re.compile(
    r"\b(password|passwd|passcode|pin|otp|one[- ]?time|verification\s+code|2fa|mfa|security\s+code|captcha|"
    r"cvv|cvc|csc|card\s+number|credit\s+card|debit\s+card|iban|swift|routing\s+number|account\s+number|"
    r"ifsc|upi|atm\s+pin|mpin|tpin|ssn|social\s+security|passport|aadhaa?r|pan\s+number|pan\s+card|tax\s+id|"
    r"national\s+id|government\s+id|driver'?s?\s+licen[cs]e|voter\s+id|visa\s+number|national\s+insurance|"
    r"mynumber|rrn|i\s+agree|i\s+accept|i\s+consent|i\s+confirm|i\s+certify|i\s+declare|hereby|attest|"
    r"terms|conditions|privacy\s+policy|gdpr|data\s+processing|declaration|acknowledge|signature|sign\s+here|"
    r"truthful|accurate|code\s+of\s+conduct|background\s+check|drug\s+test|non[- ]?disclosure|nda|non[- ]?compete|"
    r"arbitration|opt[- ]?in|marketing|criminal|conviction|felony|misdemeanor|export\s+control|sanctions?|debarred|"
    r"conflict\s+of\s+interest|work\s+authori[sz]ation|authori[sz]ed\s+to\s+work|eligible\s+to\s+work|"
    r"right\s+to\s+work|legally\s+authori[sz]ed|work\s+permit|sponsorship|sponsor|visa|immigration|"
    r"residency\s+status|permanent\s+resident|green\s+card|first\s+name|middle\s+name|last\s+name|full\s+name|"
    r"given\s+name|family\s+name|surname|preferred\s+name|nickname|name|email|e-?mail|phone|mobile|"
    r"telephone|whatsapp|fax|skype|telegram|address|street|city|state|province|postal|zip|zipcode|pincode|"
    r"country|nationality|citizenship|date\s+of\s+birth|dob|birth|linkedin|github|portfolio|website|homepage|"
    r"orcid|google\s+scholar|university|institution|college|school|employer|company|salary|ctc|stipend|"
    r"compensation|bank|gender|sex|race|ethnic\w*|veteran|disability|disabled|religion|caste|"
    r"sexual\s+orientation|marital\s+status|pronouns?|indigenous|hispanic|latino|referee\w*|reference\w*|"
    r"recommender\w*|recommendation|emergency\s+contact|guardian|parent|father|mother|spouse|next\s+of\s+kin|nominator)\b",
    re.IGNORECASE,
)

SENSITIVE_VALUE_RE = re.compile(
    r"\b(password|passwd|otp|cvv|cvc|card\s+number|ssn|passport|aadhaa?r|pan\s+number|iban|atm\s+pin|upi\s+pin|"
    r"i\s+agree|i\s+consent|i\s+certify|i\s+declare)\b",
    re.IGNORECASE,
)

PROFILE_LOCK = threading.Lock()


class LocalBridgeServer(ThreadingHTTPServer):
    allow_reuse_address = True


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]+", " ", (text or "").lower())).strip()


def restrict_windows_token_acl(path: Path) -> bool:
    """Best-effort Windows ACL hardening via icacls. Never claims protection if it fails."""
    if os.name != "nt":
        return True
    principal = ""
    try:
        who = subprocess.run(["whoami"], capture_output=True, text=True, check=False, timeout=5)
        if who.returncode == 0 and who.stdout.strip():
            principal = who.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        principal = ""
    if not principal:
        user = (os.environ.get("USERNAME") or "").strip()
        domain = (os.environ.get("USERDOMAIN") or "").strip()
        principal = f"{domain}\\{user}" if domain and user else user
    if not principal:
        print(
            f"WARNING: Could not determine current Windows user; token file ACL at {path} was NOT restricted.",
            file=sys.stderr,
            flush=True,
        )
        return False
    try:
        res = subprocess.run(
            ["icacls", str(path), "/inheritance:r", "/grant:r", f"{principal}:(F)"],
            capture_output=True,
            text=True,
            check=False,
            timeout=10,
        )
        if res.returncode != 0:
            detail = (res.stderr or res.stdout or "").strip()
            print(
                f"WARNING: Failed to restrict Windows ACL on token file ({path}); "
                f"file permissions may be readable by other local accounts. Details: {detail or f'exit {res.returncode}'}",
                file=sys.stderr,
                flush=True,
            )
            return False
        return True
    except (OSError, subprocess.SubprocessError) as exc:
        print(
            f"WARNING: Failed to restrict Windows ACL on token file ({path}); "
            f"file permissions may be readable by other local accounts. Details: {exc}",
            file=sys.stderr,
            flush=True,
        )
        return False


def load_or_create_token(path: Path) -> str:
    if path.is_file():
        existing = path.read_text(encoding="utf-8").strip()
        if existing:
            return existing
    path.parent.mkdir(parents=True, exist_ok=True)
    token = secrets.token_urlsafe(32)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
    fd = os.open(path, flags, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(token + "\n")
    if os.name == "nt":
        restrict_windows_token_acl(path)
    return token


def atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), suffix=".tmp")
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except Exception:
        if tmp.exists():
            tmp.unlink()
        raise


def is_valid_pdf_bytes(blob: bytes) -> bool:
    if not blob or len(blob) < 12 or len(blob) > MAX_DOC_BYTES:
        return False
    if not blob.startswith(b"%PDF-"):
        return False
    head = blob[:2048]
    has_pdf_structure = bool(re.search(rb"\b\d+\s+\d+\s+obj\b", head) or b"xref" in head)
    return not (has_pdf_structure and b"%%EOF" not in blob[-1024:])


def load_profile_dict(profile_path: Path) -> dict:
    raw = json.loads(profile_path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise TypeError("Profile root must be a JSON object")
    return raw


def make_handler(cfg):
    class BridgeHandler(BaseHTTPRequestHandler):
        server_version = "ApplyPilotBridge/2.0"

        def log_message(self, fmt, *args):
            if cfg.verbose:
                super().log_message(fmt, *args)

        def _send_bytes(self, status: int, body: bytes, content_type: str, extra: dict | None = None) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _send_json(self, status: int, body: dict) -> None:
            self._send_bytes(status, json.dumps(body).encode("utf-8"), "application/json; charset=utf-8")

        def _is_authorized(self) -> bool:
            host = (self.headers.get("Host") or "").split(":")[0].lower()
            if host not in ("127.0.0.1", "localhost"):
                self._send_json(403, {"error": "Invalid Host header"})
                return False

            if not cfg.extension_id:
                self._send_json(403, {"error": "extension_id not configured; restart bridge with --extension-id <id>"})
                return False

            origin = self.headers.get("Origin")
            if origin is not None:
                origin = origin.strip()
                if origin != f"chrome-extension://{cfg.extension_id}":
                    self._send_json(403, {"error": "Forbidden Origin"})
                    return False

            token = (self.headers.get("X-Bridge-Token") or "").strip()
            if not token or not hmac.compare_digest(token.encode("utf-8"), cfg.token.encode("utf-8")):
                self._send_json(401, {"error": "Unauthorized"})
                return False
            return True

        def do_OPTIONS(self) -> None:
            self._send_json(403, {"error": "CORS not allowed"})

        def do_GET(self) -> None:
            if not self._is_authorized():
                return

            path = urlparse(self.path).path

            if path == "/health":
                self._send_json(200, {"ok": True})
                return

            if path == "/profile":
                with PROFILE_LOCK:
                    if not cfg.profile.is_file():
                        self._send_json(404, {"error": "profile.json not found"})
                        return
                    try:
                        data = load_profile_dict(cfg.profile)
                    except (OSError, ValueError, TypeError):
                        self._send_json(500, {"error": "Malformed profile.json"})
                        return
                self._send_json(200, data)
                return

            m = re.fullmatch(r"/document/([a-z_]+)", path)
            if m and m.group(1) in ALLOWED_DOCS:
                candidates = ALLOWED_DOCS[m.group(1)]
                for filename in candidates:
                    try:
                        file_path = (cfg.docs_dir / filename).resolve()
                    except OSError:
                        continue
                    if file_path.parent != cfg.docs_dir or not file_path.is_file():
                        continue
                    try:
                        size = file_path.stat().st_size
                        if size > MAX_DOC_BYTES:
                            self._send_json(413, {"error": "Document exceeds 8 MB limit"})
                            return
                        blob = file_path.read_bytes()
                    except OSError:
                        self._send_json(500, {"error": "Cannot read document"})
                        return
                    if not is_valid_pdf_bytes(blob):
                        self._send_json(415, {"error": "Document is not a valid or complete PDF"})
                        return
                    self._send_bytes(200, blob, "application/pdf", {"X-Filename": filename})
                    return
                self._send_json(404, {"error": "Document not found"})
                return

            if path.startswith("/document/"):
                self._send_json(404, {"error": "Document not found"})
                return

            self._send_json(404, {"error": "Not found"})

        def do_POST(self) -> None:
            if not self._is_authorized():
                return

            if urlparse(self.path).path != "/qa-cache":
                self._send_json(404, {"error": "Not found"})
                return

            content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if content_type != "application/json":
                self._send_json(415, {"error": "Content-Type must be application/json"})
                return

            try:
                length = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                self._send_json(400, {"error": "Invalid Content-Length"})
                return

            if length <= 0 or length > MAX_BODY:
                self._send_json(413, {"error": "Invalid payload size"})
                return

            try:
                raw_body = self.rfile.read(length)
                if len(raw_body) != length:
                    raise ValueError("Truncated body")
                body = json.loads(raw_body.decode("utf-8"))
                if not isinstance(body, dict):
                    raise TypeError("Body must be JSON object")
                question = normalize_text(str(body["question"]))
                answer = str(body["answer"]).strip()
            except (OSError, ValueError, TypeError, KeyError, UnicodeDecodeError):
                self._send_json(400, {"error": "Invalid JSON body"})
                return

            if (
                not question
                or len(question) < 3
                or len(question) > 160
                or not answer
                or len(answer) > 4000
                or PROTECTED_RE.search(question)
                or SENSITIVE_VALUE_RE.search(answer)
            ):
                self._send_json(422, {"error": "Rejected empty or protected Q&A"})
                return

            raw_scope = body.get("scopeKey")
            if not isinstance(raw_scope, str) or not raw_scope.strip():
                self._send_json(400, {"error": "scopeKey is required"})
                return
            scope_key = raw_scope.strip().lower()
            if not re.fullmatch(r"[a-z0-9.-]+\|[a-z0-9._~%-]*(?::[a-z0-9._~%-]+)?", scope_key) or scope_key == "__legacy__":
                self._send_json(422, {"error": "Invalid scopeKey"})
                return

            with PROFILE_LOCK:
                if cfg.profile.is_file():
                    try:
                        profile = load_profile_dict(cfg.profile)
                    except (OSError, ValueError, TypeError):
                        self._send_json(500, {"error": "Malformed profile.json"})
                        return
                else:
                    profile = {}
                cache = profile.get("custom_qa_cache")
                if not isinstance(cache, dict):
                    cache = {}
                bucket = cache.get(scope_key)
                if not isinstance(bucket, dict):
                    bucket = {}
                bucket[question] = {"answer": answer, "savedAt": int(time.time() * 1000)}
                cache[scope_key] = bucket
                profile["custom_qa_cache"] = cache
                try:
                    atomic_write_json(cfg.profile, profile)
                except OSError:
                    self._send_json(500, {"error": "Failed to persist profile.json"})
                    return
            self._send_json(200, {"ok": True})

    return BridgeHandler


def parse_args():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--profile", type=Path, default=None, help="Path to profile.json (defaults to <docs-dir>/profile.json)")
    ap.add_argument("--docs-dir", type=Path, default=DEFAULT_DATA_DIR, help="Directory with profile.json and <doc_key>.pdf")
    ap.add_argument("--port", type=int, default=int(os.environ.get("BRIDGE_PORT", "8765")))
    ap.add_argument("--token-file", type=Path, default=None, help="Path to persist the bridge token")
    ap.add_argument("--extension-id", default=os.environ.get("ALLOWED_EXTENSION_ID", "").strip().lower(), help="Pinned Chrome extension ID (required to serve API endpoints)")
    ap.add_argument("--verbose", action="store_true")
    cfg = ap.parse_args()

    cfg.extension_id = cfg.extension_id.strip().lower()
    if cfg.extension_id and not re.fullmatch(r"[a-z0-9-]+", cfg.extension_id):
        ap.error("--extension-id must contain only lowercase alphanumeric characters or hyphens")

    cfg.docs_dir = cfg.docs_dir.expanduser().resolve()
    cfg.profile = (cfg.profile or (cfg.docs_dir / "profile.json")).expanduser().resolve()

    env_token = os.environ.get("BRIDGE_TOKEN", "").strip()
    if env_token:
        cfg.token = env_token
    else:
        token_path = (cfg.token_file or (cfg.docs_dir / ".bridge_token")).expanduser()
        cfg.token = load_or_create_token(token_path)
    return cfg


def main() -> None:
    cfg = parse_args()
    cfg.docs_dir.mkdir(parents=True, exist_ok=True)
    srv = LocalBridgeServer(("127.0.0.1", cfg.port), make_handler(cfg))
    actual_port = srv.server_address[1]
    print(f"Bridge listening on http://127.0.0.1:{actual_port}", flush=True)
    print(f"Profile path: {cfg.profile}", flush=True)
    print(f"Docs dir:     {cfg.docs_dir}", flush=True)
    print(f"Bridge token: {cfg.token}", flush=True)
    if cfg.extension_id:
        print(f"Pinned extension ID: {cfg.extension_id}", flush=True)
    else:
        print(
            "WARNING: --extension-id is not configured. All authenticated endpoints will return HTTP 403.\n"
            "Setup: open chrome://extensions, copy ApplyPilot's ID, and restart with:\n"
            f"  python bridge/server.py --extension-id <your_extension_id> --port {actual_port}",
            flush=True,
        )
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
