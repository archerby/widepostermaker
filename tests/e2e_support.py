"""Serve dist/ plus a test harness to headless Chrome and collect the JSON report it POSTs back."""

from __future__ import annotations

import http.server
import json
import pathlib
import re
import socketserver
import subprocess
import tempfile
import threading

CHROME_PATH = pathlib.Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
BEACON_RE = re.compile(r'\s*<script defer src="https://static\.cloudflareinsights\.com/[^>]*></script>')
CONTENT_TYPES = {".pdf": "application/pdf", ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}


def site_csp(dist: pathlib.Path) -> str:
    html = (dist / "index.html").read_text(encoding="utf-8")
    return re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)">', html).group(1)


def run_harness(
    dist: pathlib.Path, fixtures: pathlib.Path, runner_js: str, timeout: float = 90, no_store: tuple[str, ...] = ()
) -> dict:
    """Run ``runner_js`` in headless Chrome and return the report it POSTs to /__test__/report.

    Test endpoints for the runner: GET /__test__/requested lists the paths served so far;
    POST /__test__/go-offline makes every later GET answer 503 (the "offline after load" case).
    Paths starting with a ``no_store`` prefix are sent with ``Cache-Control: no-store``, so once offline
    a fresh context (a new worker) cannot get them from the HTTP cache either.
    """
    harness = (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        f'<meta http-equiv="Content-Security-Policy" content="{site_csp(dist)}">'
        '<title>E2E</title></head><body><div id="status">Running</div>'
        '<script type="module" src="/__test__/runner.js"></script></body></html>'
    )
    report: dict = {}
    done = threading.Event()
    offline = threading.Event()
    requested: list[str] = []

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(dist), **kwargs)

        def log_message(self, *args):
            pass

        def end_headers(self):
            if any(self.path.split("?", 1)[0].startswith(prefix) for prefix in no_store):
                self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def _send(self, body: bytes, ctype: str) -> None:
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            route = self.path.split("?", 1)[0]
            if offline.is_set():
                self.send_response(503)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if route == "/__test__/requested":
                return self._send(json.dumps(requested).encode(), "application/json")
            requested.append(route)
            if route == "/__test__/harness.html":
                return self._send(harness.encode(), "text/html; charset=utf-8")
            if route == "/__test__/runner.js":
                return self._send(runner_js.encode(), "application/javascript; charset=utf-8")
            if route.startswith("/__test__/fixtures/"):
                path = fixtures / pathlib.Path(route).name
                if path.is_file():
                    return self._send(path.read_bytes(), CONTENT_TYPES.get(path.suffix, "application/octet-stream"))
            page = dist / route.lstrip("/")
            if route.endswith("/"):
                page = page / "index.html"
            if page.suffix == ".html" and page.is_file():
                return self._send(BEACON_RE.sub("", page.read_text(encoding="utf-8")).encode(), "text/html; charset=utf-8")
            return super().do_GET()

        def do_POST(self):
            if self.path == "/__test__/go-offline":
                offline.set()
                return self._send(b'{"ok":true}', "application/json")
            if self.path == "/__test__/report":
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                report.update(json.loads(raw.decode("utf-8")))
                self._send(b'{"ok":true}', "application/json")
                done.set()
                return
            self.send_response(404)
            self.end_headers()

    class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
        daemon_threads = True

    server = Server(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
        chrome = subprocess.Popen(
            [
                str(CHROME_PATH), "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
                "--window-size=1280,900", f"--user-data-dir={profile}",
                f"http://127.0.0.1:{server.server_address[1]}/__test__/harness.html",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            assert done.wait(timeout=timeout), "Timed out waiting for the browser report"
        finally:
            chrome.terminate()
            try:
                chrome.wait(timeout=5)
            except subprocess.TimeoutExpired:
                chrome.kill()
            server.shutdown()
            server.server_close()
    return report
