// Serves the exported web build under /next with an SPA fallback, like the Express server does.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

// APP_DIST lets parallel runs serve their own export instead of the shared dist/.
const root = process.env.APP_DIST ?? fileURLToPath(new URL('../dist', import.meta.url));
const port = Number(process.env.PORT ?? 4173);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.css': 'text/css' };

async function find(urlPath) {
  const rel = normalize(decodeURIComponent(urlPath.replace(/^\/next/, ''))).replace(/^(\.\.[/\\])+/, '');
  const file = join(root, rel);
  try {
    if ((await stat(file)).isFile()) return file;
  } catch {}
  return join(root, 'index.html');
}

createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (!path.startsWith('/next')) {
    res.writeHead(404).end('not found');
    return;
  }
  const file = await find(path);
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  res.end(await readFile(file));
}).listen(port, () => console.log(`serving ${root} on :${port}`));
