import concurrent.futures
import http.client
import json
import pathlib
import re
import subprocess
import sys
import tempfile
import time

root = pathlib.Path(__file__).resolve().parent.parent
tmp = pathlib.Path(tempfile.mkdtemp())
docs = tmp / "docs"
docs.mkdir()
profile_path = tmp / "profile.json"
profile_path.write_text(json.dumps({"personal": {"full_name": "Test User"}}), encoding="utf-8")
(docs / "resume_primary.pdf").write_bytes(b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n")
(docs / "resume_secondary.pdf").write_bytes(b"NOT_A_PDF_FILE")
(docs / "cover_letter.pdf").write_bytes(b"%PDF-1.4 " + b"A" * (8 * 1024 * 1024 + 32))
(docs / "transcript.pdf").write_bytes(b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n")
token_path = tmp / "token"
token_path.write_text("secret-token\n", encoding="utf-8")

def start_bridge(ext_id=None):
    cmd = [
        sys.executable,
        str(root / "bridge" / "server.py"),
        "--profile", str(profile_path),
        "--docs-dir", str(docs),
        "--token-file", str(token_path),
        "--port", "0",
    ]
    if ext_id:
        cmd.extend(["--extension-id", ext_id])
    p = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    deadline = time.time() + 5.0
    found_port = None
    while time.time() < deadline:
        if p.poll() is not None:
            raise RuntimeError(f"Bridge exited early ({p.returncode}): {p.stderr.read()}")
        line = p.stdout.readline()
        m = re.search(r"http://127\.0\.0\.1:(\d+)", line or "")
        if m:
            found_port = int(m.group(1))
            break
    if not found_port:
        p.terminate()
        raise RuntimeError("Bridge did not print listening port in time")
    return p, found_port


# 1. Verify unpinned bridge (no --extension-id) refuses token-authenticated endpoints with 403
unpinned_proc, unpinned_port = start_bridge(ext_id=None)
try:
    conn = http.client.HTTPConnection("127.0.0.1", unpinned_port, timeout=2)
    conn.request("GET", "/health", headers={"X-Bridge-Token": "secret-token", "Origin": "chrome-extension://abcdefghijklmnopabcdefghijklmnop"})
    unpinned_resp = conn.getresponse()
    unpinned_body = json.loads(unpinned_resp.read().decode("utf-8"))
    conn.close()
    assert unpinned_resp.status == 403, f"Expected 403 when extension_id unset, got {unpinned_resp.status}"
    assert "extension_id" in unpinned_body.get("error", "")
finally:
    unpinned_proc.terminate()
    unpinned_proc.wait(timeout=3)

# 2. Pinned bridge test suite
PINNED_EXT_ID = "abcdefghijklmnopabcdefghijklmnop"
proc, port = start_bridge(ext_id=PINNED_EXT_ID)


def call(path, method="GET", headers=None, body=None, host_header=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    hdrs = dict(headers or {})
    if host_header is not None:
        hdrs["Host"] = host_header
    conn.request(method, path, body=body, headers=hdrs)
    resp = conn.getresponse()
    data = resp.read()
    resp_headers = dict(resp.getheaders())
    conn.close()
    return resp.status, data, resp_headers


ok_hdr = {"X-Bridge-Token": "secret-token"}

try:
    # Auth, Origin, Host, OPTIONS
    assert call("/health")[0] == 401
    assert call("/health", headers={"X-Bridge-Token": "wrong"})[0] == 401
    assert call("/health", headers=ok_hdr)[0] == 200
    assert call("/health", headers={"X-IAF-Token": "secret-token"})[0] == 401
    assert call("/health", headers={**ok_hdr, "Origin": "https://evil.example"})[0] == 403
    assert call("/health", headers={**ok_hdr, "Origin": "chrome-extension://otherotherotherotherotherotherot"})[0] == 403
    assert call("/health", headers={**ok_hdr, "Origin": f"chrome-extension://{PINNED_EXT_ID}"})[0] == 200
    assert call("/health", headers=ok_hdr, host_header="evil.example")[0] == 403
    assert call("/health", method="OPTIONS", headers=ok_hdr)[0] == 403

    # Profile retrieval
    status, body, _ = call("/profile", headers=ok_hdr)
    assert status == 200
    assert json.loads(body)["personal"]["full_name"] == "Test User"

    # Document retrieval, traversal, size cap, and PDF signature check
    status, pdf, hdrs = call("/document/resume_primary", headers=ok_hdr)
    assert status == 200 and pdf.startswith(b"%PDF")
    assert hdrs.get("X-Filename") == "resume_primary.pdf"
    assert call("/document/resume_secondary", headers=ok_hdr)[0] == 415
    assert call("/document/transcript", headers=ok_hdr)[0] == 415
    assert call("/document/cover_letter", headers=ok_hdr)[0] == 413
    assert call("/document/..%2fprofile", headers=ok_hdr)[0] == 404
    assert call("/document/other", headers=ok_hdr)[0] == 404

    # POST /qa-cache validation & protected keys
    def post(payload, ct="application/json"):
        return call("/qa-cache", "POST", {**ok_hdr, "Content-Type": ct}, payload)

    assert post(b'{"question":"How did you hear?","answer":"Friend"}', "text/plain")[0] == 415
    assert post(b"not-json")[0] == 400
    assert post(b"x" * 25000)[0] == 413
    for bad_q in [
        "Mobile number",
        "Gender",
        "UPI PIN",
        "Are you legally authorized to work?",
        "Will you require visa sponsorship?",
        "I agree to the terms",
        "Have you ever been convicted of a felony?",
        "Referee Email",
    ]:
        payload = json.dumps({"question": bad_q, "answer": "Test"}).encode("utf-8")
        assert post(payload)[0] == 422, f"Expected 422 for {bad_q}"

    # Unscoped POST /qa-cache must be rejected with 400
    assert post(b'{"question":"How did you hear?","answer":"Friend"}')[0] == 400
    assert post(b'{"scopeKey":"","question":"How did you hear?","answer":"Friend"}')[0] == 400

    # Concurrent scoped Q&A writes must not corrupt profile.json or lose updates
    def write_q(idx):
        payload = json.dumps({
            "scopeKey": "boards.greenhouse.io|embed:acme",
            "question": f"Open question {idx}",
            "answer": f"Answer {idx}"
        }).encode("utf-8")
        return post(payload)[0]

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        statuses = list(pool.map(write_q, range(12)))
    assert all(s == 200 for s in statuses)

    saved = json.loads(profile_path.read_text(encoding="utf-8"))
    assert "how did you hear" not in saved["custom_qa_cache"]
    for i in range(12):
        assert saved["custom_qa_cache"]["boards.greenhouse.io|embed:acme"][f"open question {i}"]["answer"] == f"Answer {i}"

    # Scoped Q&A writes & invalid scopeKey rejection
    assert post(json.dumps({"scopeKey": "__legacy__", "question": "Open q", "answer": "Val"}).encode("utf-8"))[0] == 422
    assert post(json.dumps({"scopeKey": "boards.greenhouse.io|anthropic", "question": "Open q", "answer": "Campus"}).encode("utf-8"))[0] == 200
    saved_scoped = json.loads(profile_path.read_text(encoding="utf-8"))
    assert saved_scoped["custom_qa_cache"]["boards.greenhouse.io|anthropic"]["open q"]["answer"] == "Campus"

    # Malformed profile.json should return generic 500 without leaking filesystem path
    profile_path.write_text("{corrupt", encoding="utf-8")
    st_bad, body_bad, _ = call("/profile", headers=ok_hdr)
    assert st_bad == 500
    assert str(tmp) not in body_bad.decode("utf-8", errors="ignore")

    # Test Windows token ACL helper: real call on Windows + simulated failure warning
    import contextlib
    import io
    import unittest.mock as mock
    sys.path.insert(0, str(root / "bridge"))
    import server as bridge_server
    acl_token_path = tmp / "acl_token_test"
    bridge_server.load_or_create_token(acl_token_path)
    assert acl_token_path.is_file() and acl_token_path.read_text(encoding="utf-8").strip()

    with mock.patch.object(bridge_server.os, "name", "nt"), \
         mock.patch.object(bridge_server.subprocess, "run") as mock_run:
        mock_run.side_effect = [
            subprocess.CompletedProcess(["whoami"], 0, stdout="TESTHOST\\alice\n", stderr=""),
            subprocess.CompletedProcess(["icacls"], 1, stdout="", stderr="Access is denied"),
        ]
        err_buf = io.StringIO()
        with contextlib.redirect_stderr(err_buf):
            ok = bridge_server.restrict_windows_token_acl(acl_token_path)
        assert ok is False
        assert "WARNING" in err_buf.getvalue()
        assert "NOT restricted" in err_buf.getvalue() or "Failed to restrict Windows ACL" in err_buf.getvalue()
        icacls_call = mock_run.call_args_list[1][0][0]
        assert icacls_call[0] == "icacls"
        assert "/inheritance:r" in icacls_call
        assert "/grant:r" in icacls_call
        assert "TESTHOST\\alice:(F)" in icacls_call

    print("Bridge integration tests passed")
finally:
    proc.terminate()
    proc.wait(timeout=3)
