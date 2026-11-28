// Legt Beispieldaten an:  npm run seed   (nur in eine leere Datenbank)
import { openDatabase } from '../server/db.js';
import { createRow } from '../server/crud.js';
import { checkoutAsset, assignLicense, stockMovement } from '../server/actions.js';

const db = openDatabase(process.env.INVENTAR_DB || './data/inventar.sqlite');
if (db.prepare('SELECT COUNT(*) AS n FROM assets').get().n > 0) {
  console.error('Die Datenbank enthält bereits Geräte – Beispieldaten werden nicht angelegt.');
  process.exit(1);
}
const sys = { id: null, username: 'seed', display_name: 'Beispieldaten' };
const c = (res, data) => createRow(db, res, data, sys);
const d = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);

db.exec('BEGIN');
try {
  const hq = c('locations', { name: 'Zentrale Köln', type: 'Standort', address: 'Musterstraße 1\n50667 Köln' });
  const og2 = c('locations', { name: '2. OG', type: 'Etage', parent_id: hq });
  const r201 = c('locations', { name: 'Raum 2.01 – Entwicklung', type: 'Raum', parent_id: og2 });
  const r202 = c('locations', { name: 'Raum 2.02 – Support', type: 'Raum', parent_id: og2 });
  const srv = c('locations', { name: 'Serverraum UG', type: 'Serverraum', parent_id: hq });
  const rack = c('locations', { name: 'Rack A1', type: 'Rack', parent_id: srv });
  const lager = c('locations', { name: 'IT-Lager', type: 'Lager', parent_id: hq });
  const ho = c('locations', { name: 'Homeoffice', type: 'Homeoffice' });

  const dell = c('manufacturers', { name: 'Dell', website: 'https://www.dell.com', support_phone: '+49 69 9792 7300', support_url: 'https://www.dell.com/support' });
  const lenovo = c('manufacturers', { name: 'Lenovo', website: 'https://www.lenovo.com', support_url: 'https://pcsupport.lenovo.com' });
  const apple = c('manufacturers', { name: 'Apple', website: 'https://www.apple.com' });
  const ms = c('manufacturers', { name: 'Microsoft', website: 'https://www.microsoft.com' });
  const cisco = c('manufacturers', { name: 'Cisco', website: 'https://www.cisco.com' });
  const jetbrains = c('manufacturers', { name: 'JetBrains', website: 'https://www.jetbrains.com' });
  const logi = c('manufacturers', { name: 'Logitech' });

  const bechtle = c('suppliers', { name: 'Bechtle AG', contact: 'Vertrieb', email: 'vertrieb@example.com', customer_number: 'K-48211' });
  const cancom = c('suppliers', { name: 'Cancom', customer_number: '99812' });

  const nb = c('categories', { name: 'Notebook', audit_interval_months: 12 });
  const ws = c('categories', { name: 'Workstation', audit_interval_months: 12 });
  const mon = c('categories', { name: 'Monitor', audit_interval_months: 24 });
  const server = c('categories', { name: 'Server', audit_interval_months: 6 });
  const netw = c('categories', { name: 'Netzwerk', audit_interval_months: 12 });
  const phone = c('categories', { name: 'Smartphone', audit_interval_months: 12 });

  const m1 = c('models', { name: 'Latitude 5440', manufacturer_id: dell, category_id: nb, model_number: 'LAT5440', depreciation_months: 36 });
  const m2 = c('models', { name: 'ThinkPad T14 Gen 4', manufacturer_id: lenovo, category_id: nb, depreciation_months: 36 });
  const m3 = c('models', { name: 'MacBook Pro 14" M3', manufacturer_id: apple, category_id: nb, depreciation_months: 36 });
  const m4 = c('models', { name: 'UltraSharp U2723QE', manufacturer_id: dell, category_id: mon, depreciation_months: 60 });
  const m5 = c('models', { name: 'PowerEdge R760', manufacturer_id: dell, category_id: server, depreciation_months: 60, eol_months: 84 });
  const m6 = c('models', { name: 'Catalyst 9200L-48P', manufacturer_id: cisco, category_id: netw, depreciation_months: 60 });
  const m7 = c('models', { name: 'iPhone 15', manufacturer_id: apple, category_id: phone, depreciation_months: 36 });
  const m8 = c('models', { name: 'Precision 3660', manufacturer_id: dell, category_id: ws, depreciation_months: 36 });

  const emp = (last, first, dep, cc, loc, extra = {}) => c('employees', {
    last_name: last, first_name: first, email: `${first}.${last}`.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss') + '@example.com',
    department: dep, cost_center: cc, location_id: loc, entry_date: '2022-04-01', ...extra,
  });
  const e1 = emp('Schneider', 'Anna', 'Entwicklung', '4100', r201, { personnel_number: '1001', job_title: 'Senior Developer' });
  const e2 = emp('Yılmaz', 'Deniz', 'Support', '4200', r202, { personnel_number: '1002', job_title: '1st-Level-Support' });
  const e3 = emp('Becker', 'Jonas', 'Entwicklung', '4100', ho, { personnel_number: '1003' });
  const e4 = emp('Wagner', 'Lea', 'Vertrieb', '3100', hq, { personnel_number: '1004' });
  const e5 = emp('Hoffmann', 'Paul', 'Administration', '4300', srv, { personnel_number: '1005', job_title: 'Systemadministrator' });

  let n = 0;
  const asset = (model, extra) => c('assets', { model_id: model, supplier_id: bechtle, location_id: lager, serial: `SN${String(++n).padStart(6, '0')}X`, ...extra });
  const a1 = asset(m1, { name: 'NB Schneider', hostname: 'nb-0001', ip_address: '10.10.20.11', mac_address: '00:1a:2b:3c:4d:01', os: 'Windows 11 Pro 23H2', cpu: 'Intel Core i7-1365U', ram_gb: 32, storage_gb: 512, encrypted: true, purchase_date: d(-400), purchase_cost: 1689, warranty_until: d(30), order_number: 'B-2024-117' });
  const a2 = asset(m2, { name: 'NB Yılmaz', hostname: 'nb-0002', os: 'Windows 11 Pro', ram_gb: 16, storage_gb: 512, encrypted: true, purchase_date: d(-200), purchase_cost: 1349, warranty_until: d(900) });
  const a3 = asset(m3, { name: 'MBP Becker', hostname: 'mbp-0003', os: 'macOS 15', ram_gb: 36, storage_gb: 1000, encrypted: false, purchase_date: d(-100), purchase_cost: 2799, warranty_until: d(265), supplier_id: cancom });
  asset(m1, { name: 'NB Reserve', hostname: 'nb-0004', ram_gb: 16, storage_gb: 256, purchase_date: d(-1200), purchase_cost: 1199, warranty_until: d(-100), next_audit: d(-5) });
  const a5 = asset(m4, { purchase_date: d(-300), purchase_cost: 529, warranty_until: d(800) });
  asset(m4, { purchase_date: d(-300), purchase_cost: 529, warranty_until: d(800) });
  asset(m5, { name: 'ESX-Host 01', hostname: 'esx01.firma.local', ip_address: '10.10.0.21', location_id: rack, ram_gb: 512, storage_gb: 7680, purchase_date: d(-500), purchase_cost: 14890, warranty_until: d(1300) });
  asset(m6, { name: 'Core-Switch 2.OG', hostname: 'sw-2og-01', ip_address: '10.10.0.2', location_id: rack, firmware: 'IOS-XE 17.9', purchase_date: d(-700), purchase_cost: 4120, warranty_until: d(20) });
  const a9 = asset(m7, { name: 'Diensthandy Wagner', purchase_date: d(-60), purchase_cost: 899, warranty_until: d(670), supplier_id: cancom });
  asset(m8, { name: 'CAD-Workstation', hostname: 'ws-0010', status: 'maintenance', purchase_date: d(-900), purchase_cost: 2450 });
  asset(m2, { status: 'ordered', order_number: 'B-2025-301' });

  checkoutAsset(db, a1, { employee_id: e1, use_employee_location: true, note: 'Übergabe mit Netzteil und Tasche' }, sys);
  checkoutAsset(db, a2, { employee_id: e2, use_employee_location: true }, sys);
  checkoutAsset(db, a3, { employee_id: e3, use_employee_location: true }, sys);
  checkoutAsset(db, a5, { employee_id: e1, use_employee_location: true }, sys);
  checkoutAsset(db, a9, { employee_id: e4, checkout_date: d(-20), expected_checkin: d(-3), note: 'Leihgerät Messe' }, sys);

  const l1 = c('licenses', { name: 'Microsoft 365 Business Premium', manufacturer_id: ms, license_type: 'Abonnement', seats: 5, billing_cycle: 'Monatlich', purchase_cost: 110, expiration_date: d(200), termination_date: d(40), supplier_id: bechtle });
  const l2 = c('licenses', { name: 'JetBrains All Products Pack', manufacturer_id: jetbrains, license_type: 'Pro Benutzer', seats: 2, billing_cycle: 'Jährlich', purchase_cost: 1558, expiration_date: d(25), product_key: 'JB-XXXX-YYYY-ZZZZ' });
  const l3 = c('licenses', { name: 'Windows Server 2022 Datacenter', manufacturer_id: ms, license_type: 'Volumenlizenz', seats: 2, purchase_cost: 6155, product_key: 'XXXXX-XXXXX-XXXXX-XXXXX-XXXXX' });
  for (const e of [e1, e2, e3, e4, e5]) assignLicense(db, l1, { employee_id: e }, sys);
  assignLicense(db, l2, { employee_id: e1 }, sys);
  assignLicense(db, l2, { employee_id: e3 }, sys);
  void l3;

  const k1 = c('consumables', { name: 'USB-C-Netzteil 65 W', kind: 'Zubehör', manufacturer_id: dell, location_id: lager, quantity: 6, min_quantity: 3, unit_cost: 39.9 });
  const k2 = c('consumables', { name: 'Maus MX Master 3S', kind: 'Zubehör', manufacturer_id: logi, location_id: lager, quantity: 2, min_quantity: 3, unit_cost: 99 });
  c('consumables', { name: 'Patchkabel Cat6a 2 m', kind: 'Kabel', location_id: lager, quantity: 48, min_quantity: 20, unit_cost: 3.2 });
  c('consumables', { name: 'Toner HP 59A', kind: 'Verbrauchsmaterial', location_id: lager, quantity: 1, min_quantity: 2, unit_cost: 89 });
  stockMovement(db, k1, { type: 'issue', quantity: 1, employee_id: e3, note: 'Zweitnetzteil Homeoffice' }, sys);
  stockMovement(db, k2, { type: 'issue', quantity: 1, employee_id: e1 }, sys);

  c('maintenances', { asset_id: a1, title: 'Akku getauscht', type: 'Garantiefall', start_date: d(-30), end_date: d(-28), cost: 0, supplier_id: bechtle, ticket: 'DELL-4711' });
  db.exec('COMMIT');
  console.log('Beispieldaten angelegt.');
} catch (e) {
  db.exec('ROLLBACK');
  console.error('Fehler:', e.message, e.details ? JSON.stringify(e.details) : '');
  process.exit(1);
}
