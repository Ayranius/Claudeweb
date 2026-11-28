import { h, fmtMoney, fmtDate, daysUntil } from '../ui.js';
import { get } from '../api.js';
import { state, statusLabel } from '../state.js';
import { activityTable } from './resource.js';

export async function renderDashboard(root) {
  const d = await get('/api/dashboard');
  root.append(h('div', { class: 'page-head' }, h('h1', {}, 'Übersicht'), h('span', { class: 'muted' }, state.settings.company_name || '')));

  const kpi = (label, value, href, sub) => h('a', { class: 'stat link', href }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), sub ? h('div', { class: 'stat-sub' }, sub) : null);
  root.append(h('div', { class: 'stat-row' },
    kpi('Geräte aktiv', d.counts.assets_active, '#/r/assets?active_only=1', `${d.counts.assets} insgesamt`),
    kpi('Im Einsatz', d.by_status.deployed, '#/r/assets?f_status=deployed'),
    kpi('Im Lager', d.by_status.in_stock, '#/r/assets?f_status=in_stock'),
    kpi('Lizenzen', d.counts.licenses, '#/r/licenses'),
    kpi('Mitarbeiter', d.counts.employees, '#/r/employees?f_active=1'),
    kpi('Restbuchwert', fmtMoney(d.value.book_total), '#/r/assets?active_only=1', `Anschaffung ${fmtMoney(d.value.purchase_total)}`),
    kpi('Lagerwert Material', fmtMoney(d.value.stock_total), '#/r/consumables'),
    kpi('Software-Kosten p. a.', fmtMoney(d.value.license_yearly), '#/r/licenses', 'laufende Abos')));

  // Handlungsbedarf
  const alerts = [];
  const alert = (count, text, href, level = 'warn') => { if (count) alerts.push(h('a', { class: `alert ${level}`, href }, h('strong', {}, String(count)), ' ', text)); };
  alert(d.warranty_expiring.length, `Garantien enden in ≤ ${d.warn_days.warranty} Tagen`, `#/r/assets?warranty_expiring=${d.warn_days.warranty}`);
  alert(d.licenses_expiring.length, `Lizenzen laufen ab / Kündigungsfrist in ≤ ${d.warn_days.license} Tagen`, `#/r/licenses?expiring=${d.warn_days.license}`);
  alert(d.licenses_overused.length, 'Lizenzen voll belegt', '#/r/licenses', 'info');
  alert(d.low_stock.length, 'Artikel unter Mindestbestand', '#/r/consumables?low_stock=1');
  alert(d.audit_due, 'Geräte mit fälliger Inventur', '#/r/assets?audit_due=1');
  alert(d.overdue_checkins.length, 'überfällige Rückgaben', '#/r/assets?overdue_checkin=1', 'bad');
  alert(d.offboarding_open.length, 'ausgetretene Mitarbeiter haben noch Geräte', '#/r/employees?f_active=0', 'bad');
  alert(d.eol, 'Geräte haben das Lebensende (EOL) erreicht', '#/r/assets?active_only=1&sort=purchase_date', 'info');
  alert(d.unencrypted_deployed, 'ausgegebene Rechner ohne Festplattenverschlüsselung', '#/r/assets?f_status=deployed&f_encrypted=0&f_hostname=notnull', 'bad');
  root.append(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Handlungsbedarf')),
    alerts.length ? h('div', { class: 'alerts' }, alerts) : h('p', { class: 'muted' }, '✓ Alles im grünen Bereich.')));

  const grid = h('div', { class: 'grid-2' });
  // Status-Verteilung als Balken
  const totalStatus = Object.values(d.by_status).reduce((a, b) => a + b, 0) || 1;
  grid.append(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Geräte nach Status')),
    h('div', { class: 'bars' }, state.meta.asset_status.map((s) => bar(statusLabel(s.value), d.by_status[s.value], totalStatus, `#/r/assets?f_status=${s.value}`, `st-${s.value}`)))));
  const maxCat = Math.max(1, ...d.by_category.map((c) => c.n));
  grid.append(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Aktive Geräte nach Kategorie')),
    d.by_category.length ? h('div', { class: 'bars' }, d.by_category.map((c) => bar(c.name, c.n, maxCat, `#/r/assets?category_id=${c.id}&active_only=1`, 'cat'))) : h('p', { class: 'muted' }, 'Noch keine Kategorien')));

  const listCard = (title, items, render, empty) => h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, title)),
    items.length ? h('ul', { class: 'plain' }, items.map(render)) : h('p', { class: 'muted' }, empty));
  const inDays = (date) => { const n = daysUntil(date); return n < 0 ? `seit ${-n} T. abgelaufen` : n === 0 ? 'heute' : `in ${n} T.`; };
  grid.append(listCard('Garantie läuft ab', d.warranty_expiring, (a) => h('li', {}, h('a', { href: `#/r/assets/${a.id}` }, a.asset_tag), ` ${a.model} – ${fmtDate(a.warranty_until)} `, h('span', { class: 'muted' }, `(${inDays(a.warranty_until)})`)), 'Keine Garantien laufen demnächst ab.'));
  grid.append(listCard('Lizenzen: Ablauf & Kündigungsfristen', d.licenses_expiring, (l) => h('li', {}, h('a', { href: `#/r/licenses/${l.id}` }, l.name),
    l.termination_date && daysUntil(l.termination_date) >= 0 ? ` – kündigen bis ${fmtDate(l.termination_date)} ` : ` – Ablauf ${fmtDate(l.expiration_date)} `,
    h('span', { class: 'muted' }, `(${inDays(l.termination_date && daysUntil(l.termination_date) >= 0 ? l.termination_date : l.expiration_date)})`)), 'Keine Lizenzen laufen demnächst ab.'));
  grid.append(listCard('Mindestbestand unterschritten', d.low_stock, (c) => h('li', {}, h('a', { href: `#/r/consumables/${c.id}` }, c.name), ` – Bestand ${c.quantity} (min. ${c.min_quantity})`), 'Alle Bestände ausreichend.'));
  grid.append(listCard('Offboarding offen', d.offboarding_open, (e) => h('li', {}, h('a', { href: `#/r/employees/${e.id}` }, e.name), ` – ${e.assets} Gerät(e)${e.exit_date ? `, Austritt ${fmtDate(e.exit_date)}` : ''}`), 'Keine offenen Rückgaben ausgetretener Mitarbeiter.'));
  root.append(grid);

  root.append(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Letzte Aktivitäten'), h('a', { href: '#/activity' }, 'Alle anzeigen')),
    d.recent.length ? activityTable(d.recent.map((r) => ({ ...r, details: safeJson(r.details) })), { showEntity: true }) : h('p', { class: 'muted' }, 'Noch keine Aktivitäten')));
}

function safeJson(s) { try { return s ? JSON.parse(s) : null; } catch { return null; } }

function bar(label, value, max, href, cls) {
  const fill = h('span', { class: `bar-fill ${cls}` });
  fill.style.width = `${Math.round((value / max) * 100)}%`;
  return h('a', { class: 'bar', href }, h('span', { class: 'bar-label' }, label), h('span', { class: 'bar-track' }, fill), h('span', { class: 'bar-value' }, String(value)));
}
