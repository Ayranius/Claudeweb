// Fachliche Vorgänge: Ausgabe/Rücknahme, Inventur, Lizenzzuweisung, Lagerbewegungen.
import { transaction } from './db.js';
import { badRequest, notFound, conflict } from './http.js';
import { logActivity, labelOf, rawRow, updateColumns } from './crud.js';
import { coerceField } from './validate.js';
import { DEPLOYABLE_STATUS, ASSET_STATUS } from './schema.js';

const today = () => new Date().toISOString().slice(0, 10);
const statusLabel = (v) => ASSET_STATUS.find((s) => s.value === v)?.label ?? v;

function optDate(v, label) {
  const r = coerceField({ type: 'date', label }, v);
  if (r.skip) return null;
  if (r.error) throw badRequest(`${label} ${r.error}`);
  return r.value;
}
function optText(v, max = 2000) {
  if (v == null) return null;
  const s = String(v).trim();
  if (s.length > max) throw badRequest(`Notiz darf höchstens ${max} Zeichen lang sein`);
  return s || null;
}
function reqId(v, label) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`${label} fehlt oder ist ungültig`);
  return n;
}

export function checkoutAsset(db, assetId, body, user) {
  return transaction(db, () => {
    const asset = rawRow(db, 'assets', assetId);
    if (!asset) throw notFound('Gerät nicht gefunden');
    if (asset.employee_id != null) throw conflict('Das Gerät ist bereits ausgegeben');
    if (!DEPLOYABLE_STATUS.includes(asset.status)) {
      throw conflict(`Geräte im Status „${statusLabel(asset.status)}“ können nicht ausgegeben werden`);
    }
    const employeeId = reqId(body.employee_id, 'Mitarbeiter');
    const emp = db.prepare('SELECT id, active, location_id FROM employees WHERE id = ?').get(employeeId);
    if (!emp) throw badRequest('Mitarbeiter existiert nicht');
    if (!emp.active) throw conflict('Der Mitarbeiter ist nicht aktiv');
    const checkoutDate = optDate(body.checkout_date, 'Ausgabedatum') ?? today();
    const expected = optDate(body.expected_checkin, 'Rückgabedatum');
    if (expected && expected < checkoutDate) throw badRequest('Das Rückgabedatum liegt vor dem Ausgabedatum');
    let locationId = asset.location_id;
    if (body.location_id != null && body.location_id !== '') {
      locationId = reqId(body.location_id, 'Standort');
      if (!db.prepare('SELECT 1 FROM locations WHERE id = ?').get(locationId)) throw badRequest('Standort existiert nicht');
    } else if (body.use_employee_location && emp.location_id) {
      locationId = emp.location_id;
    }
    updateColumns(db, 'assets', asset.id, {
      employee_id: employeeId, status: 'deployed', checkout_date: checkoutDate, expected_checkin: expected, location_id: locationId,
    });
    logActivity(db, user, {
      entity: 'assets', entity_id: asset.id, entity_label: labelOf(db, 'assets', asset.id), action: 'checkout',
      details: { note: optText(body.note), checkout_date: checkoutDate, expected_checkin: expected },
      target_entity: 'employees', target_id: employeeId,
    });
  });
}

export function checkinAsset(db, assetId, body, user) {
  return transaction(db, () => {
    const asset = rawRow(db, 'assets', assetId);
    if (!asset) throw notFound('Gerät nicht gefunden');
    if (asset.employee_id == null) throw conflict('Das Gerät ist nicht ausgegeben');
    const status = body.status ?? 'in_stock';
    if (!['in_stock', 'maintenance', 'defective', 'retired', 'lost'].includes(status)) throw badRequest('Ungültiger Status nach Rücknahme');
    const data = { employee_id: null, status, checkout_date: null, expected_checkin: null };
    if (body.location_id != null && body.location_id !== '') {
      data.location_id = reqId(body.location_id, 'Standort');
      if (!db.prepare('SELECT 1 FROM locations WHERE id = ?').get(data.location_id)) throw badRequest('Standort existiert nicht');
    }
    updateColumns(db, 'assets', asset.id, data);
    logActivity(db, user, {
      entity: 'assets', entity_id: asset.id, entity_label: labelOf(db, 'assets', asset.id), action: 'checkin',
      details: { note: optText(body.note), status, condition: optText(body.condition, 500) },
      target_entity: 'employees', target_id: asset.employee_id,
    });
  });
}

export function auditAsset(db, assetId, body, user) {
  return transaction(db, () => {
    const asset = rawRow(db, 'assets', assetId);
    if (!asset) throw notFound('Gerät nicht gefunden');
    const auditDate = today();
    let next = optDate(body.next_audit, 'Nächste Inventur');
    if (!next) {
      const cat = db.prepare('SELECT c.requires_audit, c.audit_interval_months FROM models m JOIN categories c ON c.id = m.category_id WHERE m.id = ?').get(asset.model_id);
      const months = cat?.audit_interval_months || 12;
      next = db.prepare("SELECT date(?, '+' || ? || ' months') AS d").get(auditDate, months).d;
    }
    if (next <= auditDate) throw badRequest('Die nächste Inventur muss in der Zukunft liegen');
    const data = { last_audit: auditDate, next_audit: next };
    if (body.location_id != null && body.location_id !== '') {
      data.location_id = reqId(body.location_id, 'Standort');
      if (!db.prepare('SELECT 1 FROM locations WHERE id = ?').get(data.location_id)) throw badRequest('Standort existiert nicht');
    }
    updateColumns(db, 'assets', asset.id, data);
    logActivity(db, user, {
      entity: 'assets', entity_id: asset.id, entity_label: labelOf(db, 'assets', asset.id), action: 'audit',
      details: { note: optText(body.note), next_audit: next, location_changed: data.location_id !== undefined && data.location_id !== asset.location_id },
    });
    return { last_audit: auditDate, next_audit: next };
  });
}

/** Inventur per Scanner: Liste von Inventarnummern auf einmal bestätigen. */
export function bulkAudit(db, body, user) {
  if (!Array.isArray(body.asset_tags) || body.asset_tags.length === 0) throw badRequest('asset_tags muss eine nicht-leere Liste sein');
  if (body.asset_tags.length > 5000) throw badRequest('Höchstens 5000 Inventarnummern pro Vorgang');
  return transaction(db, () => {
    const found = [];
    const missing = [];
    const seen = new Set();
    const seenIds = new Set();
    for (const raw of body.asset_tags) {
      const tag = String(raw).trim();
      if (!tag || seen.has(tag.toLowerCase())) continue;
      seen.add(tag.toLowerCase());
      const a = db.prepare('SELECT id FROM assets WHERE asset_tag = ? COLLATE NOCASE OR serial = ? COLLATE NOCASE').get(tag, tag);
      if (!a) { missing.push(tag); continue; }
      if (seenIds.has(a.id)) continue; // Inventar- und Seriennummer desselben Geräts
      seenIds.add(a.id);
      auditAsset(db, a.id, { location_id: body.location_id, note: body.note }, user);
      found.push(tag);
    }
    return { audited: found.length, found, missing };
  });
}

export function assignLicense(db, licenseId, body, user) {
  return transaction(db, () => {
    const lic = rawRow(db, 'licenses', licenseId);
    if (!lic) throw notFound('Lizenz nicht gefunden');
    const hasAsset = body.asset_id != null && body.asset_id !== '';
    const hasEmp = body.employee_id != null && body.employee_id !== '';
    if (hasAsset === hasEmp) throw badRequest('Bitte genau ein Gerät oder einen Mitarbeiter angeben');
    const used = db.prepare('SELECT COUNT(*) AS n FROM license_assignments WHERE license_id = ?').get(lic.id).n;
    if (used >= lic.seats) throw conflict(`Alle ${lic.seats} Plätze dieser Lizenz sind vergeben`);
    let targetEntity, targetId;
    if (hasAsset) {
      targetEntity = 'assets'; targetId = reqId(body.asset_id, 'Gerät');
      if (!db.prepare('SELECT 1 FROM assets WHERE id = ?').get(targetId)) throw badRequest('Gerät existiert nicht');
    } else {
      targetEntity = 'employees'; targetId = reqId(body.employee_id, 'Mitarbeiter');
      if (!db.prepare('SELECT 1 FROM employees WHERE id = ?').get(targetId)) throw badRequest('Mitarbeiter existiert nicht');
    }
    const col = hasAsset ? 'asset_id' : 'employee_id';
    if (db.prepare(`SELECT 1 FROM license_assignments WHERE license_id = ? AND ${col} = ?`).get(lic.id, targetId)) {
      throw conflict('Diese Lizenz ist bereits zugewiesen');
    }
    const id = Number(db.prepare(`INSERT INTO license_assignments(license_id, ${col}, notes) VALUES (?,?,?)`).run(lic.id, targetId, optText(body.notes, 500)).lastInsertRowid);
    logActivity(db, user, { entity: 'licenses', entity_id: lic.id, entity_label: lic.name, action: 'assign', target_entity: targetEntity, target_id: targetId });
    return id;
  });
}

export function unassignLicense(db, licenseId, assignmentId, user) {
  return transaction(db, () => {
    const a = db.prepare('SELECT * FROM license_assignments WHERE id = ? AND license_id = ?').get(Number(assignmentId), Number(licenseId));
    if (!a) throw notFound('Zuweisung nicht gefunden');
    db.prepare('DELETE FROM license_assignments WHERE id = ?').run(a.id);
    logActivity(db, user, {
      entity: 'licenses', entity_id: a.license_id, entity_label: labelOf(db, 'licenses', a.license_id), action: 'unassign',
      target_entity: a.asset_id ? 'assets' : 'employees', target_id: a.asset_id ?? a.employee_id,
    });
  });
}

export function listAssignments(db, licenseId) {
  return db.prepare(`SELECT la.*, (a.asset_tag || coalesce(' · ' || a.name, '')) AS asset_label,
      (e.last_name || ', ' || e.first_name) AS employee_label
    FROM license_assignments la LEFT JOIN assets a ON a.id = la.asset_id LEFT JOIN employees e ON e.id = la.employee_id
    WHERE la.license_id = ? ORDER BY la.assigned_at DESC, la.id DESC`).all(Number(licenseId));
}

export function stockMovement(db, consumableId, body, user) {
  return transaction(db, () => {
    const c = rawRow(db, 'consumables', consumableId);
    if (!c) throw notFound('Artikel nicht gefunden');
    const type = body.type;
    if (!['issue', 'receive', 'return', 'correction'].includes(type)) throw badRequest('Unbekannte Buchungsart');
    const qty = Number(body.quantity);
    // Bei einer Korrektur (Inventur) ist „quantity“ der gezählte Ist-Bestand.
    const minQty = type === 'correction' ? 0 : 1;
    if (!Number.isInteger(qty) || qty < minQty || qty > 10000000) throw badRequest(type === 'correction' ? 'Bestand muss eine ganze Zahl ≥ 0 sein' : 'Menge muss eine positive ganze Zahl sein');
    const delta = type === 'correction' ? qty - c.quantity : type === 'issue' ? -qty : qty;
    if (delta === 0) throw badRequest('Der Bestand ändert sich durch diese Buchung nicht');
    if (c.quantity + delta < 0) throw conflict(`Nicht genug Bestand (verfügbar: ${c.quantity})`);
    let employeeId = null;
    if (body.employee_id != null && body.employee_id !== '') {
      employeeId = reqId(body.employee_id, 'Mitarbeiter');
      if (!db.prepare('SELECT 1 FROM employees WHERE id = ?').get(employeeId)) throw badRequest('Mitarbeiter existiert nicht');
    }
    let assetId = null;
    if (body.asset_id != null && body.asset_id !== '') {
      assetId = reqId(body.asset_id, 'Gerät');
      if (!db.prepare('SELECT 1 FROM assets WHERE id = ?').get(assetId)) throw badRequest('Gerät existiert nicht');
    }
    updateColumns(db, 'consumables', c.id, { quantity: c.quantity + delta });
    db.prepare('INSERT INTO stock_movements(consumable_id, delta, employee_id, asset_id, note, user_id) VALUES (?,?,?,?,?,?)')
      .run(c.id, delta, employeeId, assetId, optText(body.note, 500), user?.id ?? null);
    logActivity(db, user, {
      entity: 'consumables', entity_id: c.id, entity_label: c.name, action: `stock_${type}`,
      details: { delta, quantity: c.quantity + delta, note: optText(body.note, 500) },
      target_entity: employeeId ? 'employees' : assetId ? 'assets' : null, target_id: employeeId ?? assetId,
    });
    return { quantity: c.quantity + delta };
  });
}

export function listMovements(db, consumableId) {
  return db.prepare(`SELECT sm.*, (e.last_name || ', ' || e.first_name) AS employee_label, a.asset_tag AS asset_label,
      coalesce(u.display_name, u.username) AS user_label
    FROM stock_movements sm LEFT JOIN employees e ON e.id = sm.employee_id LEFT JOIN assets a ON a.id = sm.asset_id
    LEFT JOIN users u ON u.id = sm.user_id WHERE sm.consumable_id = ? ORDER BY sm.id DESC LIMIT 500`).all(Number(consumableId));
}

/** Austritt: alles zurücknehmen, was einem Mitarbeiter zugeordnet ist (Offboarding). */
export function offboardEmployee(db, employeeId, body, user) {
  return transaction(db, () => {
    const emp = rawRow(db, 'employees', employeeId);
    if (!emp) throw notFound('Mitarbeiter nicht gefunden');
    const assets = db.prepare('SELECT id FROM assets WHERE employee_id = ?').all(emp.id);
    for (const a of assets) checkinAsset(db, a.id, { status: 'in_stock', location_id: body.location_id, note: 'Offboarding' }, user);
    const lic = db.prepare('SELECT id, license_id FROM license_assignments WHERE employee_id = ?').all(emp.id);
    for (const l of lic) unassignLicense(db, l.license_id, l.id, user);
    const exitDate = optDate(body.exit_date, 'Austrittsdatum') ?? emp.exit_date ?? today();
    updateColumns(db, 'employees', emp.id, { active: 0, exit_date: exitDate });
    logActivity(db, user, { entity: 'employees', entity_id: emp.id, entity_label: labelOf(db, 'employees', emp.id), action: 'offboard', details: { assets: assets.length, licenses: lic.length, exit_date: exitDate } });
    return { assets_returned: assets.length, licenses_released: lic.length };
  });
}
