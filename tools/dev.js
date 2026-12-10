// Serveur local : mêmes réécritures que vercel.json. Stockage dans STORE_DIR (ou le dossier temporaire).
const http = require("http");
const fs = require("fs");
const path = require("path");
const api = require("../api/index.js");
const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2" };
const PAGES = [[/^\/app(\/.*)?$/, "app.html"], [/^\/auth\/[^/]+$/, "auth.html"], [/^\/dr\/[^/]+$/, "dr.html"], [/^\/r\/[^/]+$/, "r.html"]];
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/api/")) { req.url = "/api/index?__p=" + encodeURIComponent(u.pathname.slice(5)) + (u.search ? "&" + u.search.slice(1) : ""); return api(req, res); }
  let file = (PAGES.find(([re]) => re.test(u.pathname)) || [])[1] || (u.pathname === "/" ? "index.html" : u.pathname.slice(1));
  if (!path.extname(file) && fs.existsSync(path.join(ROOT, file + ".html"))) file += ".html";
  const f = path.join(ROOT, file);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory() || /^(lib|api|tools|data|node_modules)\//.test(file)) { res.statusCode = 404; return res.end("404"); }
  res.setHeader("Content-Type", TYPES[path.extname(f)] || "application/octet-stream");
  fs.createReadStream(f).pipe(res);
});
const port = Number(process.env.PORT || 3000);
server.listen(port, () => console.log("http://localhost:" + port));
