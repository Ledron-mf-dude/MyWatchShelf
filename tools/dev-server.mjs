// Локальний сервер для тестів з емулятором Firebase (firebase.json у корені).
// Віддає сайт як є, лише в index.html дозволяє сторінці звертатися до емулятора
// (справжня політика безпеки сторінки цього не дозволяє — і на сайті не має).
//   node tools/dev-server.mjs [порт]   →  http://alice.localhost:8769/?emu=alice
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = +process.argv[2] || 8769;
const EMU = ' http://127.0.0.1:9099 http://127.0.0.1:8080';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

// Підробний Google Диск (Drive v3) під /__drive — лише в памʼяті процесу,
// окрема тека appDataFolder на кожне імʼя з токена «Bearer emu-<імʼя>».
const drives = new Map();   // імʼя → { expired, files: Map(id → { id, name, version, createdTime, content }) }
let nextId = 1;
const drive = (user) => {
  if (!drives.has(user)) drives.set(user, { expired: false, files: new Map() });
  return drives.get(user);
};
const makeFile = (d, name, content = '') => {
  const f = { id: 'f' + nextId++, name, version: 1, createdTime: new Date().toISOString(), content };
  d.files.set(f.id, f);
  return f;
};
const meta = (f) => ({ id: f.id, name: f.name, version: String(f.version), createdTime: f.createdTime });
const readBody = async (req) => {
  const parts = [];
  for await (const c of req) parts.push(c);
  return Buffer.concat(parts).toString('utf8');
};

async function handleDrive(req, res, url) {
  const send = (code, data, type = 'application/json') => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(data === undefined ? '' : type === 'application/json' ? JSON.stringify(data) : data);
  };
  const p = url.pathname;
  // Важелі для перевірок — без авторизації
  if (p === '/__drive/_control' && req.method === 'POST') {
    const { user, action = '' } = JSON.parse((await readBody(req)) || '{}');
    const d = drive(user);
    const byName = (n) => [...d.files.values()].find((f) => f.name === n);
    if (action === 'expire') d.expired = true;
    else if (action === 'revive') d.expired = false;
    else if (action === 'wipe') d.files.clear();
    else if (action.startsWith('corrupt:')) {
      const f = byName(action.slice(8));
      if (f) { f.content = '{не json'; f.version++; }
    } else if (action.startsWith('dup:')) {
      const n = action.slice(4);
      if (byName(n)) makeFile(d, n, '{"v":1,"recs":[]}');
    }
    return send(200, { ok: true });
  }
  const m = /^Bearer emu-(.+)$/.exec(req.headers.authorization || '');
  if (!m || drive(m[1]).expired) return send(401, { error: { code: 401, errors: [{ reason: 'authError' }] } });
  const d = drive(m[1]);
  if (p === '/__drive/drive/v3/files') {
    if (req.method === 'GET') return send(200, { files: [...d.files.values()].map(meta) });
    if (req.method === 'POST') {
      const { name } = JSON.parse((await readBody(req)) || '{}');
      return send(200, meta(makeFile(d, name)));
    }
  }
  const one = /^\/__drive\/(upload\/)?drive\/v3\/files\/([^/]+)$/.exec(p);
  const f = one && d.files.get(one[2]);
  if (!f) return send(404, { error: { code: 404, errors: [{ reason: 'notFound' }] } });
  if (one[1] && req.method === 'PATCH') {
    f.content = await readBody(req);
    f.version++;
    return send(200, { id: f.id, version: String(f.version) });
  }
  if (!one[1] && req.method === 'GET') return url.searchParams.get('alt') === 'media' ? send(200, f.content, 'text/plain; charset=utf-8') : send(200, meta(f));
  if (!one[1] && req.method === 'DELETE') { d.files.delete(f.id); return send(204); }
  send(404, { error: { code: 404, errors: [{ reason: 'notFound' }] } });
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/__drive/')) return await handleDrive(req, res, url);
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = normalize(join(ROOT, p));
    if (!file.startsWith(ROOT)) throw new Error('outside');
    let body = await readFile(file);
    if (file.endsWith('index.html')) body = Buffer.from(String(body).replace(/(connect-src [^;"]*)/, '$1' + EMU));
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
}).listen(PORT, '127.0.0.1', () => console.log(`http://localhost:${PORT}/`));
