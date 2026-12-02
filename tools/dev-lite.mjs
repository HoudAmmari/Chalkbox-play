// Run the whole site on your computer without a Netlify account:
//   npm run dev:lite        then open http://localhost:8888
// Games are kept in memory and vanish when you stop it. It applies the same
// redirects and security headers as netlify.toml, and the same API code.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi } from "../netlify/lib/core.mjs";
import { memoryStore } from "../netlify/lib/memory-store.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const pub = join(root, "public");
const port = Number(process.env.PORT || 8888);
const toml = await readFile(join(root, "netlify.toml"), "utf8");
const csp = /Content-Security-Policy = "([^"]+)"/.exec(toml)?.[1] || "";
const handle = createApi({ store: memoryStore(), env: process.env });
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith("/api/")) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const out = await handle(new Request(url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body }), { ip: req.socket.remoteAddress });
      res.writeHead(out.status, Object.fromEntries(out.headers));
      return res.end(Buffer.from(await out.arrayBuffer()));
    }
    let path = normalize(decodeURIComponent(url.pathname));
    if (path === "/" || /^\/(p|host)\//.test(path) || /^\/[^/.]+$/.test(path)) path = "/index.html";
    const file = join(pub, path);
    if (!file.startsWith(pub)) throw new Error("outside");
    const data = await readFile(file);
    res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream", "content-security-policy": csp, "x-content-type-options": "nosniff" });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  }
}).listen(port, () => console.log(`Chalkbox Play (lite) on http://localhost:${port}`));
