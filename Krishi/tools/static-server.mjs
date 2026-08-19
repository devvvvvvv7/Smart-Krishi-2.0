import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const root = new URL("../public/", import.meta.url);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
http.createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const relative = normalize(pathname === "/" ? "index.html" : pathname.slice(1));
    if (relative.startsWith("..")) throw new Error("Invalid path");
    const data = await readFile(new URL(relative, root));
    response.writeHead(200, { "Content-Type": types[extname(relative)] || "application/octet-stream" });
    response.end(data);
  } catch { response.writeHead(404); response.end("Not found"); }
}).listen(4173, "127.0.0.1");
