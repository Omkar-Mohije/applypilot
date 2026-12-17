import http.client
import json
import pathlib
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
(docs / "resume_primary.pdf").write_bytes(b"%PDF-1.4 test")
token_path = tmp / "token"
token_path.write_text("secret-token\n", encoding="utf-8")

port = 18765
proc = subprocess.Popen(
    [
        sys.executable,
        str(root / "bridge" / "server.py"),
        "--profile", str(profile_path),
        "--docs-dir", str(docs),
        "--token-file", str(token_path),
        "--port", str(port),
    ],
    stdout=subprocess.DEVNULL,
    stderr=subprocess.PIPE,
)


def call(path, method="GET", headers=None, body=None, host_header=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
    hdrs = dict(headers or {})
    if host_header is not None:
        hdrs["Host"] = host_header
    conn.request(method, path, body=body, headers=hdrs)
    resp = conn.getresponse()
    data = resp.read()
    resp_headers = dict(resp.getheaders())
    conn.close()
    return resp.status, data, resp_headers


try:
    ready = False
    for _ in range(30):
        if proc.poll() is not None:
            err = proc.stderr.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"Bridge exited early ({proc.returncode}): {err}")
        try:
            call("/health")
            ready = True
            break
        except OSError:
            time.sleep(0.1)

    if not ready:
        raise RuntimeError("Bridge did not become ready on 127.0.0.1:18765")

    ok_hdr = {"X-Bridge-Token": "secret-token"}

    assert call("/health")[0] == 401
    assert call("/health", headers={"X-Bridge-Token": "wrong"})[0] == 401
    assert call("/health", headers=ok_hdr)[0] == 200
    assert call("/health", headers={"X-IAF-Token": "secret-token"})[0] == 200

    assert call("/health", headers={**ok_hdr, "Origin": "https://evil.example"})[0] == 403
    assert call("/health", headers={**ok_hdr, "Origin": "chrome-extension://abc"})[0] == 200
    assert call("/health", headers=ok_hdr, host_header="evil.example")[0] == 403
    assert call("/health", method="OPTIONS", headers=ok_hdr)[0] == 403

    status, body, _ = call("/profile", headers=ok_hdr)
    assert status == 200
    assert json.loads(body)["personal"]["full_name"] == "Test User"

    status, pdf, hdrs = call("/document/resume_primary", headers=ok_hdr)
    assert status == 200
    assert pdf.startswith(b"%PDF")
    assert hdrs.get("X-Filename") == "resume_primary.pdf"
    assert call("/document/..%2fprofile", headers=ok_hdr)[0] == 404
    assert call("/document/other", headers=ok_hdr)[0] == 404

    def post(payload, ct="application/json"):
        return call("/qa-cache", "POST", {**ok_hdr, "Content-Type": ct}, payload)

    assert post(b'{"question":"How did you hear?","answer":"Friend"}', "text/plain")[0] == 415
    assert post(b"x" * 25000)[0] == 413
    assert post(b'{"question":"Mobile number","answer":"1"}')[0] == 422
    assert post(b'{"question":"Gender","answer":"Female"}')[0] == 422
    assert post(b'{"question":"How did you hear?","answer":"Friend"}')[0] == 200

    saved = json.loads(profile_path.read_text(encoding="utf-8"))
    assert saved["custom_qa_cache"] == {"how did you hear": "Friend"}
    print("Bridge integration tests passed")
finally:
    proc.terminate()
    proc.wait(timeout=3)
