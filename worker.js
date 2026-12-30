const DOMAIN = 'shebao.268910.xyz';
const STATIC_ORIGIN = 'https://ztailang21.github.io/shebao-sprint';
const KEY_PATTERN = /^[a-zA-Z0-9_-]{3,48}$/;
const MAX_PAYLOAD = 512 * 1024;

const apiHeaders = {
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

const staticTypes = {
  '/index.html': 'text/html',
  '/styles.css': 'text/css',
  '/app.js': 'text/javascript',
  '/data/curriculum.js': 'text/javascript',
  '/data/curriculum.json': 'application/json'
};

function mergeStates(left, right) {
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const num = v => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  const progress = Object.create(null);
  const allIds = new Set([...Object.keys(obj(left.progress)), ...Object.keys(obj(right.progress))]);
  for (const id of allIds) {
    const a = obj(obj(left.progress)[id]);
    const b = obj(obj(right.progress)[id]);
    const pick = num(b.updatedAt) >= num(a.updatedAt) ? b : a;
    const other = pick === b ? a : b;
    const rubric = Array.from(new Set([
      ...(Array.isArray(a.rubric) ? a.rubric : []),
      ...(Array.isArray(b.rubric) ? b.rubric : [])
    ]));
    progress[id] = {
      status: pick.status ?? other.status ?? 'unseen',
      star: num(b.starAt) >= num(a.starAt) ? Boolean(b.star) : Boolean(a.star),
      starAt: Math.max(num(a.starAt), num(b.starAt)),
      note: num(b.noteAt) >= num(a.noteAt) ? (b.note ?? '') : (a.note ?? ''),
      noteAt: Math.max(num(a.noteAt), num(b.noteAt)),
      rubric,
      updatedAt: Math.max(num(a.updatedAt), num(b.updatedAt))
    };
  }
  const labs = {
    pensionLevels: Array.from(new Set([...(Array.isArray(obj(left.labs).pensionLevels) ? obj(left.labs).pensionLevels : []), ...(Array.isArray(obj(right.labs).pensionLevels) ? obj(right.labs).pensionLevels : [])])),
    medicalLevels: Array.from(new Set([...(Array.isArray(obj(left.labs).medicalLevels) ? obj(left.labs).medicalLevels : []), ...(Array.isArray(obj(right.labs).medicalLevels) ? obj(right.labs).medicalLevels : [])])),
    aaron: Boolean(obj(left.labs).aaron || obj(right.labs).aaron)
  };
  return {
    pace: right.pace || left.pace || '2day',
    progress,
    labs,
    prefs: num(right.prefsAt) >= num(left.prefsAt) ? obj(right.prefs) : obj(left.prefs),
    prefsAt: Math.max(num(left.prefsAt), num(right.prefsAt)),
    updatedAt: Math.max(num(left.updatedAt), num(right.updatedAt))
  };
}

const json = (body, status = 200) => Response.json(body, { status, headers: apiHeaders });
const fail = (error, status) => json({ ok: false, error }, status);

const tableSQL = `CREATE TABLE IF NOT EXISTS shebao_sync_rooms (
  sync_key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
)`;

async function readRoom(db, key) {
  const select = () => db.prepare('SELECT payload, revision, updated_at FROM shebao_sync_rooms WHERE sync_key = ?')
    .bind(key).first();
  let row;
  try {
    row = await select();
  } catch (err) {
    if (!/no such table/i.test(err.message)) throw err;
    await db.prepare(tableSQL).run();
    row = await select();
  }
  if (!row) return { revision: 0, updatedAt: 0, state: null };
  return { state: JSON.parse(row.payload), revision: row.revision, updatedAt: row.updated_at };
}

async function writeRoom(db, key, incoming, force) {
  for (let i = 0; i < 8; i += 1) {
    const old = await readRoom(db, key);
    const state = force ? incoming : mergeStates(old.state ?? {}, incoming);
    const payload = JSON.stringify(state);
    if (new TextEncoder().encode(payload).byteLength > MAX_PAYLOAD) {
      return fail('Payload exceeds 512 KB', 413);
    }
    const revision = old.revision + 1;
    const updatedAt = Date.now();
    const res = old.revision
      ? await db.prepare('UPDATE shebao_sync_rooms SET payload = ?, revision = ?, updated_at = ? WHERE sync_key = ? AND revision = ?')
          .bind(payload, revision, updatedAt, key, old.revision).run()
      : await db.prepare('INSERT INTO shebao_sync_rooms (payload, revision, updated_at, sync_key) VALUES (?, ?, ?, ?) ON CONFLICT(sync_key) DO NOTHING')
          .bind(payload, revision, updatedAt, key).run();
    if (res.meta.changes === 1) {
      return json({ ok: true, syncKey: key, revision, updatedAt, state });
    }
  }
  return fail('Sync busy, retry shortly', 503);
}

async function proxyStatic(request, env, url) {
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  if (!Object.hasOwn(staticTypes, path)) return new Response('Not found', { status: 404 });
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const origin = (env.STATIC_ORIGIN || STATIC_ORIGIN).replace(/\/+$/, '');
  const upstream = await fetch(origin + path, {
    method: request.method,
    cf: { cacheTtlByStatus: { '200-299': 0, '400-599': 0 } }
  });
  const headers = new Headers(upstream.headers);
  if (upstream.ok) headers.set('Content-Type', `${staticTypes[path]}; charset=utf-8`);
  headers.set('Cache-Control', 'no-cache, must-revalidate');
  return new Response(upstream.body, { status: upstream.status, headers });
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      try {
        return await proxyStatic(request, env, url);
      } catch {
        return new Response('Upstream unavailable', { status: 502 });
      }
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: apiHeaders });
    if (url.pathname === '/api/health' && request.method === 'GET') {
      return json({ ok: true, service: 'shebao-sprint-worker', domain: DOMAIN, now: Date.now() });
    }
    if (url.pathname !== '/api/sync') return fail('Unknown endpoint', 404);
    if (!env.DB) return fail('Cloud sync DB not configured', 503);

    const key = url.searchParams.get('key') ?? '';
    if (!KEY_PATTERN.test(key)) return fail('Invalid sync key', 400);

    try {
      if (request.method === 'GET') {
        const room = await readRoom(env.DB, key);
        return json({ ok: true, exists: room.revision > 0, syncKey: key, ...room });
      }
      if (!['PUT', 'POST'].includes(request.method)) return fail('Method not allowed', 405);
      const body = await request.json();
      if (!body?.state || typeof body.state !== 'object') return fail('Missing state', 400);
      return await writeRoom(env.DB, key, body.state, body.forceReplace === true);
    } catch (err) {
      return fail('Sync error: ' + err.message, 500);
    }
  }
};
