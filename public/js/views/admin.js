import { h, clear, toast, showError, modal, confirmDialog, fmtDateTime, applyFieldErrors } from '../ui.js';
import { get, post, put, del, download } from '../api.js';
import { state } from '../state.js';

function simpleForm(fields, onSubmit, label) {
  const form = h('form', { class: 'form', novalidate: true });
  const grid = h('div', { class: 'form-grid one' });
  const controls = {};
  for (const f of fields) {
    let c;
    if (f.type === 'select') c = h('select', { id: `sf_${f.name}`, name: f.name }, f.options.map((o) => h('option', { value: o.value, selected: o.value === f.value }, o.label)));
    else if (f.type === 'checkbox') c = h('input', { id: `sf_${f.name}`, type: 'checkbox', checked: !!f.value });
    else c = h('input', { id: `sf_${f.name}`, name: f.name, type: f.type || 'text', value: f.value ?? '', autocomplete: f.autocomplete || 'off', required: f.required });
    controls[f.name] = c;
    grid.append(h('div', { class: 'field', dataset: { field: f.name } },
      f.type === 'checkbox' ? h('div', { class: 'checkline' }, c, h('label', { for: `sf_${f.name}` }, f.label)) : [h('label', { for: `sf_${f.name}` }, f.label), c],
      f.help ? h('div', { class: 'help' }, f.help) : null));
  }
  const btn = h('button', { class: 'btn primary', type: 'submit' }, label);
  form.append(grid, h('div', { class: 'form-actions' }, btn));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    for (const [k, c] of Object.entries(controls)) body[k] = c.type === 'checkbox' ? c.checked : c.value;
    btn.disabled = true;
    try { await onSubmit(body, form); } catch (err) { applyFieldErrors(form, err); showError(err); } finally { btn.disabled = false; }
  });
  return form;
}

// ======================= BENUTZER =======================
export async function renderUsers(root) {
  const roles = state.meta.roles;
  const roleLabel = (r) => roles.find((x) => x.value === r)?.label ?? r;
  const head = h('div', { class: 'page-head' }, h('h1', {}, 'Benutzer & Rollen'), h('button', { class: 'btn primary', onclick: () => openEdit(null) }, '+ Benutzer'));
  const card = h('div', { class: 'card' });
  root.append(head, h('p', { class: 'muted' }, 'Administrator: alles inkl. Benutzerverwaltung, Einstellungen, Backup und Löschen von Geräten/Lizenzen. Bearbeiter: Daten pflegen, Ausgaben, Inventur. Nur Lesen: Einsicht ohne Lizenzschlüssel.'), card);

  const load = async () => {
    const users = await get('/api/admin/users');
    clear(card).append(h('table', { class: 'data' },
      h('thead', {}, h('tr', {}, ['Benutzername', 'Name', 'E-Mail', 'Rolle', 'Status', 'Letzte Anmeldung', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, users.map((u) => h('tr', {},
        h('td', {}, u.username), h('td', {}, u.display_name || ''), h('td', {}, u.email || ''), h('td', {}, roleLabel(u.role)),
        h('td', {}, u.active ? h('span', { class: 'badge st-in_stock' }, 'aktiv') : h('span', { class: 'badge st-retired' }, 'gesperrt'), u.must_change_password ? h('span', { class: 'badge st-ordered' }, 'PW-Wechsel') : null),
        h('td', { class: 'muted' }, fmtDateTime(u.last_login) || 'nie'),
        h('td', { class: 'right' },
          h('button', { class: 'btn small', onclick: () => openEdit(u) }, 'Bearbeiten'),
          u.id !== state.user.id ? h('button', {
            class: 'btn small danger ghost', onclick: async () => {
              if (!(await confirmDialog(`Benutzer „${u.username}“ löschen?`, { okLabel: 'Löschen', danger: true }))) return;
              try { await del(`/api/admin/users/${u.id}`); toast('Gelöscht'); load(); } catch (e) { showError(e); }
            },
          }, 'Löschen') : null))))));
  };

  function openEdit(u) {
    const m = modal(u ? `Benutzer ${u.username}` : 'Neuer Benutzer', simpleForm([
      { name: 'username', label: 'Benutzername', value: u?.username, required: true },
      { name: 'display_name', label: 'Anzeigename', value: u?.display_name },
      { name: 'email', label: 'E-Mail', type: 'email', value: u?.email },
      { name: 'role', label: 'Rolle', type: 'select', value: u?.role || 'editor', options: roles },
      ...(u ? [{ name: 'active', label: 'Aktiv', type: 'checkbox', value: u.active }] : []),
      { name: 'password', label: u ? 'Neues Passwort (leer = unverändert)' : 'Initialpasswort', type: 'password', autocomplete: 'new-password', help: 'Mindestens 10 Zeichen. Der Benutzer muss es bei der ersten Anmeldung ändern.' },
    ], async (body) => {
      if (u && !body.password) delete body.password;
      if (u) await put(`/api/admin/users/${u.id}`, body); else await post('/api/admin/users', body);
      m.close(); toast('Gespeichert'); load();
    }, 'Speichern'));
  }
  await load();
}

// ======================= EINSTELLUNGEN =======================
export async function renderSettings(root) {
  const s = await get('/api/admin/settings');
  root.append(h('div', { class: 'page-head' }, h('h1', {}, 'Einstellungen')));
  root.append(h('div', { class: 'card' }, simpleForm([
    { name: 'company_name', label: 'Firmenname (erscheint auf Etiketten)', value: s.company_name },
    { name: 'asset_tag_prefix', label: 'Präfix Inventarnummer', value: s.asset_tag_prefix, help: 'z. B. IT- → IT-000123' },
    { name: 'asset_tag_digits', label: 'Stellen der laufenden Nummer', type: 'number', value: s.asset_tag_digits },
    { name: 'warranty_warn_days', label: 'Warnung vor Garantieende (Tage)', type: 'number', value: s.warranty_warn_days },
    { name: 'license_warn_days', label: 'Warnung vor Lizenzablauf/Kündigungsfrist (Tage)', type: 'number', value: s.license_warn_days },
  ], async (body) => {
    const saved = await put('/api/admin/settings', body);
    state.settings.company_name = saved.company_name;
    document.querySelector('.brand-sub')?.replaceChildren(saved.company_name || '');
    toast('Einstellungen gespeichert');
  }, 'Speichern')));
  root.append(h('div', { class: 'card' }, h('h2', {}, 'Datensicherung'),
    h('p', { class: 'muted' }, 'Lädt eine konsistente Kopie der kompletten SQLite-Datenbank herunter (auch im laufenden Betrieb). Wiederherstellen: Server stoppen, Datei als data/inventar.sqlite ablegen, Server starten. Für automatische Sicherungen siehe README (scripts/backup.sh).'),
    h('button', { class: 'btn', onclick: () => download('/api/admin/backup', 'inventar-backup.sqlite').then(() => toast('Backup heruntergeladen')).catch(showError) }, 'Backup herunterladen')));
}

// ======================= KONTO =======================
export async function renderAccount(root, { forced = false } = {}) {
  root.append(h('div', { class: 'page-head' }, h('h1', {}, forced ? 'Bitte Passwort ändern' : 'Mein Konto')));
  if (forced) root.append(h('p', {}, 'Ihr Passwort wurde von einem Administrator vergeben. Bitte legen Sie ein eigenes Passwort fest, um fortzufahren.'));
  root.append(h('div', { class: 'card' }, h('h2', {}, 'Passwort ändern'), simpleForm([
    { name: 'current_password', label: 'Aktuelles Passwort', type: 'password', autocomplete: 'current-password', required: true },
    { name: 'new_password', label: 'Neues Passwort (mind. 10 Zeichen)', type: 'password', autocomplete: 'new-password', required: true },
    { name: 'confirm', label: 'Neues Passwort wiederholen', type: 'password', autocomplete: 'new-password', required: true },
  ], async (body, form) => {
    if (body.new_password !== body.confirm) { applyFieldErrors(form, { details: { fields: { confirm: 'Stimmt nicht überein' } } }); return; }
    await post('/api/auth/password', { current_password: body.current_password, new_password: body.new_password });
    toast('Passwort geändert');
    if (forced) { state.user.must_change_password = false; location.hash = '#/dashboard'; window.dispatchEvent(new Event('app:reload')); }
    else form.reset();
  }, 'Passwort ändern')));
  if (forced) return;

  // API-Tokens
  const tokenCard = h('div', { class: 'card' });
  root.append(tokenCard);
  const loadTokens = async () => {
    const tokens = await get('/api/tokens');
    clear(tokenCard).append(
      h('div', { class: 'card-head' }, h('h2', {}, 'API-Tokens'), h('button', {
        class: 'btn small', onclick: () => {
          const m = modal('Neues API-Token', simpleForm([
            { name: 'name', label: 'Bezeichnung (z. B. „Agent Windows-Clients“)', required: true },
            { name: 'expires_days', label: 'Gültig für Tage (leer = unbegrenzt)', type: 'number' },
          ], async (body) => {
            const t = await post('/api/tokens', body);
            m.close();
            const code = h('code', { class: 'token-display' }, t.token);
            modal('Token erstellt', h('div', {},
              h('p', {}, 'Kopieren Sie das Token jetzt – es wird aus Sicherheitsgründen nicht erneut angezeigt.'), code,
              h('div', { class: 'form-actions' }, h('button', { class: 'btn primary', onclick: () => navigator.clipboard?.writeText(t.token).then(() => toast('Kopiert')) }, 'Kopieren'))));
            loadTokens();
          }, 'Erstellen'));
        },
      }, '+ Token')),
      h('p', { class: 'muted' }, `Tokens haben dieselben Rechte wie Ihr Konto (${state.meta.roles.find((r) => r.value === state.user.role)?.label}). Verwendung: Header „Authorization: Bearer <token>“.`),
      tokens.length ? h('table', { class: 'data compact' }, h('thead', {}, h('tr', {}, ['Name', 'Präfix', 'Erstellt', 'Zuletzt benutzt', 'Läuft ab', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, tokens.map((t) => h('tr', {}, h('td', {}, t.name), h('td', { class: 'mono' }, `${t.prefix}…`), h('td', {}, fmtDateTime(t.created_at)), h('td', {}, fmtDateTime(t.last_used) || 'nie'), h('td', {}, fmtDateTime(t.expires_at) || '–'),
          h('td', { class: 'right' }, h('button', {
            class: 'btn small danger ghost', onclick: async () => {
              if (!(await confirmDialog(`Token „${t.name}“ widerrufen?`, { okLabel: 'Widerrufen', danger: true }))) return;
              try { await del(`/api/tokens/${t.id}`); toast('Widerrufen'); loadTokens(); } catch (e) { showError(e); }
            },
          }, 'Widerrufen')))))) : h('p', { class: 'muted' }, 'Keine Tokens vorhanden.'));
  };
  await loadTokens();

  const origin = location.origin;
  root.append(h('div', { class: 'card' }, h('h2', {}, 'Automatische Erfassung (Agent)'),
    h('p', {}, 'Clients können ihre Hardwaredaten selbst melden (Seriennummer, Hersteller, Modell, Hostname, IP, MAC, Betriebssystem, CPU, RAM, Speicher, BitLocker/LUKS-Status). Bekannte Geräte werden über die Seriennummer aktualisiert, neue im Status „Im Lager“ angelegt.'),
    h('ol', { class: 'steps' },
      h('li', {}, 'API-Token mit einem Bearbeiter-Konto erstellen (oben).'),
      h('li', {}, 'Skript herunterladen: ', h('a', { href: '/agent/inventar-agent.ps1' }, 'Windows (PowerShell)'), ' · ', h('a', { href: '/agent/inventar-agent.sh' }, 'Linux/macOS (Bash)')),
      h('li', {}, 'Per GPO/Intune/Aufgabenplanung oder cron regelmäßig ausführen:')),
    h('pre', { class: 'code' }, `powershell -ExecutionPolicy Bypass -File inventar-agent.ps1 -Server ${origin} -Token inv_…\n\n./inventar-agent.sh ${origin} inv_…`)));
}
