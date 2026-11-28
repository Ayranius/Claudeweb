import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, baseData } from './helpers.js';

let srv;
let admin;
let ids;
before(async () => {
  srv = await startServer();
  admin = client(srv.base);
  await admin.login('admin', 'admin-pass-123');
  ids = await baseData(admin);
});
after(() => srv.close());

describe('Authentifizierung & Sicherheit', () => {
  test('ohne Anmeldung kein Zugriff', async () => {
    const anon = client(srv.base);
    assert.equal((await anon.get('/api/assets')).status, 401);
    assert.equal((await anon.get('/api/auth/me')).data.user, null);
  });

  test('falsches Passwort → 401, ohne Hinweis ob Benutzer existiert', async () => {
    const c = client(srv.base);
    const a = await c.post('/api/auth/login', { username: 'admin', password: 'falsch-falsch' });
    const b = await c.post('/api/auth/login', { username: 'gibtsnicht', password: 'falsch-falsch' });
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.data.error, b.data.error);
  });

  test('Session-Cookie ist HttpOnly und SameSite=Strict', async () => {
    const c = client(srv.base);
    const r = await c.login('viewer', 'viewer-pass-123');
    const set = r.headers.get('set-cookie');
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Strict/);
  });

  test('CSRF: Schreibzugriff ohne X-Requested-With wird abgelehnt', async () => {
    const r = await admin.post('/api/categories', { name: 'CSRF-Test' }, { csrf: false });
    assert.equal(r.status, 403);
  });

  test('Sicherheits-Header gesetzt', async () => {
    const r = await admin.get('/api/health');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  });

  test('Login-Sperre nach zu vielen Fehlversuchen', async () => {
    const c = client(srv.base);
    let last;
    for (let i = 0; i < 11; i++) last = await c.post('/api/auth/login', { username: 'bruteforce', password: 'xxxxxxxxxx' });
    assert.equal(last.status, 429);
  });

  test('Abmelden invalidiert die Sitzung', async () => {
    const c = client(srv.base);
    await c.login('viewer', 'viewer-pass-123');
    const cookie = c.cookie;
    assert.equal((await c.get('/api/auth/me')).status, 200);
    await c.post('/api/auth/logout');
    const res = await fetch(srv.base + '/api/assets', { headers: { Cookie: cookie } });
    assert.equal(res.status, 401);
  });

  test('Pfad-Traversal bei statischen Dateien nicht möglich', async () => {
    const res = await fetch(srv.base + '/..%2f..%2fpackage.json');
    const text = await res.text();
    assert.ok(!text.includes('"scripts"'));
  });

  test('unbekannte Ressource → 404', async () => {
    assert.equal((await admin.get('/api/users_hack')).status, 404);
    assert.equal((await admin.get('/api/__proto__')).status, 404);
  });

  test('SQL-Injection über Sortierung/Suche wirkungslos', async () => {
    assert.equal((await admin.get('/api/assets?sort=id;DROP TABLE assets')).status, 400);
    const r = await admin.get(`/api/assets?q=${encodeURIComponent("' OR 1=1 --")}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.total, 0);
    assert.equal((await admin.get('/api/assets')).status, 200);
  });
});

describe('Rollen', () => {
  test('Nur-Lesen darf nichts ändern und sieht keine Lizenzschlüssel', async () => {
    const lic = await admin.post('/api/licenses', { name: 'Office', seats: 3, product_key: 'AAAA-BBBB' });
    assert.equal(lic.status, 201);
    assert.equal(lic.data.product_key, 'AAAA-BBBB');
    const v = client(srv.base);
    await v.login('viewer', 'viewer-pass-123');
    assert.equal((await v.post('/api/categories', { name: 'X' })).status, 403);
    const read = await v.get(`/api/licenses/${lic.data.id}`);
    assert.equal(read.status, 200);
    assert.notEqual(read.data.product_key, 'AAAA-BBBB');
    const csv = await v.get('/api/licenses/export.csv');
    assert.ok(!String(csv.data).includes('AAAA-BBBB'));
  });

  test('Bearbeiter darf Geräte nicht löschen, Admin schon', async () => {
    const e = client(srv.base);
    await e.login('editor', 'editor-pass-123');
    const a = await e.post('/api/assets', { model_id: ids.model, serial: 'DEL-1' });
    assert.equal(a.status, 201);
    assert.equal((await e.del(`/api/assets/${a.data.id}`)).status, 403);
    assert.equal((await admin.del(`/api/assets/${a.data.id}`)).status, 200);
  });

  test('Benutzerverwaltung nur für Admins; letzter Admin bleibt erhalten', async () => {
    const e = client(srv.base);
    await e.login('editor', 'editor-pass-123');
    assert.equal((await e.get('/api/admin/users')).status, 403);
    const me = (await admin.get('/api/auth/me')).data.user;
    assert.equal((await admin.put(`/api/admin/users/${me.id}`, { role: 'viewer' })).status, 409);
    assert.equal((await admin.del(`/api/admin/users/${me.id}`)).status, 409);
  });

  test('neuer Benutzer muss Passwort ändern, vorher kein Datenzugriff', async () => {
    const r = await admin.post('/api/admin/users', { username: 'neu', role: 'editor', password: 'start-pass-123' });
    assert.equal(r.status, 201);
    const n = client(srv.base);
    await n.login('neu', 'start-pass-123');
    const blocked = await n.get('/api/assets');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.details.code, 'must_change_password');
    assert.equal((await n.post('/api/auth/password', { current_password: 'start-pass-123', new_password: 'kurz' })).status, 400);
    assert.equal((await n.post('/api/auth/password', { current_password: 'start-pass-123', new_password: 'mein-neues-pw-1' })).status, 200);
    assert.equal((await n.get('/api/assets')).status, 200);
  });
});

describe('Hardware', () => {
  test('Inventarnummer wird automatisch fortlaufend vergeben', async () => {
    const a = await admin.post('/api/assets', { model_id: ids.model });
    const b = await admin.post('/api/assets', { model_id: ids.model });
    assert.match(a.data.asset_tag, /^IT-\d{6}$/);
    assert.equal(Number(b.data.asset_tag.slice(3)), Number(a.data.asset_tag.slice(3)) + 1);
  });

  test('Validierung: Pflichtfelder, IP, MAC, Datum, Zahlen', async () => {
    const r = await admin.post('/api/assets', { ip_address: '999.1.1.1', mac_address: 'zz', purchase_date: '31.02.2024', purchase_cost: 'abc' });
    assert.equal(r.status, 400);
    const f = r.data.details.fields;
    for (const k of ['model_id', 'ip_address', 'mac_address', 'purchase_date', 'purchase_cost']) assert.ok(f[k], `Fehler für ${k} erwartet`);
  });

  test('Normalisierung: MAC, deutsches Datum und Zahlenformat', async () => {
    const r = await admin.post('/api/assets', { model_id: ids.model, mac_address: 'aa-bb-cc-11-22-33', purchase_date: '01.03.2024', purchase_cost: '1.299,50', hostname: 'NB-TEST' });
    assert.equal(r.status, 201);
    assert.equal(r.data.mac_address, 'AA:BB:CC:11:22:33');
    assert.equal(r.data.purchase_date, '2024-03-01');
    assert.equal(r.data.purchase_cost, 1299.5);
    assert.equal(r.data.hostname, 'nb-test');
  });

  test('Seriennummer und Inventarnummer eindeutig (ohne Groß-/Kleinschreibung)', async () => {
    await admin.post('/api/assets', { model_id: ids.model, serial: 'UNIQ-1' });
    const dup = await admin.post('/api/assets', { model_id: ids.model, serial: 'uniq-1' });
    assert.equal(dup.status, 409);
    assert.ok(dup.data.details.fields.serial);
  });

  test('Verknüpfung auf nicht existierendes Modell abgelehnt', async () => {
    const r = await admin.post('/api/assets', { model_id: 99999 });
    assert.equal(r.status, 400);
  });

  test('Ausgabe & Rücknahme mit Statuswechsel und Historie', async () => {
    const a = (await admin.post('/api/assets', { model_id: ids.model, serial: 'CO-1' })).data;
    assert.equal(a.status, 'in_stock');
    const co = await admin.post(`/api/assets/${a.id}/checkout`, { employee_id: ids.emp, note: 'Übergabe' });
    assert.equal(co.status, 200);
    assert.equal(co.data.status, 'deployed');
    assert.equal(co.data.employee_id, ids.emp);
    // doppelte Ausgabe verhindern
    assert.equal((await admin.post(`/api/assets/${a.id}/checkout`, { employee_id: ids.emp })).status, 409);
    // Status darf nicht direkt geändert werden, solange ausgegeben
    assert.equal((await admin.put(`/api/assets/${a.id}`, { status: 'in_stock' })).status, 409);
    // Löschen verhindert, solange ausgegeben
    assert.equal((await admin.del(`/api/assets/${a.id}`)).status, 409);
    // employee_id ist schreibgeschützt
    await admin.put(`/api/assets/${a.id}`, { employee_id: null, name: 'Neu' });
    assert.equal((await admin.get(`/api/assets/${a.id}`)).data.employee_id, ids.emp);
    const ci = await admin.post(`/api/assets/${a.id}/checkin`, { status: 'defective', note: 'Display gebrochen' });
    assert.equal(ci.data.status, 'defective');
    assert.equal(ci.data.employee_id, null);
    // defekte Geräte können nicht ausgegeben werden
    assert.equal((await admin.post(`/api/assets/${a.id}/checkout`, { employee_id: ids.emp })).status, 409);
    const hist = await admin.get(`/api/activity?entity=assets&entity_id=${a.id}`);
    const actions = hist.data.rows.map((r) => r.action);
    assert.ok(actions.includes('checkout') && actions.includes('checkin') && actions.includes('create'));
  });

  test('Status „Im Einsatz“ nur über Ausgabe', async () => {
    const r = await admin.post('/api/assets', { model_id: ids.model, status: 'deployed' });
    assert.equal(r.status, 400);
  });

  test('Inaktive Mitarbeiter erhalten keine Geräte', async () => {
    const e = (await admin.post('/api/employees', { first_name: 'Ex', last_name: 'Mitarbeiter', active: false })).data;
    const a = (await admin.post('/api/assets', { model_id: ids.model })).data;
    assert.equal((await admin.post(`/api/assets/${a.id}/checkout`, { employee_id: e.id })).status, 409);
  });

  test('Restbuchwert (lineare AfA, monatsgenau)', async () => {
    const d = new Date();
    d.setUTCMonth(d.getUTCMonth() - 11);
    const date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
    const a = (await admin.post('/api/assets', { model_id: ids.model, purchase_cost: 3600, purchase_date: date })).data;
    // 12 von 36 Monaten (inkl. Kaufmonat) abgeschrieben → 2400 €
    assert.equal(a.book_value, 2400);
  });

  test('Inventur setzt Datum und nächste Fälligkeit; Massen-Inventur per Scan', async () => {
    const a = (await admin.post('/api/assets', { model_id: ids.model, serial: 'AUD-1' })).data;
    const r = await admin.post(`/api/assets/${a.id}/audit`, { location_id: ids.loc });
    assert.equal(r.data.last_audit, new Date().toISOString().slice(0, 10));
    assert.ok(r.data.next_audit > r.data.last_audit);
    const bulk = await admin.post('/api/audit/bulk', { asset_tags: [a.asset_tag, 'aud-1', 'GIBT-ES-NICHT'] });
    assert.equal(bulk.data.audited, 1);
    assert.deepEqual(bulk.data.missing, ['GIBT-ES-NICHT']);
  });

  test('Suche, Filter, Sortierung, Paging', async () => {
    await admin.post('/api/assets', { model_id: ids.model, serial: 'SEARCH-ME-42', name: 'Suchgerät' });
    const s = await admin.get('/api/assets?q=search-me');
    assert.equal(s.data.total, 1);
    const multi = await admin.get('/api/assets?q=latitude%20search');
    assert.equal(multi.data.total, 1);
    const like = await admin.get('/api/assets?q=%25');
    assert.equal(like.data.total, 0, 'LIKE-Platzhalter müssen maskiert werden');
    const f = await admin.get('/api/assets?f_status=in_stock,defective&sort=-asset_tag&limit=2');
    assert.equal(f.data.rows.length, 2);
    assert.ok(f.data.rows[0].asset_tag > f.data.rows[1].asset_tag);
    assert.equal((await admin.get('/api/assets?f_status=quatsch')).status, 400);
    const exact = await admin.get('/api/search?q=SEARCH-ME-42');
    assert.ok(exact.data.results[0].exact);
  });
});

describe('Lizenzen', () => {
  test('Plätze werden gezählt und begrenzt', async () => {
    const lic = (await admin.post('/api/licenses', { name: 'JetBrains', seats: 1 })).data;
    const a1 = await admin.post(`/api/licenses/${lic.id}/assignments`, { employee_id: ids.emp });
    assert.equal(a1.status, 201);
    const asset = (await admin.post('/api/assets', { model_id: ids.model })).data;
    assert.equal((await admin.post(`/api/licenses/${lic.id}/assignments`, { asset_id: asset.id })).status, 409, 'überbucht');
    // genau ein Ziel
    assert.equal((await admin.post(`/api/licenses/${lic.id}/assignments`, { asset_id: asset.id, employee_id: ids.emp })).status, 400);
    // Plätze nicht unter Belegung reduzierbar
    const up = await admin.put(`/api/licenses/${lic.id}`, { seats: 3 });
    assert.equal(up.data.seats_used, 1);
    assert.equal(up.data.seats_free, 2);
    // gleiche Zuweisung doppelt
    assert.equal((await admin.post(`/api/licenses/${lic.id}/assignments`, { employee_id: ids.emp })).status, 409);
    await admin.post(`/api/licenses/${lic.id}/assignments`, { asset_id: asset.id });
    assert.equal((await admin.put(`/api/licenses/${lic.id}`, { seats: 1 })).status, 409);
    const list = (await admin.get(`/api/licenses/${lic.id}/assignments`)).data;
    assert.equal(list.length, 2);
    assert.equal((await admin.del(`/api/licenses/${lic.id}/assignments/${list[0].id}`)).status, 200);
  });
});

describe('Zubehör & Material', () => {
  test('Bestand nur über Buchungen; kein negativer Bestand', async () => {
    const c = (await admin.post('/api/consumables', { name: 'Netzteil', quantity: 2, min_quantity: 2 })).data;
    assert.equal(c.quantity, 2);
    await admin.put(`/api/consumables/${c.id}`, { quantity: 100 });
    assert.equal((await admin.get(`/api/consumables/${c.id}`)).data.quantity, 2, 'Bestand nicht direkt änderbar');
    assert.equal((await admin.post(`/api/consumables/${c.id}/movements`, { type: 'issue', quantity: 3 })).status, 409);
    const r = await admin.post(`/api/consumables/${c.id}/movements`, { type: 'issue', quantity: 1, employee_id: ids.emp });
    assert.equal(r.data.quantity, 1);
    const low = await admin.get('/api/consumables?low_stock=1');
    assert.ok(low.data.rows.some((x) => x.id === c.id));
    assert.equal((await admin.post(`/api/consumables/${c.id}/movements`, { type: 'receive', quantity: 10 })).data.quantity, 11);
    assert.equal((await admin.post(`/api/consumables/${c.id}/movements`, { type: 'correction', quantity: 0 })).data.quantity, 0);
    assert.equal((await admin.get(`/api/consumables/${c.id}/movements`)).data.length, 3);
  });
});

describe('Mitarbeiter & Stammdaten', () => {
  test('Offboarding nimmt Geräte zurück und gibt Lizenzen frei', async () => {
    const e = (await admin.post('/api/employees', { first_name: 'Max', last_name: 'Muster' })).data;
    const a = (await admin.post('/api/assets', { model_id: ids.model })).data;
    await admin.post(`/api/assets/${a.id}/checkout`, { employee_id: e.id });
    const lic = (await admin.post('/api/licenses', { name: 'M365', seats: 5 })).data;
    await admin.post(`/api/licenses/${lic.id}/assignments`, { employee_id: e.id });
    const dash1 = (await admin.get('/api/dashboard')).data;
    const r = await admin.post(`/api/employees/${e.id}/offboard`, { location_id: ids.loc });
    assert.deepEqual(r.data, { assets_returned: 1, licenses_released: 1 });
    const after = (await admin.get(`/api/assets/${a.id}`)).data;
    assert.equal(after.status, 'in_stock');
    assert.equal(after.location_id, ids.loc);
    assert.equal((await admin.get(`/api/employees/${e.id}`)).data.active, 0);
    assert.ok(dash1.counts.assets >= 1);
  });

  test('Standorthierarchie ohne Zyklen', async () => {
    const a = (await admin.post('/api/locations', { name: 'A' })).data;
    const b = (await admin.post('/api/locations', { name: 'B', parent_id: a.id })).data;
    assert.equal((await admin.put(`/api/locations/${a.id}`, { parent_id: b.id })).status, 400);
    assert.equal((await admin.put(`/api/locations/${a.id}`, { parent_id: a.id })).status, 400);
  });

  test('Verwendete Stammdaten nicht löschbar, unbenutzte schon', async () => {
    assert.equal((await admin.del(`/api/models/${ids.model}`)).status, 409);
    const m = (await admin.post('/api/manufacturers', { name: 'Löschbar' })).data;
    assert.equal((await admin.del(`/api/manufacturers/${m.id}`)).status, 200);
    assert.equal((await admin.get(`/api/manufacturers/${m.id}`)).status, 404);
  });

  test('Änderungsprotokoll speichert Feldänderungen, ohne Lizenzschlüssel', async () => {
    const lic = (await admin.post('/api/licenses', { name: 'Geheim', seats: 1, product_key: 'SECRET-KEY-1' })).data;
    await admin.put(`/api/licenses/${lic.id}`, { product_key: 'SECRET-KEY-2', seats: 2 });
    const log = (await admin.get(`/api/activity?entity=licenses&entity_id=${lic.id}`)).data.rows;
    const upd = log.find((r) => r.action === 'update');
    assert.deepEqual(upd.details.seats, [1, 2]);
    assert.ok(!JSON.stringify(log).includes('SECRET-KEY'));
  });

  test('Dashboard liefert Kennzahlen', async () => {
    const d = (await admin.get('/api/dashboard')).data;
    assert.ok(d.counts.assets > 0);
    assert.ok('deployed' in d.by_status);
    assert.ok(Array.isArray(d.warranty_expiring));
  });
});

describe('CSV', () => {
  test('Export mit BOM, Semikolon und Schutz vor Formel-Injection', async () => {
    await admin.post('/api/assets', { model_id: ids.model, name: '=HYPERLINK("http://evil")' });
    const res = await admin.request('GET', '/api/assets/export.csv', undefined, { raw: true });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8-BOM für Excel');
    const text = buf.toString('utf8');
    assert.ok(text.includes('ID;Inventarnummer'));
    assert.ok(text.includes(`"'=HYPERLINK(""http://evil"")"`));
  });

  test('Import: Testlauf, Fehler → nichts gespeichert, Referenzen per Name', async () => {
    const before = (await admin.get('/api/assets')).data.total;
    const bad = 'Seriennummer;Modell;Kaufdatum\nIMP-1;Latitude 5440;01.02.2024\nIMP-2;Unbekanntes Modell;2024-01-01\n';
    const r1 = await admin.post('/api/assets/import', bad);
    assert.equal(r1.data.ok, false);
    assert.equal(r1.data.errors[0].row, 3);
    assert.equal((await admin.get('/api/assets')).data.total, before, 'Alles-oder-nichts');
    const good = 'serial,model_id,status,Standort\nIMP-1,latitude 5440,Im Lager,Lager\n"IMP-2","Latitude 5440","in_stock",\n';
    const dry = await admin.post('/api/assets/import?dry_run=1', good);
    assert.equal(dry.data.ok, true);
    assert.equal(dry.data.committed, false);
    assert.equal((await admin.get('/api/assets')).data.total, before);
    const real = await admin.post('/api/assets/import', good);
    assert.equal(real.data.created, 2);
    assert.equal((await admin.get('/api/assets')).data.total, before + 2);
    // Upsert über Seriennummer
    const up = await admin.post('/api/assets/import?mode=upsert', 'Seriennummer;Notizen\nIMP-1;aktualisiert\n');
    assert.equal(up.data.updated, 1);
    const found = (await admin.get('/api/assets?q=IMP-1')).data.rows[0];
    assert.equal(found.notes, 'aktualisiert');
    assert.equal(found.location_id, ids.loc, 'leere Zellen überschreiben nichts');
  });

  test('Mitarbeiter-Import mit Ja/Nein-Feldern', async () => {
    const r = await admin.post('/api/employees/import', 'Nachname;Vorname;E-Mail;Aktiv\nMeier;Tom;tom@example.com;Ja\nKurz;Kai;kai@example.com;nein\n');
    assert.equal(r.data.created, 2);
    const kai = (await admin.get('/api/employees?q=kai@example.com')).data.rows[0];
    assert.equal(kai.active, 0);
  });
});

describe('API-Tokens & Agent', () => {
  test('Token erstellen, nutzen, widerrufen', async () => {
    const e = client(srv.base);
    await e.login('editor', 'editor-pass-123');
    const t = (await e.post('/api/tokens', { name: 'Agent' })).data;
    assert.match(t.token, /^inv_/);
    const auth = { Authorization: `Bearer ${t.token}` };
    const anon = client(srv.base);
    // Token-Anfragen brauchen keinen CSRF-Header
    const rep = await anon.post('/api/agent/report', {
      serial: 'AGENT-SN-1', manufacturer: 'Lenovo', model: 'ThinkPad X1', chassis: 'laptop', hostname: 'NB-AGENT', ip_address: '10.0.0.9',
      mac_address: '11:22:33:44:55:66', os: 'Windows 11', ram_gb: '15.7', storage_gb: 512, encrypted: true,
    }, { headers: auth, csrf: false });
    assert.equal(rep.status, 200, JSON.stringify(rep.data));
    assert.equal(rep.data.created, true);
    const again = await anon.post('/api/agent/report', { serial: 'agent-sn-1', ip_address: 'kaputt', os: 'Windows 11 24H2' }, { headers: auth, csrf: false });
    assert.equal(again.data.created, false);
    assert.deepEqual(again.data.skipped, ['ip_address']);
    const asset = (await admin.get(`/api/assets/${rep.data.id}`)).data;
    assert.equal(asset.os, 'Windows 11 24H2');
    assert.equal(asset.ip_address, '10.0.0.9');
    assert.equal(asset.encrypted, 1);
    assert.equal(asset.category_label, 'Notebook');
    // Platzhalter-Seriennummern ablehnen
    assert.equal((await anon.post('/api/agent/report', { serial: 'To Be Filled By O.E.M.' }, { headers: auth, csrf: false })).status, 400);
    // Token darf keine weiteren Tokens erzeugen
    assert.equal((await anon.post('/api/tokens', { name: 'x' }, { headers: auth, csrf: false })).status, 403);
    // Widerrufen
    await e.del(`/api/tokens/${t.id}`);
    assert.equal((await anon.get('/api/assets', { headers: auth })).status, 401);
  });

  test('Viewer-Token kann keine Agent-Daten melden', async () => {
    const v = client(srv.base);
    await v.login('viewer', 'viewer-pass-123');
    const t = (await v.post('/api/tokens', { name: 'ro' })).data;
    const r = await client(srv.base).post('/api/agent/report', { serial: 'X-1' }, { headers: { Authorization: `Bearer ${t.token}` }, csrf: false });
    assert.equal(r.status, 403);
  });
});

describe('Admin', () => {
  test('Einstellungen validiert und Präfix wirkt auf neue Inventarnummern', async () => {
    assert.equal((await admin.put('/api/admin/settings', { asset_tag_digits: '99' })).status, 400);
    await admin.put('/api/admin/settings', { asset_tag_prefix: 'HW-', asset_tag_digits: '4' });
    const a = (await admin.post('/api/assets', { model_id: ids.model })).data;
    assert.equal(a.asset_tag, 'HW-0001');
    await admin.put('/api/admin/settings', { asset_tag_prefix: 'IT-', asset_tag_digits: '6' });
  });

  test('Backup liefert SQLite-Datei', async () => {
    const res = await admin.request('GET', '/api/admin/backup', undefined, { raw: true });
    assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.subarray(0, 15).toString(), 'SQLite format 3');
  });
});
