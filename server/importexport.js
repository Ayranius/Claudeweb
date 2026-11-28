import { RESOURCES, storedFields } from './schema.js';
import { listRows, createRow, updateRow, displayExpr, q } from './crud.js';
import { toCsv, parseCsv } from './csv.js';
import { transaction } from './db.js';
import { badRequest, HttpError } from './http.js';

function exportValue(field, row) {
  const v = row[field.name];
  if (field.type === 'ref') return row[field.name + '_label'] ?? '';
  if (field.type === 'enum') return field.options.find((o) => o.value === v)?.label ?? v ?? '';
  if (field.type === 'bool') return v ? 'Ja' : 'Nein';
  if ((field.type === 'money' || field.type === 'number') && v != null) return String(v).replace('.', ',');
  return v ?? '';
}

export function exportCsv(db, resName, query, user) {
  const res = RESOURCES[resName];
  const fields = storedFields(res);
  const { rows } = listRows(db, resName, { ...query, limit: 100000, offset: 0 }, user, { maxLimit: 100000 });
  const headers = ['ID', ...fields.map((f) => f.label)];
  const extra = resName === 'assets' ? ['Kategorie', 'Hersteller', 'Restbuchwert (€)'] : resName === 'licenses' ? ['Belegte Plätze'] : [];
  const data = rows.map((r) => {
    const line = [r.id, ...fields.map((f) => exportValue(f, r))];
    if (resName === 'assets') line.push(r.category_label ?? '', r.manufacturer_label ?? '', r.book_value == null ? '' : String(r.book_value).replace('.', ','));
    if (resName === 'licenses') line.push(r.seats_used);
    return line;
  });
  return toCsv([...headers, ...extra], data);
}

export function templateCsv(resName) {
  const res = RESOURCES[resName];
  const fields = storedFields(res).filter((f) => !f.readonly);
  return toCsv(fields.map((f) => f.label), []);
}

// Schlüssel, über die beim „Aktualisieren“-Modus ein bestehender Datensatz gefunden wird
const MATCH_KEYS = {
  assets: ['asset_tag', 'serial'],
  employees: ['personnel_number', 'email'],
  manufacturers: ['name'], suppliers: ['name'], categories: ['name'],
};

function resolveRef(db, field, value, cache) {
  const key = `${field.ref}:${value.toLowerCase()}`;
  if (cache.has(key)) return cache.get(key);
  const target = field.ref;
  let matches = db.prepare(`SELECT t.id FROM ${q(target)} t WHERE ${displayExpr(target, 't')} = ? COLLATE NOCASE LIMIT 2`).all(value);
  if (matches.length === 0 && target === 'employees') matches = db.prepare('SELECT id FROM employees WHERE email = ? COLLATE NOCASE OR personnel_number = ? COLLATE NOCASE LIMIT 2').all(value, value);
  if (matches.length === 0 && target === 'assets') matches = db.prepare('SELECT id FROM assets WHERE asset_tag = ? COLLATE NOCASE OR serial = ? COLLATE NOCASE LIMIT 2').all(value, value);
  if (matches.length === 0 && /^\d+$/.test(value)) matches = db.prepare(`SELECT id FROM ${q(target)} WHERE id = ?`).all(Number(value));
  let result;
  if (matches.length === 1) result = { id: matches[0].id };
  else if (matches.length > 1) result = { error: `„${value}“ ist nicht eindeutig` };
  else result = { error: `„${value}“ wurde nicht gefunden (${RESOURCES[target].label})` };
  cache.set(key, result);
  return result;
}

export function importCsv(db, resName, text, { mode = 'create', dryRun = false } = {}, user) {
  const res = RESOURCES[resName];
  if (!['create', 'upsert'].includes(mode)) throw badRequest('Unbekannter Importmodus');
  let table;
  try { table = parseCsv(text); } catch (e) { throw badRequest(e.message); }
  if (table.length < 2) throw badRequest('Die CSV-Datei enthält keine Datenzeilen');
  if (table.length > 20001) throw badRequest('Höchstens 20.000 Zeilen pro Import');
  const fields = storedFields(res).filter((f) => !f.readonly);
  const header = table[0].map((h) => h.trim().toLowerCase());
  const mapping = header.map((h) => fields.find((f) => f.name.toLowerCase() === h || f.label.toLowerCase() === h) || null);
  const unknown = table[0].filter((h, i) => !mapping[i] && h.trim() && h.trim().toLowerCase() !== 'id');
  if (!mapping.some(Boolean)) throw badRequest('Keine Spalte der CSV-Datei passt zu einem bekannten Feld', { unknown_columns: unknown });
  const idCol = header.indexOf('id');

  const errors = [];
  let created = 0;
  let updated = 0;
  const cache = new Map();

  const run = () => {
    for (let r = 1; r < table.length; r++) {
      const line = table[r];
      const input = {};
      const rowErrors = [];
      mapping.forEach((f, i) => {
        if (!f) return;
        const raw = (line[i] ?? '').trim();
        if (f.type === 'ref' && raw !== '') {
          const ref = resolveRef(db, f, raw, cache);
          if (ref.error) rowErrors.push(`${f.label}: ${ref.error}`);
          else input[f.name] = ref.id;
        } else {
          input[f.name] = raw;
        }
      });
      if (rowErrors.length) { errors.push({ row: r + 1, errors: rowErrors }); continue; }
      let existingId = null;
      if (mode === 'upsert') {
        if (idCol >= 0 && /^\d+$/.test((line[idCol] || '').trim())) {
          existingId = db.prepare(`SELECT id FROM ${q(resName)} WHERE id = ?`).get(Number(line[idCol].trim()))?.id ?? null;
        }
        for (const key of MATCH_KEYS[resName] || []) {
          if (existingId || !input[key]) continue;
          existingId = db.prepare(`SELECT id FROM ${q(resName)} WHERE ${q(key)} = ? COLLATE NOCASE`).get(String(input[key]).trim())?.id ?? null;
        }
      }
      try {
        if (existingId) {
          // Leere Zellen überschreiben beim Aktualisieren nichts
          for (const k of Object.keys(input)) if (input[k] === '') delete input[k];
          updateRow(db, resName, existingId, input, user);
          updated++;
        } else {
          for (const k of Object.keys(input)) if (input[k] === '') delete input[k];
          createRow(db, resName, input, user, { logDetails: { source: 'csv-import' } });
          created++;
        }
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        const fieldErrors = e.details?.fields ? Object.values(e.details.fields) : [e.message];
        errors.push({ row: r + 1, errors: fieldErrors });
      }
    }
    if (errors.length || dryRun) throw new RollbackSignal();
  };

  try {
    transaction(db, run);
  } catch (e) {
    if (!(e instanceof RollbackSignal)) throw e;
  }
  return {
    ok: errors.length === 0,
    dry_run: dryRun,
    // Bei Fehlern wird nichts gespeichert (alles oder nichts)
    committed: errors.length === 0 && !dryRun,
    rows: table.length - 1,
    created, updated,
    errors: errors.slice(0, 200),
    error_count: errors.length,
    unknown_columns: unknown,
  };
}

class RollbackSignal extends Error {}
