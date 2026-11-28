import { RESOURCES, storedFields, getResource } from './schema.js';
import { coerceField } from './validate.js';
import { badRequest, notFound, conflict } from './http.js';
import { transaction, getSettings } from './db.js';
import { hasRole } from './auth.js';

export const q = (name) => `"${String(name).replace(/"/g, '""')}"`;

export function displayExpr(resName, alias) {
  return RESOURCES[resName].display.replaceAll('{t}', alias);
}

/** SELECT-Grundgerüst inkl. Anzeigenamen aller Referenzfelder (<feld>_label). */
export function baseSelect(resName) {
  const res = RESOURCES[resName];
  const cols = ['t.*'];
  const joins = [];
  const labelExprs = {};
  storedFields(res).forEach((f, i) => {
    if (f.type !== 'ref') return;
    const alias = `r${i}`;
    joins.push(`LEFT JOIN ${q(f.ref)} ${alias} ON ${alias}.id = t.${q(f.name)}`);
    const expr = displayExpr(f.ref, alias);
    labelExprs[f.name] = expr;
    cols.push(`${expr} AS ${q(f.name + '_label')}`);
  });
  cols.push(`${displayExpr(resName, 't')} AS _label`);
  return { sql: `SELECT ${cols.join(', ')} FROM ${q(resName)} t ${joins.join(' ')}`, labelExprs };
}

export function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

/** Entfernt Felder, die der Benutzer nicht sehen darf (z. B. Lizenzschlüssel). */
export function redact(resName, row, user) {
  if (!row) return row;
  const res = RESOURCES[resName];
  for (const f of res.fields) {
    if (f.type === 'secret' && !hasRole(user, 'editor') && row[f.name] != null) row[f.name] = '••••••••';
  }
  return row;
}

const EXTRA_LIST_COLS = {
  licenses: "(SELECT COUNT(*) FROM license_assignments la WHERE la.license_id = t.id) AS seats_used",
  models: "(SELECT COUNT(*) FROM assets a WHERE a.model_id = t.id) AS asset_count",
  locations: "(SELECT COUNT(*) FROM assets a WHERE a.location_id = t.id) AS asset_count",
  employees: "(SELECT COUNT(*) FROM assets a WHERE a.employee_id = t.id) AS asset_count",
  categories: "(SELECT COUNT(*) FROM assets a JOIN models m ON m.id = a.model_id WHERE m.category_id = t.id) AS asset_count",
  assets: [
    '(SELECT m.depreciation_months FROM models m WHERE m.id = t.model_id) AS depreciation_months',
    '(SELECT m.category_id FROM models m WHERE m.id = t.model_id) AS category_id',
    '(SELECT c.name FROM models m JOIN categories c ON c.id = m.category_id WHERE m.id = t.model_id) AS category_label',
    '(SELECT mf.name FROM models m JOIN manufacturers mf ON mf.id = m.manufacturer_id WHERE m.id = t.model_id) AS manufacturer_label',
  ].join(', '),
  consumables: 't.quantity * t.unit_cost AS stock_value',
};

// Zusätzliche, fachliche Filter (über die generischen Feldfilter hinaus)
function specialFilters(resName, query, where, params) {
  const today = new Date().toISOString().slice(0, 10);
  const days = (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 3650 ? n : null;
  };
  if (resName === 'assets') {
    if (query.warranty_expiring !== undefined) {
      const d = days(query.warranty_expiring);
      if (d === null) throw badRequest('warranty_expiring muss eine Anzahl Tage sein');
      where.push("t.warranty_until IS NOT NULL AND t.warranty_until >= ? AND t.warranty_until <= date(?, '+' || ? || ' days') AND t.status NOT IN ('retired','lost')");
      params.push(today, today, d);
    }
    if (query.audit_due !== undefined) {
      where.push("t.next_audit IS NOT NULL AND t.next_audit <= ? AND t.status NOT IN ('retired','lost')");
      params.push(today);
    }
    if (query.overdue_checkin !== undefined) {
      where.push("t.expected_checkin IS NOT NULL AND t.expected_checkin < ? AND t.employee_id IS NOT NULL");
      params.push(today);
    }
    if (query.category_id !== undefined) {
      where.push('t.model_id IN (SELECT id FROM models WHERE category_id = ?)');
      params.push(Number(query.category_id));
    }
    if (query.active_only !== undefined) {
      where.push("t.status NOT IN ('retired','lost')");
    }
  }
  if (resName === 'licenses' && query.expiring !== undefined) {
    const d = days(query.expiring);
    if (d === null) throw badRequest('expiring muss eine Anzahl Tage sein');
    where.push("t.expiration_date IS NOT NULL AND t.expiration_date <= date(?, '+' || ? || ' days')");
    params.push(today, d);
  }
  if (resName === 'consumables' && query.low_stock !== undefined) {
    where.push('t.min_quantity > 0 AND t.quantity <= t.min_quantity');
  }
}

export function listRows(db, resName, query, user, { maxLimit = 500 } = {}) {
  const res = RESOURCES[resName];
  const { sql, labelExprs } = baseSelect(resName);
  const fields = storedFields(res);
  const where = [];
  const params = [];

  const search = typeof query.q === 'string' ? query.q.trim() : '';
  if (search) {
    // Jedes Suchwort muss in mindestens einem durchsuchbaren Feld vorkommen
    const exprs = fields.filter((f) => f.searchable).map((f) => `t.${q(f.name)}`);
    for (const f of fields) if (f.type === 'ref' && f.list) exprs.push(labelExprs[f.name]);
    for (const word of search.split(/\s+/).slice(0, 8)) {
      const like = `%${escapeLike(word)}%`;
      where.push('(' + exprs.map((e) => `${e} LIKE ? ESCAPE '\\'`).join(' OR ') + ')');
      for (let i = 0; i < exprs.length; i++) params.push(like);
    }
  }

  for (const f of fields) {
    const key = `f_${f.name}`;
    if (query[key] === undefined || query[key] === '') continue;
    const raw = query[key];
    if (raw === 'null') { where.push(`t.${q(f.name)} IS NULL`); continue; }
    if (raw === 'notnull') { where.push(`t.${q(f.name)} IS NOT NULL`); continue; }
    const values = String(raw).split(',').slice(0, 50);
    const coerced = [];
    for (const v of values) {
      const r = coerceField({ ...f, required: false }, v);
      if (r.error) throw badRequest(`Filter ${f.label} ${r.error}`);
      coerced.push(r.value);
    }
    where.push(`t.${q(f.name)} IN (${coerced.map(() => '?').join(',')})`);
    params.push(...coerced);
  }
  specialFilters(resName, query, where, params);

  // Sortierung nur über bekannte Spalten
  let sort = typeof query.sort === 'string' && query.sort ? query.sort : res.defaultSort;
  let dir = 'ASC';
  if (sort.startsWith('-')) { dir = 'DESC'; sort = sort.slice(1); }
  const sortable = new Set([...fields.map((f) => f.name), 'id', 'created_at', 'updated_at']);
  if (!sortable.has(sort)) throw badRequest(`Unbekanntes Sortierfeld: ${sort}`);
  const sortField = fields.find((f) => f.name === sort);
  const sortExpr = sortField?.type === 'ref' ? labelExprs[sort] : `t.${q(sort)}`;
  const collate = !sortField || ['text', 'email', 'hostname', 'textarea'].includes(sortField?.type) ? ' COLLATE NOCASE' : '';

  let limit = query.limit === undefined ? 50 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1) throw badRequest('limit ist ungültig');
  limit = Math.min(limit, maxLimit);
  const offset = query.offset === undefined ? 0 : Number(query.offset);
  if (!Number.isInteger(offset) || offset < 0) throw badRequest('offset ist ungültig');

  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const extra = EXTRA_LIST_COLS[resName] ? `, ${EXTRA_LIST_COLS[resName]}` : '';
  const fullSql = sql.replace(' FROM ', `${extra} FROM `) + whereSql;
  const total = db.prepare(`SELECT COUNT(*) AS n FROM (${fullSql})`).get(...params).n;
  // NULL-Werte immer ans Ende
  const rows = db.prepare(`${fullSql} ORDER BY (${sortExpr}) IS NULL, ${sortExpr}${collate} ${dir}, t.id ${dir} LIMIT ? OFFSET ?`).all(...params, limit, offset);
  return { total, limit, offset, rows: rows.map((r) => decorate(resName, redact(resName, r, user))) };
}

export function getRow(db, resName, id, user) {
  const { sql } = baseSelect(resName);
  const extra = EXTRA_LIST_COLS[resName] ? `, ${EXTRA_LIST_COLS[resName]}` : '';
  const row = db.prepare(sql.replace(' FROM ', `${extra} FROM `) + ' WHERE t.id = ?').get(Number(id));
  if (!row) throw notFound(`${RESOURCES[resName].singular} nicht gefunden`);
  return decorate(resName, redact(resName, row, user));
}

function rawRow(db, resName, id) {
  return db.prepare(`SELECT * FROM ${q(resName)} WHERE id = ?`).get(Number(id));
}

/** Berechnete Werte (z. B. Restbuchwert, Ablaufstatus). */
export function decorate(resName, row) {
  if (!row) return row;
  const out = { ...row };
  if (resName === 'assets') out.book_value = computeBookValue(row.purchase_cost, row.purchase_date, row.depreciation_months);
  if (resName === 'licenses' && row.seats_used != null) out.seats_free = row.seats - row.seats_used;
  return out;
}

export function computeBookValue(cost, purchaseDate, months, at = new Date()) {
  if (cost == null || !purchaseDate || months == null) return null;
  if (months === 0) return 0;
  const p = new Date(purchaseDate + 'T00:00:00Z');
  const elapsed = (at.getUTCFullYear() - p.getUTCFullYear()) * 12 + (at.getUTCMonth() - p.getUTCMonth()) + 1; // Kaufmonat zählt mit (pro rata temporis, monatsgenau)
  if (elapsed <= 0) return Math.round(cost * 100) / 100;
  const value = cost * Math.max(0, 1 - elapsed / months);
  return Math.round(value * 100) / 100;
}

/** Prüft & wandelt einen Eingabe-Datensatz. Wirft 400 mit Feldfehlern. */
export function prepareData(resName, input, { existing = null } = {}) {
  const res = RESOURCES[resName];
  const data = {};
  const errors = {};
  for (const f of storedFields(res)) {
    if (f.readonly) continue;
    if (existing && f.readonlyAfterCreate) continue;
    let raw = input[f.name];
    if (raw === undefined && !existing) {
      if (f.default !== undefined) raw = f.default;
      else if (f.required) { errors[f.name] = `${f.label} ist ein Pflichtfeld`; continue; }
      else continue;
    }
    const r = coerceField(f, raw);
    if (r.skip) continue;
    if (r.error) { errors[f.name] = `${f.label} ${r.error}`; continue; }
    data[f.name] = r.value;
  }
  if (Object.keys(errors).length) throw badRequest('Bitte die markierten Felder prüfen', { fields: errors });
  return data;
}

function checkRefs(db, resName, data) {
  const res = RESOURCES[resName];
  const errors = {};
  for (const f of storedFields(res)) {
    if (f.type !== 'ref' || data[f.name] == null) continue;
    const exists = db.prepare(`SELECT 1 FROM ${q(f.ref)} WHERE id = ?`).get(data[f.name]);
    if (!exists) errors[f.name] = `${f.label}: Eintrag existiert nicht`;
  }
  if (Object.keys(errors).length) throw badRequest('Ungültige Verknüpfung', { fields: errors });
}

function checkUnique(db, resName, data, id) {
  const res = RESOURCES[resName];
  const errors = {};
  for (const f of storedFields(res)) {
    if (!f.unique || data[f.name] == null) continue;
    const dup = db.prepare(`SELECT id FROM ${q(resName)} WHERE ${q(f.name)} = ? COLLATE NOCASE AND id IS NOT ?`).get(data[f.name], id ?? null);
    if (dup) errors[f.name] = `${f.label} „${data[f.name]}“ ist bereits vergeben`;
  }
  if (Object.keys(errors).length) throw conflict('Doppelter Eintrag', { fields: errors });
}

export function nextAssetTag(db) {
  const s = getSettings(db);
  const prefix = s.asset_tag_prefix ?? 'IT-';
  const digits = Math.min(12, Math.max(1, Number(s.asset_tag_digits) || 6));
  const rows = db.prepare('SELECT asset_tag FROM assets WHERE asset_tag LIKE ? ESCAPE \'\\\'').all(`${escapeLike(prefix)}%`);
  let max = 0;
  for (const r of rows) {
    const rest = r.asset_tag.slice(prefix.length);
    if (/^\d+$/.test(rest)) max = Math.max(max, Number(rest));
  }
  return prefix + String(max + 1).padStart(digits, '0');
}

// Fachliche Regeln, die über einfache Feldprüfungen hinausgehen.
function businessRules(db, resName, data, existing) {
  const merged = { ...(existing || {}), ...data };
  const dateOrder = (a, b, msg) => {
    if (merged[a] && merged[b] && merged[b] < merged[a]) throw badRequest(msg, { fields: { [b]: msg } });
  };
  if (resName === 'locations' && existing && merged.parent_id != null) {
    // Zyklen in der Standorthierarchie verhindern
    let cur = merged.parent_id;
    for (let i = 0; cur != null && i < 1000; i++) {
      if (cur === existing.id) throw badRequest('Ein Standort kann nicht unter sich selbst liegen', { fields: { parent_id: 'Zirkuläre Hierarchie' } });
      cur = db.prepare('SELECT parent_id FROM locations WHERE id = ?').get(cur)?.parent_id ?? null;
    }
  }
  if (resName === 'employees') {
    if (existing && merged.manager_id === existing.id) throw badRequest('Ein Mitarbeiter kann nicht sich selbst vorgesetzt sein', { fields: { manager_id: 'Ungültig' } });
    dateOrder('entry_date', 'exit_date', 'Austritt liegt vor dem Eintritt');
  }
  if (resName === 'assets') {
    if (existing && existing.employee_id != null && data.status !== undefined && data.status !== 'deployed') {
      throw conflict('Das Gerät ist noch ausgegeben. Bitte zuerst zurücknehmen.', { fields: { status: 'Gerät ist ausgegeben' } });
    }
    if (data.status === 'deployed' && (!existing || existing.employee_id == null)) {
      throw badRequest('Der Status „Im Einsatz“ wird über „Ausgeben“ gesetzt.', { fields: { status: 'Bitte „Ausgeben“ verwenden' } });
    }
    dateOrder('purchase_date', 'warranty_until', 'Garantieende liegt vor dem Kaufdatum');
  }
  if (resName === 'licenses' && existing && data.seats !== undefined) {
    const used = db.prepare('SELECT COUNT(*) AS n FROM license_assignments WHERE license_id = ?').get(existing.id).n;
    if (data.seats < used) throw conflict(`Es sind bereits ${used} Plätze zugewiesen.`, { fields: { seats: `Mindestens ${used}` } });
  }
  if (resName === 'maintenances') dateOrder('start_date', 'end_date', 'Ende liegt vor dem Beginn');
}

function diff(before, after) {
  const changes = {};
  for (const [k, v] of Object.entries(after)) {
    if ((before[k] ?? null) !== (v ?? null)) changes[k] = [before[k] ?? null, v ?? null];
  }
  return changes;
}

function maskSecrets(resName, changes) {
  for (const f of RESOURCES[resName].fields) {
    if (f.type === 'secret' && changes[f.name]) changes[f.name] = ['•••', '•••'];
  }
  return changes;
}

export function logActivity(db, user, { entity, entity_id, entity_label, action, details, target_entity, target_id }) {
  db.prepare(`INSERT INTO activity(user_id, username, entity, entity_id, entity_label, action, details, target_entity, target_id)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(
    user?.id ?? null, user ? (user.display_name || user.username) : 'System', entity, entity_id ?? null, entity_label ?? null, action,
    details == null ? null : JSON.stringify(details), target_entity ?? null, target_id ?? null,
  );
}

export function labelOf(db, resName, id) {
  const row = db.prepare(`SELECT ${displayExpr(resName, 't')} AS l FROM ${q(resName)} t WHERE t.id = ?`).get(id);
  return row?.l ?? null;
}

function insertRow(db, resName, data) {
  const cols = Object.keys(data);
  if (!cols.length) return db.prepare(`INSERT INTO ${q(resName)} DEFAULT VALUES`).run().lastInsertRowid;
  return db.prepare(`INSERT INTO ${q(resName)} (${cols.map(q).join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((c) => data[c])).lastInsertRowid;
}

export function updateColumns(db, resName, id, data) {
  const cols = Object.keys(data);
  if (!cols.length) return;
  db.prepare(`UPDATE ${q(resName)} SET ${cols.map((c) => `${q(c)} = ?`).join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`)
    .run(...cols.map((c) => data[c]), id);
}

function applyDerived(db, resName, data, existing) {
  if (resName === 'assets') {
    if (!existing && !data.asset_tag) data.asset_tag = nextAssetTag(db);
    if (existing && data.asset_tag === null) throw badRequest('Die Inventarnummer darf nicht leer sein', { fields: { asset_tag: 'Pflichtfeld' } });
    // Nächste Inventur aus dem Kategorie-Intervall vorschlagen
    if (!existing && data.next_audit == null && data.model_id != null) {
      const cat = db.prepare('SELECT c.requires_audit, c.audit_interval_months FROM models m JOIN categories c ON c.id = m.category_id WHERE m.id = ?').get(data.model_id);
      if (cat?.requires_audit && cat.audit_interval_months) {
        data.next_audit = db.prepare("SELECT date('now', '+' || ? || ' months') AS d").get(cat.audit_interval_months).d;
      }
    }
  }
}

export function createRow(db, resName, input, user, { logDetails } = {}) {
  return transaction(db, () => {
    const data = prepareData(resName, input);
    applyDerived(db, resName, data, null);
    checkRefs(db, resName, data);
    checkUnique(db, resName, data, null);
    businessRules(db, resName, data, null);
    const id = Number(insertRow(db, resName, data));
    logActivity(db, user, { entity: resName, entity_id: id, entity_label: labelOf(db, resName, id), action: 'create', details: logDetails ?? null });
    return id;
  });
}

export function updateRow(db, resName, id, input, user) {
  return transaction(db, () => {
    const existing = rawRow(db, resName, id);
    if (!existing) throw notFound(`${RESOURCES[resName].singular} nicht gefunden`);
    const data = prepareData(resName, input, { existing });
    applyDerived(db, resName, data, existing);
    checkRefs(db, resName, data);
    checkUnique(db, resName, data, existing.id);
    businessRules(db, resName, data, existing);
    const changes = diff(existing, data);
    if (Object.keys(changes).length) {
      updateColumns(db, resName, existing.id, Object.fromEntries(Object.keys(changes).map((k) => [k, data[k]])));
      logActivity(db, user, { entity: resName, entity_id: existing.id, entity_label: labelOf(db, resName, existing.id), action: 'update', details: maskSecrets(resName, changes) });
    }
    return existing.id;
  });
}

export function deleteRow(db, resName, id, user) {
  return transaction(db, () => {
    const existing = rawRow(db, resName, id);
    if (!existing) throw notFound(`${RESOURCES[resName].singular} nicht gefunden`);
    if (resName === 'assets' && existing.employee_id != null) throw conflict('Das Gerät ist noch ausgegeben. Bitte zuerst zurücknehmen.');
    const label = labelOf(db, resName, existing.id);
    try {
      db.prepare(`DELETE FROM ${q(resName)} WHERE id = ?`).run(existing.id);
    } catch (e) {
      if (/FOREIGN KEY/i.test(e.message)) throw conflict(`${RESOURCES[resName].singular} wird noch verwendet und kann nicht gelöscht werden.`);
      throw e;
    }
    const snapshot = { ...existing };
    for (const f of RESOURCES[resName].fields) if (f.type === 'secret') delete snapshot[f.name];
    logActivity(db, user, { entity: resName, entity_id: existing.id, entity_label: label, action: 'delete', details: snapshot });
  });
}

export { getResource, rawRow };
