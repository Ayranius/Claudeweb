import { h, clear, showError, toast } from './ui.js';
import { get, post, setUnauthorizedHandler, qs } from './api.js';
import { state, can } from './state.js';
import { parseHash, navigate } from './router.js';
import { renderList, renderDetail, renderForm } from './views/resource.js';
import { renderDashboard } from './views/dashboard.js';
import { renderLabels, renderAudit, renderImport, renderActivity, renderSearch } from './views/tools.js';
import { renderUsers, renderSettings, renderAccount } from './views/admin.js';

const app = document.getElementById('app');

const NAV = [
  { section: 'Allgemein' },
  { href: '#/dashboard', label: 'Übersicht', icon: '◧' },
  { href: '#/audit', label: 'Inventur', icon: '✓', role: 'editor' },
  { section: 'Bestand' },
  { href: '#/r/assets', label: 'Hardware', icon: '🖥' },
  { href: '#/r/licenses', label: 'Lizenzen', icon: '🔑' },
  { href: '#/r/consumables', label: 'Zubehör & Material', icon: '📦' },
  { href: '#/r/maintenances', label: 'Wartungen', icon: '🔧' },
  { section: 'Organisation' },
  { href: '#/r/employees', label: 'Mitarbeiter', icon: '👤' },
  { href: '#/r/locations', label: 'Standorte', icon: '📍' },
  { section: 'Stammdaten' },
  { href: '#/r/models', label: 'Modelle', icon: '▤' },
  { href: '#/r/categories', label: 'Kategorien', icon: '▦' },
  { href: '#/r/manufacturers', label: 'Hersteller', icon: '🏭' },
  { href: '#/r/suppliers', label: 'Lieferanten', icon: '🚚' },
  { section: 'System' },
  { href: '#/activity', label: 'Änderungsprotokoll', icon: '🕘' },
  { href: '#/admin/users', label: 'Benutzer', icon: '👥', role: 'admin' },
  { href: '#/admin/settings', label: 'Einstellungen', icon: '⚙', role: 'admin' },
];

let main;
let navEl;

function renderLogin(message) {
  clear(app);
  app.className = 'login-page';
  const err = h('div', { class: 'error', role: 'alert' }, message || '');
  const user = h('input', { id: 'u', name: 'username', autocomplete: 'username', required: true, autofocus: true });
  const pass = h('input', { id: 'p', name: 'password', type: 'password', autocomplete: 'current-password', required: true });
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Anmelden');
  const form = h('form', { class: 'login card' },
    h('div', { class: 'brand big' }, h('span', { class: 'logo' }, '▣'), ' IT-Inventar'),
    h('div', { class: 'field' }, h('label', { for: 'u' }, 'Benutzername'), user),
    h('div', { class: 'field' }, h('label', { for: 'p' }, 'Passwort'), pass),
    err, btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true;
    err.textContent = '';
    try {
      await post('/api/auth/login', { username: user.value, password: pass.value });
      await boot();
    } catch (ex) {
      err.textContent = ex.message;
      pass.value = '';
      pass.focus();
    } finally { btn.disabled = false; }
  });
  app.append(form);
  user.focus();
}

function renderShell() {
  clear(app);
  app.className = 'shell';
  navEl = h('nav', { class: 'sidebar', 'aria-label': 'Hauptnavigation' });
  for (const item of NAV) {
    if (item.section) { navEl.append(h('div', { class: 'nav-section' }, item.section)); continue; }
    if (item.role && !can(item.role)) continue;
    navEl.append(h('a', { href: item.href, class: 'nav-link' }, h('span', { class: 'nav-icon', 'aria-hidden': 'true' }, item.icon), item.label));
  }
  const search = h('input', { type: 'search', class: 'global-search', placeholder: 'Suche oder Barcode scannen …  ( / )', 'aria-label': 'Globale Suche' });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && search.value.trim()) {
      navigate(`#/search${qs({ q: search.value.trim(), auto: '1' })}`);
      search.value = '';
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) { e.preventDefault(); search.focus(); }
  });
  const menuBtn = h('button', { class: 'icon-btn menu-toggle', 'aria-label': 'Menü', onclick: () => app.classList.toggle('nav-open') }, '☰');
  const top = h('header', { class: 'topbar' },
    menuBtn,
    h('a', { class: 'brand', href: '#/dashboard' }, h('span', { class: 'logo' }, '▣'), h('span', {}, 'IT-Inventar'), h('span', { class: 'brand-sub' }, state.settings.company_name || '')),
    search,
    h('div', { class: 'user-menu' },
      h('a', { href: '#/account', class: 'user-link', title: 'Mein Konto' }, '👤 ', state.user.display_name || state.user.username),
      h('button', {
        class: 'btn small ghost', onclick: async () => {
          try { await post('/api/auth/logout'); } catch { /* egal */ }
          state.user = null; location.hash = ''; renderLogin('Sie wurden abgemeldet.');
        },
      }, 'Abmelden')));
  main = h('main', { class: 'content', id: 'main', tabindex: '-1' });
  app.append(top, navEl, main, h('footer', { class: 'footer' }, `IT-Inventar ${state.version}`));
}

function highlightNav(path) {
  for (const a of navEl.querySelectorAll('a')) {
    const target = a.getAttribute('href').slice(1);
    a.classList.toggle('active', path === target || path.startsWith(target + '/'));
  }
}

async function route() {
  if (!state.user) return;
  const { segments, query, path } = parseHash();
  app.classList.remove('nav-open');
  if (state.user.must_change_password) {
    clear(main); renderAccount(main, { forced: true }); return;
  }
  highlightNav(path);
  clear(main);
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  const [a, b, c, d] = segments;
  try {
    if (!a || a === 'dashboard') await renderDashboard(main);
    else if (a === 'r' && b && state.meta.resources[b]) {
      if (!c) await renderList(main, b, query);
      else if (c === 'new') {
        if (!can('editor')) throw new Error('Keine Berechtigung');
        await renderForm(main, b, null, Object.fromEntries(Object.entries(query).filter(([k]) => k !== '_')));
      } else if (d === 'edit') {
        if (!can('editor')) throw new Error('Keine Berechtigung');
        await renderForm(main, b, Number(c));
      } else await renderDetail(main, b, Number(c));
    } else if (a === 'labels') await renderLabels(main, query);
    else if (a === 'audit') renderAudit(main);
    else if (a === 'import' && b) renderImport(main, b);
    else if (a === 'activity') await renderActivity(main, query);
    else if (a === 'search') await renderSearch(main, query);
    else if (a === 'account') await renderAccount(main);
    else if (a === 'admin' && b === 'users' && can('admin')) await renderUsers(main);
    else if (a === 'admin' && b === 'settings' && can('admin')) await renderSettings(main);
    else main.append(h('div', { class: 'empty-state' }, 'Seite nicht gefunden. ', h('a', { href: '#/dashboard' }, 'Zur Übersicht')));
  } catch (e) {
    if (e.status === 401) return;
    main.append(h('div', { class: 'empty-state error' }, e.message));
  }
}

async function boot() {
  try {
    const me = await get('/api/auth/me');
    if (!me.user) { state.user = null; renderLogin(); return; }
    state.user = me.user;
    state.settings = me.settings;
    state.version = me.version;
  } catch (e) {
    if (e.status === 401) { renderLogin(); return; }
    clear(app).append(h('div', { class: 'empty-state error' }, `Server nicht erreichbar: ${e.message}`));
    return;
  }
  if (!state.user.must_change_password) {
    try { state.meta = await get('/api/meta'); } catch (e) { showError(e); return; }
  } else {
    state.meta = { resources: {}, roles: [], asset_status: [] };
  }
  renderShell();
  route();
}

setUnauthorizedHandler(() => {
  if (!state.user) return;
  state.user = null;
  renderLogin('Ihre Sitzung ist abgelaufen. Bitte erneut anmelden.');
});
window.addEventListener('hashchange', route);
window.addEventListener('app:reload', () => boot());
window.addEventListener('unhandledrejection', (e) => { if (e.reason?.status !== 401) toast(e.reason?.message || 'Unerwarteter Fehler', 'error'); });
boot();
