import crypto from 'node:crypto';
import { HttpError, forbidden } from './http.js';

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 64;
export const SESSION_COOKIE = 'inv_session';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 Stunden, gleitend

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, KEYLEN, SCRYPT_PARAMS);
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT_PARAMS.maxmem,
  });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// Damit Anmeldeversuche mit unbekanntem Benutzernamen genauso lange dauern.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));
export function dummyVerify(password) { verifyPassword(password, DUMMY_HASH); }

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function generatePassword() {
  // 16 Zeichen, ohne leicht verwechselbare Zeichen
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(16);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

export function createSession(db, userId, req) {
  const token = randomToken();
  const now = new Date();
  db.prepare('INSERT INTO sessions(token_hash, user_id, created_at, expires_at, ip, user_agent) VALUES (?,?,?,?,?,?)').run(
    sha256(token), userId, now.toISOString(), new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    clientIp(req), String(req.headers['user-agent'] || '').slice(0, 300),
  );
  return token;
}

export function sessionCookie(token, secure, maxAgeMs = SESSION_TTL_MS) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(secure) {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

const USER_COLS = 'u.id, u.username, u.display_name, u.email, u.role, u.active, u.must_change_password';

export function userFromSession(db, token) {
  if (!token) return null;
  const hash = sha256(token);
  const row = db.prepare(`SELECT ${USER_COLS}, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(hash);
  if (!row) return null;
  const now = Date.now();
  if (Date.parse(row.expires_at) < now || !row.active) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
    return null;
  }
  // Gleitendes Ablaufdatum: höchstens einmal pro Minute aktualisieren
  if (Date.parse(row.expires_at) - now < SESSION_TTL_MS - 60_000) {
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(new Date(now + SESSION_TTL_MS).toISOString(), hash);
  }
  delete row.expires_at;
  row.via = 'session';
  row.sessionHash = hash;
  return row;
}

export function userFromApiToken(db, token) {
  if (!token || !token.startsWith('inv_')) return null;
  const row = db.prepare(`SELECT ${USER_COLS}, t.id AS token_id, t.expires_at FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?`).get(sha256(token));
  if (!row || !row.active) return null;
  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) return null;
  db.prepare("UPDATE api_tokens SET last_used = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(row.token_id);
  delete row.expires_at;
  row.via = 'token';
  return row;
}

export function purgeExpiredSessions(db) {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
}

const ROLE_RANK = { viewer: 1, editor: 2, admin: 3 };
export function hasRole(user, role) {
  return !!user && (ROLE_RANK[user.role] || 0) >= ROLE_RANK[role];
}
export function requireRole(user, role) {
  if (!user) throw new HttpError(401, 'Nicht angemeldet');
  if (user.must_change_password && user.via === 'session') throw new HttpError(403, 'Bitte zuerst das Passwort ändern', { code: 'must_change_password' });
  if (!hasRole(user, role)) throw forbidden();
}

export function clientIp(req) {
  return req.socket?.remoteAddress || '';
}

// Einfache Begrenzung fehlgeschlagener Anmeldungen (pro IP und pro Benutzername).
export class LoginLimiter {
  // Pro Benutzername streng, pro IP großzügiger (mehrere Mitarbeiter hinter einem NAT)
  constructor({ maxPerUser = 10, maxPerIp = 50, windowMs = 15 * 60 * 1000 } = {}) {
    this.maxPerUser = maxPerUser;
    this.maxPerIp = maxPerIp;
    this.windowMs = windowMs;
    this.hits = new Map();
  }
  _keys(ip, username) { return [`ip:${ip}`, `user:${String(username).toLowerCase()}`]; }
  _count(key, now) {
    const list = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (list.length) this.hits.set(key, list); else this.hits.delete(key);
    return list;
  }
  check(ip, username) {
    const now = Date.now();
    for (const key of this._keys(ip, username)) {
      const list = this._count(key, now);
      if (list.length >= (key.startsWith('ip:') ? this.maxPerIp : this.maxPerUser)) {
        const retry = Math.ceil((this.windowMs - (now - list[0])) / 1000);
        throw new HttpError(429, `Zu viele fehlgeschlagene Anmeldeversuche. Bitte in ${Math.ceil(retry / 60)} Minuten erneut versuchen.`);
      }
    }
  }
  fail(ip, username) {
    const now = Date.now();
    for (const key of this._keys(ip, username)) {
      const list = this._count(key, now);
      list.push(now);
      this.hits.set(key, list);
    }
    if (this.hits.size > 10000) this.hits.clear(); // Schutz vor Speicherwachstum
  }
  success(ip, username) {
    this.hits.delete(`user:${String(username).toLowerCase()}`);
  }
}
