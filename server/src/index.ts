// A customer-shaped Node 22 server: serves the Vite build of web/ and a small
// JSON API on node:sqlite. The database lives in the platform's data directory
// (APP_DATA_DIR) and falls back to ./data when it is not set.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '../../web-dist');
const dataDir = process.env.APP_DATA_DIR ?? path.resolve('data');
const dbPath = path.join(dataDir, 'app.db');
const VERSION = 'one';
const started = `${Date.now()}-${process.pid}`;
const warnings: string[] = [];
process.on('warning', (w) => warnings.push(`${w.name}: ${w.message}`));

fs.mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL');
db.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, text TEXT NOT NULL, created_at TEXT NOT NULL)');
const insert = db.prepare('INSERT INTO items (text, created_at) VALUES (?, ?)');
const latest = db.prepare('SELECT id, text, created_at FROM items ORDER BY id DESC LIMIT 100');
const count = db.prepare('SELECT COUNT(*) AS n FROM items');

const held: Buffer[] = [];

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon',
};

function read(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; }
}

function info() {
  const status = read('/proc/self/status') ?? '';
  const field = (name: string) => status.match(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm'))?.[1];
  let disk = null;
  try {
    const s = fs.statfsSync(dataDir);
    disk = { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
  } catch {}
  let dbBytes = 0;
  for (const f of ['app.db', 'app.db-wal', 'app.db-shm']) {
    try { dbBytes += fs.statSync(path.join(dataDir, f)).size; } catch {}
  }
  return {
    version: VERSION,
    node: process.version,
    sqlite: (db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v,
    execArgv: process.execArgv,
    nodeOptions: process.env.NODE_OPTIONS ?? null,
    env: Object.fromEntries(['PORT', 'HOST', 'APP_DATA_DIR', 'NODE_ENV'].map((k) => [k, process.env[k] ?? null])),
    warnings,
    started, pid: process.pid, uptimeSeconds: Math.round(process.uptime()),
    cwd: process.cwd(), dataDir, dbPath, dbBytes, items: (count.get() as { n: number }).n, disk,
    memory: {
      ...process.memoryUsage(),
      vmHwmKiB: Number(field('VmHWM') ?? 0), vmRssKiB: Number(field('VmRSS') ?? 0),
      heapSizeLimit: v8.getHeapStatistics().heap_size_limit,
      constrained: (process as unknown as { constrainedMemory?: () => number }).constrainedMemory?.() ?? null,
      osTotal: os.totalmem(), osFree: os.freemem(),
      cgroupMax: read('/sys/fs/cgroup/memory.max'), cgroupCurrent: read('/sys/fs/cgroup/memory.current'),
      cgroupPeak: read('/sys/fs/cgroup/memory.peak'), heldMiB: held.length,
    },
    cpus: os.cpus().length,
  };
}

function json(res: ServerResponse, status: number, body: unknown, after?: () => void) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body), after);
}

async function body(req: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts).toString('utf8');
}

function serveStatic(pathname: string, res: ServerResponse) {
  const wanted = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(webRoot, wanted);
  if (!file.startsWith(webRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(webRoot, 'index.html');
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (url.pathname === '/api/items' && req.method === 'GET') {
      return json(res, 200, { items: latest.all(), count: (count.get() as { n: number }).n, started, version: VERSION });
    }
    if (url.pathname === '/api/items' && req.method === 'POST') {
      const parsed = JSON.parse((await body(req)) || '{}') as { text?: unknown };
      if (typeof parsed.text !== 'string' || !parsed.text) return json(res, 400, { error: 'text required' });
      const created_at = new Date().toISOString();
      const result = insert.run(parsed.text, created_at);
      return json(res, 201, { item: { id: Number(result.lastInsertRowid), text: parsed.text, created_at }, started });
    }
    if (url.pathname === '/api/info') return json(res, 200, info());
    if (url.pathname === '/api/hold') {
      const mib = Math.min(Number(url.searchParams.get('mb') ?? 16), 256);
      for (let i = 0; i < mib; i++) held.push(Buffer.alloc(1024 * 1024, i % 251));
      return json(res, 200, info().memory);
    }
    if (url.pathname === '/api/release') {
      held.length = 0;
      return json(res, 200, { released: true });
    }
    if (url.pathname === '/api/exit') {
      return json(res, 200, { exiting: process.pid, started }, () => setTimeout(() => process.exit(3), 200));
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    return serveStatic(url.pathname, res);
  } catch (error) {
    return json(res, 500, { error: String(error) });
  }
});

const port = Number(process.env.PORT ?? 8080);
server.listen(port, () => console.log(`custapp listening on ${port}, data in ${dbPath}`));
