import { getSettings, transaction } from './db.js';
import { ASSET_STATUS } from './schema.js';
import { computeBookValue, createRow, updateRow, logActivity, labelOf } from './crud.js';
import { badRequest } from './http.js';
import { coerceField } from './validate.js';

const today = () => new Date().toISOString().slice(0, 10);

export function dashboard(db) {
  const s = getSettings(db);
  const warrantyDays = Number(s.warranty_warn_days) || 60;
  const licenseDays = Number(s.license_warn_days) || 60;
  const t = today();
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);

  const byStatus = Object.fromEntries(ASSET_STATUS.map((st) => [st.value, 0]));
  for (const r of all('SELECT status, COUNT(*) AS n FROM assets GROUP BY status')) byStatus[r.status] = r.n;

  const assetsForValue = all(`SELECT a.purchase_cost, a.purchase_date, m.depreciation_months
    FROM assets a JOIN models m ON m.id = a.model_id WHERE a.status NOT IN ('retired','lost')`);
  let purchaseTotal = 0;
  let bookTotal = 0;
  for (const a of assetsForValue) {
    if (a.purchase_cost != null) purchaseTotal += a.purchase_cost;
    const bv = computeBookValue(a.purchase_cost, a.purchase_date, a.depreciation_months);
    if (bv != null) bookTotal += bv;
  }

  return {
    counts: {
      assets: one('SELECT COUNT(*) AS n FROM assets').n,
      assets_active: one("SELECT COUNT(*) AS n FROM assets WHERE status NOT IN ('retired','lost')").n,
      licenses: one('SELECT COUNT(*) AS n FROM licenses').n,
      employees: one('SELECT COUNT(*) AS n FROM employees WHERE active = 1').n,
      consumables: one('SELECT COUNT(*) AS n FROM consumables').n,
      locations: one('SELECT COUNT(*) AS n FROM locations').n,
    },
    by_status: byStatus,
    by_category: all(`SELECT c.id, c.name, COUNT(a.id) AS n FROM categories c
      LEFT JOIN models m ON m.category_id = c.id LEFT JOIN assets a ON a.model_id = m.id AND a.status NOT IN ('retired','lost')
      GROUP BY c.id ORDER BY n DESC, c.name LIMIT 12`),
    value: {
      purchase_total: Math.round(purchaseTotal * 100) / 100,
      book_total: Math.round(bookTotal * 100) / 100,
      stock_total: Math.round((one('SELECT SUM(quantity * coalesce(unit_cost,0)) AS v FROM consumables').v || 0) * 100) / 100,
      license_yearly: Math.round((one(`SELECT SUM(CASE billing_cycle WHEN 'Monatlich' THEN purchase_cost * 12 WHEN 'Jährlich' THEN purchase_cost ELSE 0 END) AS v
        FROM licenses WHERE expiration_date IS NULL OR expiration_date >= ?`, t).v || 0) * 100) / 100,
    },
    warn_days: { warranty: warrantyDays, license: licenseDays },
    warranty_expiring: all(`SELECT a.id, a.asset_tag, a.name, a.warranty_until, m.name AS model FROM assets a JOIN models m ON m.id = a.model_id
      WHERE a.warranty_until BETWEEN ? AND date(?, '+' || ? || ' days') AND a.status NOT IN ('retired','lost')
      ORDER BY a.warranty_until LIMIT 25`, t, t, warrantyDays),
    licenses_expiring: all(`SELECT l.id, l.name, l.expiration_date, l.termination_date, l.seats FROM licenses l
      WHERE (l.expiration_date IS NOT NULL AND l.expiration_date <= date(?, '+' || ? || ' days'))
         OR (l.termination_date IS NOT NULL AND l.termination_date BETWEEN ? AND date(?, '+' || ? || ' days'))
      ORDER BY coalesce(l.termination_date, l.expiration_date) LIMIT 25`, t, licenseDays, t, t, licenseDays),
    licenses_overused: all(`SELECT l.id, l.name, l.seats, COUNT(la.id) AS used FROM licenses l JOIN license_assignments la ON la.license_id = l.id
      GROUP BY l.id HAVING used >= l.seats ORDER BY l.name LIMIT 25`),
    low_stock: all(`SELECT id, name, quantity, min_quantity FROM consumables WHERE min_quantity > 0 AND quantity <= min_quantity
      ORDER BY (quantity * 1.0 / min_quantity), name LIMIT 25`),
    audit_due: one("SELECT COUNT(*) AS n FROM assets WHERE next_audit IS NOT NULL AND next_audit <= ? AND status NOT IN ('retired','lost')", t).n,
    overdue_checkins: all(`SELECT a.id, a.asset_tag, a.name, a.expected_checkin, (e.last_name || ', ' || e.first_name) AS employee
      FROM assets a JOIN employees e ON e.id = a.employee_id WHERE a.expected_checkin < ? ORDER BY a.expected_checkin LIMIT 25`, t),
    // Ausgetretene / inaktive Mitarbeiter, die noch Geräte haben (Offboarding-Lücke)
    offboarding_open: all(`SELECT e.id, (e.last_name || ', ' || e.first_name) AS name, e.exit_date, COUNT(a.id) AS assets
      FROM employees e JOIN assets a ON a.employee_id = e.id
      WHERE e.active = 0 OR (e.exit_date IS NOT NULL AND e.exit_date <= ?)
      GROUP BY e.id ORDER BY e.exit_date LIMIT 25`, t),
    eol: one(`SELECT COUNT(*) AS n FROM assets a JOIN models m ON m.id = a.model_id
      WHERE m.eol_months > 0 AND a.purchase_date IS NOT NULL AND date(a.purchase_date, '+' || m.eol_months || ' months') <= ?
      AND a.status NOT IN ('retired','lost')`, t).n,
    unencrypted_deployed: one("SELECT COUNT(*) AS n FROM assets WHERE status = 'deployed' AND coalesce(encrypted,0) = 0 AND hostname IS NOT NULL").n,
    recent: all('SELECT * FROM activity ORDER BY id DESC LIMIT 15'),
  };
}

export function listActivity(db, query) {
  const where = [];
  const params = [];
  if (query.entity) { where.push('(entity = ? OR target_entity = ?)'); params.push(String(query.entity), String(query.entity)); }
  if (query.entity_id) {
    const id = Number(query.entity_id);
    if (!Number.isInteger(id)) throw badRequest('entity_id ist ungültig');
    if (query.entity) {
      where.pop(); params.splice(-2);
      where.push('((entity = ? AND entity_id = ?) OR (target_entity = ? AND target_id = ?))');
      params.push(String(query.entity), id, String(query.entity), id);
    }
  }
  if (query.action) { where.push('action = ?'); params.push(String(query.action)); }
  if (query.user_id) { where.push('user_id = ?'); params.push(Number(query.user_id)); }
  if (query.from) { where.push('ts >= ?'); params.push(String(query.from)); }
  if (query.to) { where.push('ts < date(?, \'+1 day\')'); params.push(String(query.to)); }
  const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 1000);
  const offset = Math.max(Number(query.offset) || 0, 0);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM activity ${w}`).get(...params).n;
  const rows = db.prepare(`SELECT * FROM activity ${w} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  // Anzeigenamen der Zielobjekte nachladen
  for (const r of rows) {
    if (r.target_entity && r.target_id) r.target_label = labelOf(db, r.target_entity, r.target_id);
    if (r.details) { try { r.details = JSON.parse(r.details); } catch { /* unverändert lassen */ } }
  }
  return { total, rows };
}

function findOrCreate(db, table, name, user, extra = {}) {
  const row = db.prepare(`SELECT id FROM "${table}" WHERE name = ? COLLATE NOCASE`).get(name);
  if (row) return row.id;
  return createRow(db, table, { name, ...extra }, user, { logDetails: { source: 'agent' } });
}

const AGENT_FIELDS = ['hostname', 'ip_address', 'mac_address', 'os', 'cpu', 'ram_gb', 'storage_gb', 'firmware', 'encrypted'];

/**
 * Inventarisierungs-Agent: Clients melden ihre Hardware selbst (z. B. per
 * PowerShell-Skript beim Login oder per Aufgabenplanung). Das Gerät wird über
 * die Seriennummer gefunden oder neu angelegt.
 */
export function agentReport(db, body, user) {
  const serial = typeof body.serial === 'string' ? body.serial.trim() : '';
  const BAD_SERIALS = ['', 'to be filled by o.e.m.', 'default string', 'system serial number', '0', 'none', 'n/a', '123456789'];
  if (BAD_SERIALS.includes(serial.toLowerCase())) throw badRequest('Eine gültige Seriennummer ist erforderlich');
  return transaction(db, () => {
    const input = {};
    for (const k of AGENT_FIELDS) if (body[k] !== undefined && body[k] !== null && body[k] !== '') input[k] = body[k];
    // Ungültige Einzelwerte (z. B. eine APIPA-Adresse in falschem Format) nicht den ganzen Bericht scheitern lassen
    const fieldDefs = { hostname: 'hostname', ip_address: 'ip', mac_address: 'mac', ram_gb: 'number', storage_gb: 'number', encrypted: 'bool' };
    const skipped = [];
    for (const [k, type] of Object.entries(fieldDefs)) {
      if (input[k] === undefined) continue;
      if (coerceField({ type, label: k }, input[k]).error) { skipped.push(k); delete input[k]; }
    }
    const existing = db.prepare('SELECT id FROM assets WHERE serial = ? COLLATE NOCASE').get(serial);
    if (existing) {
      updateRow(db, 'assets', existing.id, input, user);
      logActivity(db, user, { entity: 'assets', entity_id: existing.id, entity_label: labelOf(db, 'assets', existing.id), action: 'agent_report', details: { skipped } });
      return { id: existing.id, created: false, skipped };
    }
    const manufacturerName = String(body.manufacturer || '').trim().slice(0, 200) || 'Unbekannt';
    const modelName = String(body.model || '').trim().slice(0, 200) || 'Unbekanntes Modell';
    const categoryName = String(body.category || '').trim().slice(0, 200) || (body.chassis === 'laptop' ? 'Notebook' : 'Computer');
    const manufacturerId = findOrCreate(db, 'manufacturers', manufacturerName, user);
    const categoryId = findOrCreate(db, 'categories', categoryName, user);
    let model = db.prepare('SELECT id FROM models WHERE name = ? COLLATE NOCASE AND manufacturer_id = ?').get(modelName, manufacturerId);
    const modelId = model ? model.id : createRow(db, 'models', { name: modelName, manufacturer_id: manufacturerId, category_id: categoryId }, user, { logDetails: { source: 'agent' } });
    const id = createRow(db, 'assets', { ...input, serial, model_id: modelId, name: input.hostname || null, status: 'in_stock' }, user, { logDetails: { source: 'agent' } });
    return { id, created: true, skipped };
  });
}
