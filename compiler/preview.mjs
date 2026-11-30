// Serves dist/ on this machine only, the way GitHub Pages does
// (/start-free-trial -> start-free-trial.html).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const port = Number(process.env.PORT || 4321);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain' };
const inside = (f) => {
  const rel = path.relative(dist, f);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
};

http
  .createServer((req, res) => {
    let url;
    try {
      url = decodeURIComponent(req.url.split('?')[0]);
    } catch {
      return res.writeHead(400).end('bad request');
    }
    const tries = url.endsWith('/') ? [url + 'index.html'] : [url, url + '.html'];
    const hit = tries.map((t) => path.join(dist, t)).find((f) => inside(f) && fs.existsSync(f) && fs.statSync(f).isFile());
    if (!hit) return res.writeHead(404).end('not found');
    res.writeHead(200, { 'content-type': types[path.extname(hit)] || 'application/octet-stream' });
    fs.createReadStream(hit).pipe(res);
  })
  .listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
