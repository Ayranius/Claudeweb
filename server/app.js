import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  Router, HttpError, sendJson, sendFile, readJson, readBody, parseCookies, serveStatic, applySecurityHeaders,
  badRequest, notFound, conflict,
} from './http.js';
import {
  SESSION_COOKIE, createSession, sessionCookie, clearSessionCookie, userFromSession, userFromApiToken, requireRole,
  hashPassword, verifyPassword, dummyVerify, LoginLimiter, clientIp, randomToken, sha256, purgeExpiredSessions, hasRole,
} from './auth.js';
import { RESOURCES, ROLES, ASSET_STATUS, getResource } from './schema.js';
import { listRows, getRow, createRow, updateRow, deleteRow, logActivity, nextAssetTag } from './crud.js';
import {
  checkoutAsset, checkinAsset, auditAsset, bulkAudit, assignLicense, unassignLicense, listAssignments,
  stockMovement, listMovements, offboardEmployee,
} from './actions.js';
import { exportCsv, importCsv, templateCsv } from './importexport.js';
import { dashboard, listActivity, agentReport } from './reports.js';
import { getSettings, transaction } from './db.js';
import { validatePassword } from './validate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const AGENT_DIR = path.join(__dirname, '..', 'agent');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

const SETTINGS_KEYS = {
  company_name: { max: 200 },
  asset_tag_prefix: { max: 20, pattern: /^[A-Za-z0-9\-_/.]*$/ },
  asset_tag_digits: { int: [1, 12] },
  warranty_warn_days: { int: [1, 3650] },
  license_warn_days: { int: [1, 3650] },
};

function publicUser(u) {
  return { id: u.id, username: u.username, display_name: u.display_name, email: u.email, role: u.role, must_change_password: !!u.must_change_password, via: u.via };
}

export function createApp(db, { secureCookies = false, trustProxy = false, logger = console } = {}) {
  const router = new Router();
  const limiter = new LoginLimiter();

  const resourceOr404 = (name) => {
    const res = getResource(name);
    if (!res) throw notFound('Unbekannter Bereich');
    return res;
  };

  // ---------- Auth ----------
  router.post('/api/auth/login', async (ctx) => {
    const body = await readJson(ctx.req);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username || !password) throw badRequest('Benutzername und Passwort angeben');
    limiter.check(ctx.ip, username);
    const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username);
    let ok = false;
    if (user) ok = verifyPassword(password, user.password_hash); else dummyVerify(password);
    if (!ok || !user.active) {
      limiter.fail(ctx.ip, username);
      logActivity(db, null, { entity: 'users', entity_id: user?.id, entity_label: username, action: 'login_failed', details: { ip: ctx.ip } });
      throw new HttpError(401, 'Benutzername oder Passwort falsch');
    }
    limiter.success(ctx.ip, username);
    const token = createSession(db, user.id, ctx.req);
    db.prepare("UPDATE users SET last_login = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(user.id);
    ctx.res.setHeader('Set-Cookie', sessionCookie(token, secureCookies));
    logActivity(db, user, { entity: 'users', entity_id: user.id, entity_label: user.username, action: 'login', details: { ip: ctx.ip } });
    return { user: publicUser({ ...user, via: 'session' }) };
  }, { public: true });

  router.post('/api/auth/logout', (ctx) => {
    if (ctx.user?.sessionHash) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(ctx.user.sessionHash);
    ctx.res.setHeader('Set-Cookie', clearSessionCookie(secureCookies));
    return { ok: true };
  }, { public: true });

  router.get('/api/auth/me', (ctx) => {
    // 200 statt 401, damit der Browser beim Start keinen Konsolenfehler meldet
    if (!ctx.user) return { user: null };
    return { user: publicUser(ctx.user), settings: { company_name: getSettings(db).company_name }, version: pkg.version };
  }, { public: true });

  router.post('/api/auth/password', async (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'Nicht angemeldet');
    const body = await readJson(ctx.req);
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(ctx.user.id);
    if (!verifyPassword(String(body.current_password || ''), row.password_hash)) throw badRequest('Das aktuelle Passwort ist falsch', { fields: { current_password: 'Falsch' } });
    const err = validatePassword(body.new_password);
    if (err) throw badRequest(err, { fields: { new_password: err } });
    if (body.new_password === body.current_password) throw badRequest('Das neue Passwort muss sich vom alten unterscheiden', { fields: { new_password: 'Unverändert' } });
    transaction(db, () => {
      db.prepare("UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(hashPassword(body.new_password), ctx.user.id);
      // Alle anderen Sitzungen beenden
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?').run(ctx.user.id, ctx.user.sessionHash ?? null);
      logActivity(db, ctx.user, { entity: 'users', entity_id: ctx.user.id, entity_label: ctx.user.username, action: 'password_change' });
    });
    return { ok: true };
  }, { public: true });

  // ---------- Metadaten ----------
  router.get('/api/meta', (ctx) => {
    requireRole(ctx.user, 'viewer');
    return { resources: RESOURCES, roles: ROLES, asset_status: ASSET_STATUS, version: pkg.version };
  });

  router.get('/api/dashboard', (ctx) => { requireRole(ctx.user, 'viewer'); return dashboard(db); });
  router.get('/api/activity', (ctx) => { requireRole(ctx.user, 'viewer'); return listActivity(db, ctx.query); });

  // ---------- Globale Suche (z. B. Scanner-Eingabe) ----------
  router.get('/api/search', (ctx) => {
    requireRole(ctx.user, 'viewer');
    const term = String(ctx.query.q || '').trim();
    if (!term) return { results: [] };
    const results = [];
    // Exakter Treffer auf Inventar- oder Seriennummer zuerst
    const exact = db.prepare('SELECT id FROM assets WHERE asset_tag = ? COLLATE NOCASE OR serial = ? COLLATE NOCASE').all(term, term);
    for (const e of exact) results.push({ resource: 'assets', exact: true, ...getRow(db, 'assets', e.id, ctx.user) });
    for (const name of ['assets', 'employees', 'licenses', 'consumables', 'locations', 'models']) {
      const { rows } = listRows(db, name, { q: term, limit: 8 }, ctx.user);
      for (const r of rows) if (!(name === 'assets' && exact.some((e) => e.id === r.id))) results.push({ resource: name, ...r });
    }
    return { results };
  });

  // ---------- Spezielle Endpunkte vor den generischen ----------
  router.get('/api/assets/next-tag', (ctx) => { requireRole(ctx.user, 'viewer'); return { asset_tag: nextAssetTag(db) }; });

  router.post('/api/assets/:id/checkout', async (ctx) => {
    requireRole(ctx.user, 'editor');
    checkoutAsset(db, ctx.params.id, await readJson(ctx.req), ctx.user);
    return getRow(db, 'assets', ctx.params.id, ctx.user);
  });
  router.post('/api/assets/:id/checkin', async (ctx) => {
    requireRole(ctx.user, 'editor');
    checkinAsset(db, ctx.params.id, await readJson(ctx.req), ctx.user);
    return getRow(db, 'assets', ctx.params.id, ctx.user);
  });
  router.post('/api/assets/:id/audit', async (ctx) => {
    requireRole(ctx.user, 'editor');
    auditAsset(db, ctx.params.id, await readJson(ctx.req), ctx.user);
    return getRow(db, 'assets', ctx.params.id, ctx.user);
  });
  router.post('/api/audit/bulk', async (ctx) => {
    requireRole(ctx.user, 'editor');
    return bulkAudit(db, await readJson(ctx.req), ctx.user);
  });
  router.get('/api/assets/:id/licenses', (ctx) => {
    requireRole(ctx.user, 'viewer');
    return db.prepare(`SELECT la.id, la.license_id, l.name, la.assigned_at FROM license_assignments la JOIN licenses l ON l.id = la.license_id
      WHERE la.asset_id = ? ORDER BY l.name`).all(Number(ctx.params.id));
  });
  router.get('/api/employees/:id/licenses', (ctx) => {
    requireRole(ctx.user, 'viewer');
    return db.prepare(`SELECT la.id, la.license_id, l.name, la.assigned_at FROM license_assignments la JOIN licenses l ON l.id = la.license_id
      WHERE la.employee_id = ? ORDER BY l.name`).all(Number(ctx.params.id));
  });
  router.get('/api/employees/:id/consumables', (ctx) => {
    requireRole(ctx.user, 'viewer');
    return db.prepare(`SELECT sm.id, sm.delta, sm.created_at, sm.note, c.id AS consumable_id, c.name FROM stock_movements sm
      JOIN consumables c ON c.id = sm.consumable_id WHERE sm.employee_id = ? ORDER BY sm.id DESC LIMIT 200`).all(Number(ctx.params.id));
  });
  router.post('/api/employees/:id/offboard', async (ctx) => {
    requireRole(ctx.user, 'editor');
    return offboardEmployee(db, ctx.params.id, await readJson(ctx.req), ctx.user);
  });
  router.get('/api/licenses/:id/assignments', (ctx) => { requireRole(ctx.user, 'viewer'); return listAssignments(db, ctx.params.id); });
  router.post('/api/licenses/:id/assignments', async (ctx) => {
    requireRole(ctx.user, 'editor');
    const id = assignLicense(db, ctx.params.id, await readJson(ctx.req), ctx.user);
    ctx.status = 201;
    return { id };
  });
  router.delete('/api/licenses/:id/assignments/:aid', (ctx) => {
    requireRole(ctx.user, 'editor');
    unassignLicense(db, ctx.params.id, ctx.params.aid, ctx.user);
    return { ok: true };
  });
  router.get('/api/consumables/:id/movements', (ctx) => { requireRole(ctx.user, 'viewer'); return listMovements(db, ctx.params.id); });
  router.post('/api/consumables/:id/movements', async (ctx) => {
    requireRole(ctx.user, 'editor');
    return stockMovement(db, ctx.params.id, await readJson(ctx.req), ctx.user);
  });

  // Inventarisierungs-Agent (API-Token mit Rolle Bearbeiter)
  router.post('/api/agent/report', async (ctx) => {
    requireRole(ctx.user, 'editor');
    return agentReport(db, await readJson(ctx.req, 64 * 1024), ctx.user);
  });

  // ---------- CSV ----------
  router.get('/api/:resource/export.csv', (ctx) => {
    requireRole(ctx.user, 'viewer');
    resourceOr404(ctx.params.resource);
    const csv = exportCsv(db, ctx.params.resource, ctx.query, ctx.user);
    return { file: csv, type: 'text/csv; charset=utf-8', name: `${ctx.params.resource}-${new Date().toISOString().slice(0, 10)}.csv` };
  });
  router.get('/api/:resource/template.csv', (ctx) => {
    requireRole(ctx.user, 'viewer');
    resourceOr404(ctx.params.resource);
    return { file: templateCsv(ctx.params.resource), type: 'text/csv; charset=utf-8', name: `vorlage-${ctx.params.resource}.csv` };
  });
  router.post('/api/:resource/import', async (ctx) => {
    requireRole(ctx.user, 'editor');
    resourceOr404(ctx.params.resource);
    const buf = await readBody(ctx.req, 10 * 1024 * 1024);
    const text = buf.toString('utf8');
    return importCsv(db, ctx.params.resource, text, { mode: ctx.query.mode || 'create', dryRun: ctx.query.dry_run === '1' }, ctx.user);
  });

  // ---------- Admin: Benutzer, Tokens, Einstellungen, Backup ----------
  const userCols = 'id, username, display_name, email, role, active, must_change_password, last_login, created_at';
  router.get('/api/admin/users', (ctx) => { requireRole(ctx.user, 'admin'); return db.prepare(`SELECT ${userCols} FROM users ORDER BY username COLLATE NOCASE`).all(); });

  function validateUserInput(body, { creating }) {
    const out = {};
    const errors = {};
    if (creating || body.username !== undefined) {
      const u = String(body.username ?? '').trim();
      if (!/^[A-Za-z0-9._@-]{2,64}$/.test(u)) errors.username = 'Benutzername: 2–64 Zeichen, Buchstaben, Ziffern, . _ @ -';
      out.username = u;
    }
    if (body.display_name !== undefined) out.display_name = String(body.display_name || '').trim().slice(0, 200) || null;
    if (body.email !== undefined) {
      const e = String(body.email || '').trim();
      if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) errors.email = 'Ungültige E-Mail-Adresse';
      out.email = e || null;
    }
    if (creating || body.role !== undefined) {
      if (!ROLES.some((r) => r.value === body.role)) errors.role = 'Ungültige Rolle';
      out.role = body.role;
    }
    if (body.active !== undefined) out.active = body.active ? 1 : 0;
    if (creating || body.password) {
      const err = validatePassword(body.password);
      if (err) errors.password = err;
      else out.password_hash = hashPassword(body.password);
      out.must_change_password = body.must_change_password === false ? 0 : 1;
    }
    if (Object.keys(errors).length) throw badRequest('Bitte die markierten Felder prüfen', { fields: errors });
    return out;
  }

  router.post('/api/admin/users', async (ctx) => {
    requireRole(ctx.user, 'admin');
    const data = validateUserInput(await readJson(ctx.req), { creating: true });
    if (db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(data.username)) throw conflict('Benutzername ist bereits vergeben', { fields: { username: 'Vergeben' } });
    const cols = Object.keys(data);
    const id = Number(db.prepare(`INSERT INTO users (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => data[c])).lastInsertRowid);
    logActivity(db, ctx.user, { entity: 'users', entity_id: id, entity_label: data.username, action: 'create', details: { role: data.role } });
    ctx.status = 201;
    return db.prepare(`SELECT ${userCols} FROM users WHERE id = ?`).get(id);
  });

  const activeAdminCount = () => db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;

  router.put('/api/admin/users/:id', async (ctx) => {
    requireRole(ctx.user, 'admin');
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(ctx.params.id));
    if (!target) throw notFound('Benutzer nicht gefunden');
    const data = validateUserInput(await readJson(ctx.req), { creating: false });
    if (data.username && db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE AND id != ?').get(data.username, target.id)) throw conflict('Benutzername ist bereits vergeben', { fields: { username: 'Vergeben' } });
    const losesAdmin = target.role === 'admin' && target.active && ((data.role && data.role !== 'admin') || data.active === 0);
    if (losesAdmin && activeAdminCount() <= 1) throw conflict('Es muss mindestens ein aktiver Administrator bestehen bleiben');
    if (target.id === ctx.user.id && (data.active === 0 || (data.role && data.role !== 'admin'))) throw conflict('Sie können sich nicht selbst deaktivieren oder herabstufen');
    transaction(db, () => {
      const cols = Object.keys(data);
      if (cols.length) db.prepare(`UPDATE users SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`).run(...cols.map((c) => data[c]), target.id);
      if (data.password_hash || data.active === 0 || data.role) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
      if (data.active === 0) db.prepare('DELETE FROM api_tokens WHERE user_id = ?').run(target.id);
      const logged = { ...data };
      if (logged.password_hash) { delete logged.password_hash; logged.password = 'zurückgesetzt'; }
      logActivity(db, ctx.user, { entity: 'users', entity_id: target.id, entity_label: target.username, action: 'update', details: logged });
    });
    return db.prepare(`SELECT ${userCols} FROM users WHERE id = ?`).get(target.id);
  });

  router.delete('/api/admin/users/:id', (ctx) => {
    requireRole(ctx.user, 'admin');
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(ctx.params.id));
    if (!target) throw notFound('Benutzer nicht gefunden');
    if (target.id === ctx.user.id) throw conflict('Sie können sich nicht selbst löschen');
    if (target.role === 'admin' && target.active && activeAdminCount() <= 1) throw conflict('Der letzte Administrator kann nicht gelöscht werden');
    db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
    logActivity(db, ctx.user, { entity: 'users', entity_id: target.id, entity_label: target.username, action: 'delete' });
    return { ok: true };
  });

  // API-Tokens gehören dem angemeldeten Benutzer
  router.get('/api/tokens', (ctx) => {
    requireRole(ctx.user, 'viewer');
    return db.prepare('SELECT id, name, prefix, created_at, last_used, expires_at FROM api_tokens WHERE user_id = ? ORDER BY id DESC').all(ctx.user.id);
  });
  router.post('/api/tokens', async (ctx) => {
    requireRole(ctx.user, 'viewer');
    if (ctx.user.via !== 'session') throw new HttpError(403, 'API-Tokens können nur in der Weboberfläche erstellt werden');
    const body = await readJson(ctx.req);
    const name = String(body.name || '').trim();
    if (!name || name.length > 100) throw badRequest('Bitte einen Namen (max. 100 Zeichen) angeben', { fields: { name: 'Pflichtfeld' } });
    let expires = null;
    if (body.expires_days) {
      const d = Number(body.expires_days);
      if (!Number.isInteger(d) || d < 1 || d > 3650) throw badRequest('Gültigkeit: 1–3650 Tage');
      expires = new Date(Date.now() + d * 86400000).toISOString();
    }
    const token = `inv_${randomToken(32)}`;
    const id = Number(db.prepare('INSERT INTO api_tokens(user_id, name, token_hash, prefix, expires_at) VALUES (?,?,?,?,?)').run(ctx.user.id, name, sha256(token), token.slice(0, 10), expires).lastInsertRowid);
    logActivity(db, ctx.user, { entity: 'api_tokens', entity_id: id, entity_label: name, action: 'create' });
    ctx.status = 201;
    return { id, name, token, expires_at: expires };
  });
  router.delete('/api/tokens/:id', (ctx) => {
    requireRole(ctx.user, 'viewer');
    const r = db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').run(Number(ctx.params.id), ctx.user.id);
    if (!r.changes) throw notFound('Token nicht gefunden');
    logActivity(db, ctx.user, { entity: 'api_tokens', entity_id: Number(ctx.params.id), action: 'delete' });
    return { ok: true };
  });

  router.get('/api/admin/settings', (ctx) => { requireRole(ctx.user, 'admin'); return getSettings(db); });
  router.put('/api/admin/settings', async (ctx) => {
    requireRole(ctx.user, 'admin');
    const body = await readJson(ctx.req);
    const errors = {};
    const updates = {};
    for (const [k, rule] of Object.entries(SETTINGS_KEYS)) {
      if (body[k] === undefined) continue;
      const v = String(body[k]).trim();
      if (rule.max && v.length > rule.max) errors[k] = `Höchstens ${rule.max} Zeichen`;
      else if (rule.pattern && !rule.pattern.test(v)) errors[k] = 'Ungültige Zeichen';
      else if (rule.int && !(/^\d+$/.test(v) && Number(v) >= rule.int[0] && Number(v) <= rule.int[1])) errors[k] = `Zahl von ${rule.int[0]} bis ${rule.int[1]}`;
      else updates[k] = v;
    }
    if (Object.keys(errors).length) throw badRequest('Bitte die markierten Felder prüfen', { fields: errors });
    transaction(db, () => {
      const up = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      for (const [k, v] of Object.entries(updates)) up.run(k, v);
      logActivity(db, ctx.user, { entity: 'settings', action: 'update', details: updates });
    });
    return getSettings(db);
  });

  router.get('/api/admin/backup', (ctx) => {
    requireRole(ctx.user, 'admin');
    const tmp = path.join(os.tmpdir(), `inventar-backup-${process.pid}-${Date.now()}.sqlite`);
    try {
      db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      const buf = fs.readFileSync(tmp);
      logActivity(db, ctx.user, { entity: 'settings', action: 'backup', details: { bytes: buf.length } });
      return { file: buf, type: 'application/vnd.sqlite3', name: `inventar-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.sqlite` };
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });

  router.get('/api/health', () => ({ ok: true, version: pkg.version }), { public: true });

  // ---------- Generisches CRUD (zuletzt registrieren, da Platzhalter-Routen) ----------
  router.get('/api/:resource', (ctx) => {
    requireRole(ctx.user, 'viewer');
    resourceOr404(ctx.params.resource);
    return listRows(db, ctx.params.resource, ctx.query, ctx.user);
  });
  router.get('/api/:resource/:id', (ctx) => {
    requireRole(ctx.user, 'viewer');
    resourceOr404(ctx.params.resource);
    return getRow(db, ctx.params.resource, ctx.params.id, ctx.user);
  });
  router.post('/api/:resource', async (ctx) => {
    requireRole(ctx.user, 'editor');
    resourceOr404(ctx.params.resource);
    const id = createRow(db, ctx.params.resource, await readJson(ctx.req), ctx.user);
    ctx.status = 201;
    return getRow(db, ctx.params.resource, id, ctx.user);
  });
  router.put('/api/:resource/:id', async (ctx) => {
    requireRole(ctx.user, 'editor');
    resourceOr404(ctx.params.resource);
    const id = updateRow(db, ctx.params.resource, ctx.params.id, await readJson(ctx.req), ctx.user);
    return getRow(db, ctx.params.resource, id, ctx.user);
  });
  router.patch('/api/:resource/:id', async (ctx) => {
    requireRole(ctx.user, 'editor');
    resourceOr404(ctx.params.resource);
    const id = updateRow(db, ctx.params.resource, ctx.params.id, await readJson(ctx.req), ctx.user);
    return getRow(db, ctx.params.resource, id, ctx.user);
  });
  router.delete('/api/:resource/:id', (ctx) => {
    // Stammdaten löschen dürfen Bearbeiter, Geräte/Lizenzen nur Admins (Revisionssicherheit)
    const res = resourceOr404(ctx.params.resource);
    requireRole(ctx.user, ['assets', 'licenses', 'employees'].includes(ctx.params.resource) ? 'admin' : 'editor');
    deleteRow(db, ctx.params.resource, ctx.params.id, ctx.user);
    return { ok: true, message: `${res.singular} gelöscht` };
  });

  // ---------- Request-Verarbeitung ----------
  async function handle(req, res) {
    applySecurityHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Methode nicht erlaubt' });
      if (pathname.startsWith('/agent/')) {
        // Agent-Skripte zum Herunterladen
        const name = pathname.slice('/agent/'.length);
        if (/^[\w.-]+$/.test(name) && fs.existsSync(path.join(AGENT_DIR, name))) {
          return sendFile(res, 200, fs.readFileSync(path.join(AGENT_DIR, name)), 'text/plain; charset=utf-8', name);
        }
      }
      if (serveStatic(PUBLIC_DIR, req, res)) return;
      // SPA-Fallback
      req.url = '/index.html';
      if (serveStatic(PUBLIC_DIR, req, res)) return;
      return sendJson(res, 404, { error: 'Nicht gefunden' });
    }

    const ctx = {
      req, res, status: 200,
      ip: trustProxy && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : clientIp(req),
      query: Object.fromEntries(url.searchParams),
      user: null,
    };
    try {
      const auth = req.headers.authorization || '';
      if (auth.startsWith('Bearer ')) {
        ctx.user = userFromApiToken(db, auth.slice(7).trim());
        if (!ctx.user) throw new HttpError(401, 'Ungültiges oder abgelaufenes API-Token');
      } else {
        ctx.user = userFromSession(db, parseCookies(req.headers.cookie)[SESSION_COOKIE]);
        // CSRF-Schutz: Zustandsändernde Anfragen per Cookie benötigen einen eigenen Header,
        // den ein fremdes Formular/Bild nicht setzen kann (zusätzlich zu SameSite=Strict).
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-requested-with'] !== 'inventar') {
          throw new HttpError(403, 'Fehlender CSRF-Header (X-Requested-With)');
        }
      }
      const m = router.match(req.method, pathname);
      if (!m) throw notFound('Unbekannter Endpunkt');
      if (m.methodNotAllowed) throw new HttpError(405, 'Methode nicht erlaubt');
      const result = await m.handler({ ...ctx, params: m.params, get status() { return ctx.status; }, set status(v) { ctx.status = v; } });
      if (result && result.file !== undefined) return sendFile(res, 200, result.file, result.type, result.name);
      return sendJson(res, ctx.status, result ?? { ok: true });
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { error: err.message, ...(err.details ? { details: err.details } : {}) });
      }
      if (/UNIQUE constraint failed/i.test(err?.message || '')) return sendJson(res, 409, { error: 'Doppelter Eintrag' });
      if (/FOREIGN KEY constraint failed/i.test(err?.message || '')) return sendJson(res, 409, { error: 'Eintrag wird noch verwendet' });
      logger.error?.(`[${new Date().toISOString()}] ${req.method} ${pathname}:`, err);
      return sendJson(res, 500, { error: 'Interner Serverfehler' });
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      logger.error?.(e);
      if (!res.headersSent) sendJson(res, 500, { error: 'Interner Serverfehler' });
      else res.end();
    });
  });
  server.headersTimeout = 30_000;
  server.requestTimeout = 120_000;

  const purge = setInterval(() => purgeExpiredSessions(db), 60 * 60 * 1000);
  purge.unref();
  server.on('close', () => clearInterval(purge));
  return server;
}

export { hasRole };
