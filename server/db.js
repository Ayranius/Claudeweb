import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { RESOURCES, storedFields, sqlType } from './schema.js';

const SCHEMA_VERSION = 1;

function resourceTableSql(name, res) {
  const cols = ['id INTEGER PRIMARY KEY AUTOINCREMENT'];
  for (const f of storedFields(res)) {
    let col = `"${f.name}" ${sqlType(f)}`;
    if (f.type === 'ref') {
      // Pflicht-Referenzen dürfen nicht ins Leere zeigen (RESTRICT),
      // optionale werden beim Löschen des Ziels geleert.
      col += ` REFERENCES "${f.ref}"(id) ON DELETE ${f.onDelete || (f.required ? 'RESTRICT' : 'SET NULL')}`;
    }
    cols.push(col);
  }
  cols.push("created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))");
  cols.push("updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))");
  const stmts = [`CREATE TABLE IF NOT EXISTS "${name}" (\n  ${cols.join(',\n  ')}\n)`];
  for (const f of storedFields(res)) {
    if (f.unique) {
      // Eindeutigkeit ohne Groß-/Kleinschreibung; NULL darf mehrfach vorkommen.
      stmts.push(`CREATE UNIQUE INDEX IF NOT EXISTS "ux_${name}_${f.name}" ON "${name}"("${f.name}" COLLATE NOCASE)`);
    } else if (f.type === 'ref' || f.filter) {
      stmts.push(`CREATE INDEX IF NOT EXISTS "ix_${name}_${f.name}" ON "${name}"("${f.name}")`);
    }
  }
  for (const group of res.uniqueTogether || []) {
    stmts.push(`CREATE UNIQUE INDEX IF NOT EXISTS "ux_${name}_${group.join('_')}" ON "${name}"(${group.map((g) => `"${g}" COLLATE NOCASE`).join(', ')})`);
  }
  return stmts;
}

const STATIC_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  display_name TEXT,
  email TEXT,
  role TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username ON users(username COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  last_used TEXT,
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS license_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id INTEGER NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  asset_id INTEGER REFERENCES assets(id) ON DELETE CASCADE,
  employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
  assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  notes TEXT,
  CHECK ((asset_id IS NOT NULL) + (employee_id IS NOT NULL) = 1)
);
CREATE INDEX IF NOT EXISTS ix_la_license ON license_assignments(license_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_la_asset ON license_assignments(license_id, asset_id) WHERE asset_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_la_employee ON license_assignments(license_id, employee_id) WHERE employee_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  consumable_id INTEGER NOT NULL REFERENCES consumables(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
  note TEXT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS ix_sm_consumable ON stock_movements(consumable_id);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  user_id INTEGER,
  username TEXT,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  entity_label TEXT,
  action TEXT NOT NULL,
  details TEXT,
  target_entity TEXT,
  target_id INTEGER
);
CREATE INDEX IF NOT EXISTS ix_activity_entity ON activity(entity, entity_id);
CREATE INDEX IF NOT EXISTS ix_activity_target ON activity(target_entity, target_id);
CREATE INDEX IF NOT EXISTS ix_activity_ts ON activity(ts);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

export function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  migrate(db);
  return db;
}

function migrate(db) {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > SCHEMA_VERSION) {
    throw new Error(`Datenbank-Schema v${version} ist neuer als diese Programmversion (v${SCHEMA_VERSION}).`);
  }
  transaction(db, () => {
    // Reihenfolge ist wichtig, damit Fremdschlüssel-Ziele existieren.
    for (const [name, res] of Object.entries(RESOURCES)) {
      for (const sql of resourceTableSql(name, res)) db.exec(sql);
    }
    db.exec(STATIC_SQL);
    // Spalten nachziehen, die in neueren Versionen zum Schema hinzugekommen sind.
    for (const [name, res] of Object.entries(RESOURCES)) {
      const existing = new Set(db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => c.name));
      for (const f of storedFields(res)) {
        if (!existing.has(f.name)) {
          db.exec(`ALTER TABLE "${name}" ADD COLUMN "${f.name}" ${sqlType(f)}${f.type === 'ref' ? ` REFERENCES "${f.ref}"(id) ON DELETE SET NULL` : ''}`);
        }
      }
    }
    const defaults = {
      asset_tag_prefix: 'IT-',
      asset_tag_digits: '6',
      company_name: 'Meine IT GmbH',
      warranty_warn_days: '60',
      license_warn_days: '60',
    };
    const ins = db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(defaults)) ins.run(k, v);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
}

// Verschachtelbare Transaktion über SAVEPOINTs.
let spCounter = 0;
export function transaction(db, fn) {
  const sp = `sp_${++spCounter}`;
  db.exec(`SAVEPOINT ${sp}`);
  try {
    const result = fn();
    db.exec(`RELEASE ${sp}`);
    return result;
  } catch (err) {
    db.exec(`ROLLBACK TO ${sp}`);
    db.exec(`RELEASE ${sp}`);
    throw err;
  }
}

export function getSettings(db) {
  const out = {};
  for (const row of db.prepare('SELECT key, value FROM settings').all()) out[row.key] = row.value;
  return out;
}
