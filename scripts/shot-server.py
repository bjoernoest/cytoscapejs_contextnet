"""Tiny receiver for figure screenshots: POST /<name>.png|svg with the file body -> docs/figures/data/shots/<name>.
Used by scripts/capture-figures.js, which runs in the demo page. Run: python3 scripts/shot-server.py"""
import http.server, os, re

OUT = os.path.join(os.path.dirname(__file__), "..", "docs", "figures", "data", "shots")
os.makedirs(OUT, exist_ok=True)


class H(http.server.BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")

    def do_OPTIONS(self):
        self.send_response(200); self._cors(); self.end_headers()

    def do_POST(self):
        name = os.path.basename(self.path)
        if not re.fullmatch(r"[\w.-]+\.(png|svg)", name):
            self.send_response(400); self._cors(); self.end_headers(); return
        body = self.rfile.read(int(self.headers["Content-Length"]))
        open(os.path.join(OUT, name), "wb").write(body)
        self.send_response(200); self._cors(); self.end_headers(); self.wfile.write(b"ok")

    def log_message(self, *a):
        pass


http.server.HTTPServer(("127.0.0.1", 5199), H).serve_forever()
