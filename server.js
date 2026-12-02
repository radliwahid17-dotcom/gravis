// Server lokal tanpa dependensi: menyajikan public/ dan menjalankan api/*.js seperti fungsi Vercel.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PUBLIC = join(ROOT, 'public');

if (existsSync(join(ROOT, '.env'))) {
  for (const line of readFileSync(join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 4_500_000) throw Object.assign(new Error('Body terlalu besar'), { status: 413 });
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('JSON tidak valid'), { status: 400 });
  }
}

function shimResponse(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
}

async function handleApi(req, res, url) {
  const name = url.pathname.replace(/^\/api\//, '');
  if (!/^[a-z0-9-]+$/.test(name)) return shimResponse(res).status(404).json({ error: 'Tidak ditemukan' });
  const file = join(ROOT, 'api', `${name}.js`);
  if (!existsSync(file)) return shimResponse(res).status(404).json({ error: 'Tidak ditemukan' });
  shimResponse(res);
  try {
    req.query = Object.fromEntries(url.searchParams);
    if (req.method !== 'GET' && req.method !== 'HEAD') req.body = await readBody(req);
    const mod = await import(pathToFileURL(file).href);
    await mod.default(req, res);
  } catch (e) {
    if (!res.headersSent) res.status(e.status || 500).json({ error: e.message });
  }
}

async function handleStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) {
    res.statusCode = 403;
    return res.end('Dilarang');
  }
  try {
    if (!(await stat(file)).isFile()) throw new Error('bukan file');
    res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream');
    res.setHeader('cache-control', 'no-cache');
    res.end(await readFile(file));
  } catch {
    res.statusCode = 404;
    res.end('Tidak ditemukan');
  }
}

export function createApp() {
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
    return handleStatic(req, res, url);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  createApp().listen(port, () => console.log(`Gravis berjalan di http://localhost:${port}`));
}
