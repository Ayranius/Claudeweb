import { openDatabase } from './db.js';
import { createApp } from './app.js';
import { hashPassword, generatePassword } from './auth.js';
import { validatePassword } from './validate.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DB_FILE = process.env.INVENTAR_DB || './data/inventar.sqlite';
const SECURE = process.env.INVENTAR_SECURE_COOKIES === '1';
const TRUST_PROXY = process.env.INVENTAR_TRUST_PROXY === '1';

const db = openDatabase(DB_FILE);

// Erststart: Administrator anlegen
if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0) {
  const username = process.env.INVENTAR_ADMIN_USER || 'admin';
  let password = process.env.INVENTAR_ADMIN_PASSWORD;
  if (password) {
    const err = validatePassword(password);
    if (err) { console.error(`INVENTAR_ADMIN_PASSWORD: ${err}`); process.exit(1); }
  }
  const generated = !password;
  if (generated) password = generatePassword();
  db.prepare('INSERT INTO users(username, display_name, role, password_hash, must_change_password) VALUES (?,?,?,?,?)')
    .run(username, 'Administrator', 'admin', hashPassword(password), generated ? 1 : 0);
  console.log('──────────────────────────────────────────────');
  console.log(' Erster Start: Administrator wurde angelegt');
  console.log(`   Benutzer: ${username}`);
  if (generated) console.log(`   Passwort: ${password}   (muss beim ersten Login geändert werden)`);
  console.log('──────────────────────────────────────────────');
}

const server = createApp(db, { secureCookies: SECURE, trustProxy: TRUST_PROXY });
server.listen(PORT, HOST, () => {
  console.log(`IT-Inventar läuft auf http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (Datenbank: ${DB_FILE})`);
});

function shutdown() {
  console.log('Beende …');
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
