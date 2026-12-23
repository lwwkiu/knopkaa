// Вся серверная часть игры для Vercel: одна функция, данные лежат в Upstash Redis.
const crypto = require('crypto');

const DB_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const DB_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
// Пароль админа. Лучше задать переменную ADMIN_PASSWORD в настройках проекта Vercel.
const PASSWORD = (process.env.ADMIN_PASSWORD || 'красавчик').trim().toLowerCase();
const ADMIN_TOKEN = crypto.createHash('sha256').update('knopka:' + PASSWORD + ':' + (DB_TOKEN || '')).digest('hex');

const PLAYERS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
const TEAMS = ['t1', 't2', 't3'];
const K = { round: 'knopka:round', presses: 'knopka:presses', names: 'knopka:names' };

async function redis(commands, transaction) {
  const r = await fetch(DB_URL + (transaction ? '/multi-exec' : '/pipeline'), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + DB_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Error('redis ' + r.status);
  return (await r.json()).map(x => x.result);
}
function toObject(v) {
  if (!v) return {};
  if (!Array.isArray(v)) return v;
  const o = {};
  for (let i = 0; i + 1 < v.length; i += 2) o[v[i]] = v[i + 1];
  return o;
}
async function readState() {
  const [round, presses, names] = await redis([['GET', K.round], ['HGETALL', K.presses], ['HGETALL', K.names]]);
  const p = {};
  for (const [pid, t] of Object.entries(toObject(presses))) p[pid] = { t: Number(t) };
  return { round: Number(round) || 1, presses: p, names: toObject(names) };
}
function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  if (typeof req.body === 'string') { try { return Promise.resolve(JSON.parse(req.body)); } catch (e) { return Promise.resolve({}); } }
  return new Promise(resolve => {
    let s = '';
    req.on('data', d => { s += d; });
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}
function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

module.exports = async (req, res) => {
  if (!DB_URL || !DB_TOKEN) return send(res, 500, { error: 'no_db' });
  try {
    if (req.method === 'GET') return send(res, 200, await readState());
    if (req.method !== 'POST') return send(res, 405, { ok: false });
    const at = Date.now();                 // время нажатия ставит сервер
    const b = await readBody(req);
    const isAdmin = b.token === ADMIN_TOKEN;

    if (b.action === 'press') {
      if (!PLAYERS.includes(b.pid)) return send(res, 400, { ok: false });
      await redis([['HSETNX', K.presses, b.pid, String(at)]]);   // засчитывается только первое нажатие
      return send(res, 200, { ok: true });
    }
    if (b.action === 'login') {
      if (String(b.password || '').trim().toLowerCase() !== PASSWORD) return send(res, 401, { ok: false });
      return send(res, 200, { ok: true, token: ADMIN_TOKEN });
    }
    if (b.action === 'name') {
      if (!isAdmin) return send(res, 401, { ok: false });
      const name = String(b.name || '').trim().slice(0, 30);
      if (!TEAMS.includes(b.team) || !name) return send(res, 400, { ok: false });
      await redis([['HSET', K.names, b.team, name]]);
      return send(res, 200, { ok: true });
    }
    if (b.action === 'reset') {
      if (!isAdmin) return send(res, 401, { ok: false });
      await redis([['INCR', K.round], ['DEL', K.presses]], true);
      return send(res, 200, { ok: true });
    }
    return send(res, 400, { ok: false });
  } catch (e) {
    return send(res, 502, { error: 'db_failed' });
  }
};
