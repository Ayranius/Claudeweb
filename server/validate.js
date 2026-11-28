import { isIP } from 'node:net';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DE_DATE_RE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOSTNAME_RE = /^(?=.{1,253}$)([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

export const MAX_TEXT = 500;
export const MAX_TEXTAREA = 10000;

export function isValidDate(s) {
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d && y >= 1900 && y <= 2200;
}

export function normalizeDate(v) {
  const s = String(v).trim();
  const de = DE_DATE_RE.exec(s);
  if (de) {
    const iso = `${de[3]}-${de[2].padStart(2, '0')}-${de[1].padStart(2, '0')}`;
    return isValidDate(iso) ? iso : null;
  }
  // ISO-Zeitstempel auf Datum kürzen
  const isoPart = s.length > 10 && /^\d{4}-\d{2}-\d{2}T/.test(s) ? s.slice(0, 10) : s;
  return isValidDate(isoPart) ? isoPart : null;
}

export function normalizeMac(v) {
  const hex = String(v).replace(/[^0-9a-fA-F]/g, '');
  if (hex.length !== 12) return null;
  if (String(v).replace(/[0-9a-fA-F:.\-\s]/g, '') !== '') return null;
  return hex.toUpperCase().match(/.{2}/g).join(':');
}

function parseNumber(v) {
  if (typeof v === 'number') return v;
  let s = String(v).trim().replace(/\s|€/g, '');
  // Deutsches Format: 1.234,56 → 1234.56
  // (nur eindeutig, wenn ein Komma folgt oder mehrere Tausenderpunkte vorkommen)
  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s) || /^-?\d{1,3}(\.\d{3}){2,}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d+,\d+$/.test(s)) s = s.replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}

const TRUE_VALUES = new Set(['1', 'true', 'ja', 'yes', 'y', 'x', 'on', 'wahr']);
const FALSE_VALUES = new Set(['0', 'false', 'nein', 'no', 'n', '', 'off', 'falsch']);

/**
 * Wandelt einen Eingabewert anhand der Felddefinition in den Speicherwert um.
 * Gibt { value } oder { error } zurück. Leere Werte werden zu null.
 */
export function coerceField(field, raw) {
  if (raw === undefined) return { skip: true };
  const empty = raw === null || (typeof raw === 'string' && raw.trim() === '');
  if (field.type === 'bool') {
    if (typeof raw === 'boolean') return { value: raw ? 1 : 0 };
    if (raw === null) return { value: 0 };
    const s = String(raw).trim().toLowerCase();
    if (TRUE_VALUES.has(s)) return { value: 1 };
    if (FALSE_VALUES.has(s)) return { value: 0 };
    return { error: 'muss Ja oder Nein sein' };
  }
  if (empty) {
    if (field.required) return { error: 'ist ein Pflichtfeld' };
    return { value: null };
  }
  if (typeof raw === 'object') return { error: 'hat einen ungültigen Typ' };
  const s = String(raw).trim();
  switch (field.type) {
    case 'text': case 'secret':
      if (s.length > MAX_TEXT) return { error: `darf höchstens ${MAX_TEXT} Zeichen lang sein` };
      return { value: s };
    case 'textarea':
      if (String(raw).length > MAX_TEXTAREA) return { error: `darf höchstens ${MAX_TEXTAREA} Zeichen lang sein` };
      return { value: String(raw).replace(/\r\n/g, '\n').trim() };
    case 'email':
      if (!EMAIL_RE.test(s) || s.length > 254) return { error: 'ist keine gültige E-Mail-Adresse' };
      return { value: s.toLowerCase() };
    case 'url': {
      let u;
      try { u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`); } catch { return { error: 'ist keine gültige URL' }; }
      if (!['http:', 'https:'].includes(u.protocol)) return { error: 'muss mit http:// oder https:// beginnen' };
      return { value: u.toString() };
    }
    case 'hostname':
      if (!HOSTNAME_RE.test(s)) return { error: 'ist kein gültiger Hostname' };
      return { value: s.toLowerCase() };
    case 'ip':
      if (!isIP(s)) return { error: 'ist keine gültige IPv4-/IPv6-Adresse' };
      return { value: s.toLowerCase() };
    case 'mac': {
      const mac = normalizeMac(s);
      if (!mac) return { error: 'ist keine gültige MAC-Adresse' };
      return { value: mac };
    }
    case 'date': {
      const d = normalizeDate(s);
      if (!d) return { error: 'ist kein gültiges Datum (JJJJ-MM-TT oder TT.MM.JJJJ)' };
      return { value: d };
    }
    case 'int': case 'ref': {
      const n = parseNumber(raw);
      if (!Number.isInteger(n)) return { error: field.type === 'ref' ? 'ist keine gültige ID' : 'muss eine ganze Zahl sein' };
      if (field.type === 'ref' && n <= 0) return { error: 'ist keine gültige ID' };
      return checkRange(field, n);
    }
    case 'number': case 'money': {
      const n = parseNumber(raw);
      if (!Number.isFinite(n)) return { error: 'muss eine Zahl sein' };
      return checkRange(field, field.type === 'money' ? Math.round(n * 100) / 100 : n);
    }
    case 'enum': {
      const opt = field.options.find((o) => o.value === s || o.label.toLowerCase() === s.toLowerCase());
      if (!opt) return { error: `muss einer der Werte ${field.options.map((o) => o.label).join(', ')} sein` };
      return { value: opt.value };
    }
    default:
      return { error: 'unbekannter Feldtyp' };
  }
}

function checkRange(field, n) {
  if (field.min !== undefined && n < field.min) return { error: `muss mindestens ${field.min} sein` };
  if (field.max !== undefined && n > field.max) return { error: `darf höchstens ${field.max} sein` };
  return { value: n };
}

export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return 'Das Passwort muss mindestens 10 Zeichen lang sein.';
  if (pw.length > 200) return 'Das Passwort ist zu lang.';
  return null;
}
