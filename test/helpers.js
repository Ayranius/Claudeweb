import { openDatabase } from '../server/db.js';
import { createApp } from '../server/app.js';
import { hashPassword } from '../server/auth.js';

export async function startServer() {
  const db = openDatabase(':memory:');
  const insert = db.prepare('INSERT INTO users(username, display_name, role, password_hash) VALUES (?,?,?,?)');
  insert.run('admin', 'Admin', 'admin', hashPassword('admin-pass-123'));
  insert.run('editor', 'Editor', 'editor', hashPassword('editor-pass-123'));
  insert.run('viewer', 'Viewer', 'viewer', hashPassword('viewer-pass-123'));
  const server = createApp(db, { logger: { error: () => {} } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, server, base, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

export function client(base) {
  let cookie = '';
  async function request(method, url, body, { headers = {}, raw = false, csrf = true } = {}) {
    const h = { ...headers };
    if (cookie) h.Cookie = cookie;
    if (csrf) h['X-Requested-With'] = 'inventar';
    let payload;
    if (body !== undefined) {
      if (typeof body === 'string') { payload = body; h['Content-Type'] ??= 'text/csv'; }
      else { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    }
    const res = await fetch(base + url, { method, headers: h, body: payload });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    if (raw) return res;
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  return {
    request,
    get: (u, o) => request('GET', u, undefined, o),
    post: (u, b, o) => request('POST', u, b ?? {}, o),
    put: (u, b, o) => request('PUT', u, b, o),
    del: (u, o) => request('DELETE', u, undefined, o),
    login: async (username, password) => {
      const r = await request('POST', '/api/auth/login', { username, password });
      if (r.status !== 200) throw new Error(`Login fehlgeschlagen: ${JSON.stringify(r.data)}`);
      return r;
    },
    get cookie() { return cookie; },
  };
}

/** Legt Grunddaten an und gibt die IDs zurück. */
export async function baseData(c) {
  const cat = (await c.post('/api/categories', { name: 'Notebook', audit_interval_months: 12 })).data.id;
  const man = (await c.post('/api/manufacturers', { name: 'Dell' })).data.id;
  const model = (await c.post('/api/models', { name: 'Latitude 5440', manufacturer_id: man, category_id: cat, depreciation_months: 36 })).data.id;
  const loc = (await c.post('/api/locations', { name: 'Lager' })).data.id;
  const emp = (await c.post('/api/employees', { first_name: 'Anna', last_name: 'Schneider', email: 'anna@example.com', personnel_number: '1001', location_id: loc })).data.id;
  return { cat, man, model, loc, emp };
}
