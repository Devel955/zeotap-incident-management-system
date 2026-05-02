import { createReadStream, existsSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT || 5173);
const API_BASE_URL = process.env.API_BASE_URL || "http://localhost:8080";
const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "public");

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

async function proxy(req, res) {
  const upstream = await fetch(`${API_BASE_URL}${req.url}`, {
    method: req.method,
    headers: { "content-type": req.headers["content-type"] || "application/json" },
    body: ["GET", "HEAD"].includes(req.method) ? undefined : req,
    duplex: ["GET", "HEAD"].includes(req.method) ? undefined : "half"
  });
  res.writeHead(upstream.status, {
    "content-type": upstream.headers.get("content-type") || "application/json"
  });
  res.end(Buffer.from(await upstream.arrayBuffer()));
}

function serveStatic(req, res) {
  const urlPath = req.url === "/" ? "/index.html" : req.url.split("?")[0];
  const safePath = normalize(urlPath).replace(/^(\.\.[/\\])+/, "");
  const file = join(PUBLIC_DIR, safePath);
  if (!file.startsWith(PUBLIC_DIR) || !existsSync(file)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }
  res.writeHead(200, { "content-type": contentTypes[extname(file)] || "application/octet-stream" });
  createReadStream(file).pipe(res);
}

createServer((req, res) => {
  if (req.url.startsWith("/api/") || req.url === "/health") {
    proxy(req, res).catch((error) => {
      res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "backend_unavailable", message: error.message }));
    });
    return;
  }
  serveStatic(req, res);
}).listen(PORT, () => {
  console.log(`IMS dashboard listening on http://localhost:${PORT}`);
});
