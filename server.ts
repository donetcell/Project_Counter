import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const DATA_DIR = path.resolve(__dirname, '.data', 'tenants');
fs.mkdirSync(DATA_DIR, { recursive: true });

interface TenantRecord {
  version: number;
  updatedAt: string | null;
  payload: Record<string, any> | null;
}

const SERVER_BOOT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const tenantCache = new Map<string, TenantRecord>();
const sseSubscribers = new Map<string, Set<Response>>();

function sanitizeTenantId(raw: unknown): string | null {
  const tid = String(raw || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(tid)) return null;
  return tid;
}

function getTenantFilePath(tid: string): string | null {
  const filePath = path.resolve(DATA_DIR, `${tid}.json`);
  if (!filePath.startsWith(DATA_DIR + path.sep)) return null;
  return filePath;
}

function readTenantRecord(tid: string): TenantRecord {
  const cached = tenantCache.get(tid);
  if (cached) return cached;
  const filePath = getTenantFilePath(tid);
  if (!filePath || !fs.existsSync(filePath)) {
    const empty: TenantRecord = { version: 0, updatedAt: null, payload: null };
    tenantCache.set(tid, empty);
    return empty;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const rec: TenantRecord = {
      version: Number.isInteger(parsed?.version) && parsed.version >= 0 ? parsed.version : 0,
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
      payload: parsed?.payload && typeof parsed.payload === 'object' ? parsed.payload : null,
    };
    tenantCache.set(tid, rec);
    return rec;
  } catch (e) {
    console.warn(`Failed reading tenant ${tid}:`, e);
    return { version: 0, updatedAt: null, payload: null };
  }
}

function writeTenantRecord(tid: string, rec: TenantRecord): void {
  const filePath = getTenantFilePath(tid);
  if (!filePath) throw new Error('Invalid tenant path');
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(rec), 'utf8');
  fs.renameSync(tmpPath, filePath);
  tenantCache.set(tid, rec);
}

function sanitizePayloadForServer(payload: Record<string, any>): Record<string, any> {
  const clean = JSON.parse(JSON.stringify(payload));
  if (clean && clean.settings && typeof clean.settings === 'object') {
    delete clean.settings.supabaseKey;
    delete clean.settings.supabaseUrl;
  }
  return clean;
}

function broadcastTenantUpdate(tid: string, rec: TenantRecord): void {
  const subs = sseSubscribers.get(tid);
  if (!subs || subs.size === 0) return;
  const bookEpoch = Number(rec?.payload?.settings?.bookEpoch) || 0;
  const msg = `event: update\ndata: ${JSON.stringify({
    version: rec.version,
    bookEpoch,
    updatedAt: rec.updatedAt,
    serverBootId: SERVER_BOOT_ID,
  })}\n\n`;
  for (const res of subs) {
    try {
      res.write(msg);
    } catch {
      subs.delete(res);
    }
  }
}

app.use(express.json({ limit: '25mb' }));

app.use((req, res, next) => {
  if (req.path === '/' || req.path.endsWith('sw.js') || req.path.endsWith('.html') || req.path.endsWith('.webmanifest')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});

app.get('/api/sync/:tenantId/events', (req: Request, res: Response) => {
  const tid = sanitizeTenantId(req.params.tenantId);
  if (!tid) {
    res.status(400).json({ ok: false, error: 'Tenant ID tidak valid' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const rec = readTenantRecord(tid);
  const bookEpoch = Number(rec?.payload?.settings?.bookEpoch) || 0;
  res.write(
    `event: hello\ndata: ${JSON.stringify({
      version: rec.version,
      bookEpoch,
      updatedAt: rec.updatedAt,
      serverBootId: SERVER_BOOT_ID,
    })}\n\n`
  );

  let subs = sseSubscribers.get(tid);
  if (!subs) {
    subs = new Set();
    sseSubscribers.set(tid, subs);
  }
  subs.add(res);

  const keepalive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      // ignore closed stream
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepalive);
    subs?.delete(res);
  });
});

app.get('/api/sync/:tenantId', (req: Request, res: Response) => {
  const tid = sanitizeTenantId(req.params.tenantId);
  if (!tid) {
    res.status(400).json({ ok: false, error: 'Tenant ID tidak valid' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  const rec = readTenantRecord(tid);
  res.json({
    ok: true,
    version: rec.version,
    updatedAt: rec.updatedAt,
    serverBootId: SERVER_BOOT_ID,
    payload: rec.payload,
  });
});

app.put('/api/sync/:tenantId', (req: Request, res: Response) => {
  const tid = sanitizeTenantId(req.params.tenantId);
  if (!tid) {
    res.status(400).json({ ok: false, error: 'Tenant ID tidak valid' });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object' || !body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) {
    res.status(400).json({ ok: false, error: 'Payload sync tidak valid' });
    return;
  }
  const baseVersion = Number(body.baseVersion);
  if (!Number.isInteger(baseVersion) || baseVersion < 0) {
    res.status(400).json({ ok: false, error: 'baseVersion tidak valid' });
    return;
  }

  const current = readTenantRecord(tid);
  if (baseVersion !== current.version) {
    res.status(409).json({
      ok: false,
      conflict: true,
      version: current.version,
      updatedAt: current.updatedAt,
      serverBootId: SERVER_BOOT_ID,
      payload: current.payload,
    });
    return;
  }

  const nextRec: TenantRecord = {
    version: current.version + 1,
    updatedAt: new Date().toISOString(),
    payload: sanitizePayloadForServer(body.payload),
  };
  writeTenantRecord(tid, nextRec);
  broadcastTenantUpdate(tid, nextRec);
  res.json({
    ok: true,
    version: nextRec.version,
    updatedAt: nextRec.updatedAt,
    serverBootId: SERVER_BOOT_ID,
  });
});

app.post('/share-target', (_req: Request, res: Response) => {
  res.redirect(303, '/?share-target=1');
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const staticRoot = fs.existsSync(distDir) ? distDir : __dirname;
    app.use(
      express.static(staticRoot, {
        extensions: ['html'],
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.sendFile(path.join(staticRoot, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Server running at http://${HOST}:${PORT}`);
  });
}

startServer();
