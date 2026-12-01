import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";

const root = path.resolve("dist");
const port = Number(process.env.PORT || 4443);
// Serve under a sub-path (e.g. BASE_PATH=/YZESBlock) to mimic https://user.github.io/YZESBlock/
const basePath = (process.env.BASE_PATH || "").replace(/\/+$/, "");

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".gif": "image/gif",
  ".jpg": "image/jpeg",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".hex": "text/plain; charset=utf-8",
  ".bin": "application/octet-stream",
};

http
  .createServer(async (req, res) => {
    try {
      res.setHeader("Access-Control-Allow-Origin", "*");
      let pathname = decodeURIComponent(
        new URL(req.url.replace(/^\/+/, "/"), "http://localhost").pathname,
      );
      if (basePath) {
        if (pathname !== basePath && !pathname.startsWith(basePath + "/")) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        pathname = pathname.slice(basePath.length) || "/";
      }
      if (pathname.endsWith("/")) pathname += "index.html";
      const file = path.resolve(root, "." + pathname);
      if (!file.startsWith(root + path.sep) && file !== path.join(root, "index.html")) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      const bytes = await fs.readFile(file);
      res.setHeader(
        "Content-Type",
        types[path.extname(file).toLowerCase()] || "application/octet-stream",
      );
      res.end(bytes);
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
  })
  .listen(port, "127.0.0.1", () =>
    console.log(`YZESBlock Preview running at http://127.0.0.1:${port}`),
  );
