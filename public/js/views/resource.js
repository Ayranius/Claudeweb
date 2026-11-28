import { h, clear, toast, showError, modal, confirmDialog, fmtMoney, fmtDate, fmtDateTime, applyFieldErrors, debounce, todayIso } from '../ui.js';
import { get, post, put, del, qs, download } from '../api.js';
import { state, can, statusLabel, ACTION_LABELS, ENTITY_LABELS } from '../state.js';
import { fieldInput, renderValue, formatValue, refPicker } from '../fields.js';
import { navigate, parseHash } from '../router.js';
import { openLabels } from './tools.js';

const SPECIAL_FILTERS = {
  warranty_expiring: (v) => `Garantie endet in ≤ ${v} Tagen`,
  audit_due: () => 'Inventur fällig',
  overdue_checkin: () => 'Rückgabe überfällig',
  active_only: () => 'Nur aktive Geräte',
  category_id: (v) => `Kategorie #${v}`,
  expiring: (v) => `Läuft ab in ≤ ${v} Tagen`,
  low_stock: () => 'Unter Mindestbestand',
};

const res = (name) => state.meta.resources[name];
const stored = (r) => r.fields.filter((f) => f.type !== 'section');

// ======================= LISTE =======================
export async function renderList(root, resName, query) {
  const r = res(resName);
  const fields = stored(r);
  const listFields = fields.filter((f) => f.list);
  const params = { limit: 50, ...query };
  const selected = new Set();

  const head = h('div', { class: 'page-head' },
    h('h1', {}, r.label),
    h('div', { class: 'actions' },
      can('editor') ? h('a', { class: 'btn primary', href: `#/r/${resName}/new` }, `+ ${r.singular} anlegen`) : null,
      can('editor') ? h('a', { class: 'btn', href: `#/import/${resName}` }, 'Import') : null,
      h('button', { class: 'btn', onclick: () => download(`/api/${resName}/export.csv${qs(apiParams())}`, `${resName}.csv`).catch(showError) }, 'CSV-Export')));

  const searchInput = h('input', { type: 'search', placeholder: 'Suchen …', value: params.q ?? '', 'aria-label': 'Suchen', class: 'search' });
  searchInput.addEventListener('input', debounce(() => update({ q: searchInput.value, offset: 0 }), 300));

  const filterBar = h('div', { class: 'filters' }, searchInput);
  for (const f of fields.filter((x) => x.filter)) {
    const key = `f_${f.name}`;
    if (f.type === 'enum' || f.type === 'bool') {
      const options = f.type === 'bool' ? [{ value: '1', label: 'Ja' }, { value: '0', label: 'Nein' }] : f.options;
      const sel = h('select', { 'aria-label': f.label, onchange: () => update({ [key]: sel.value, offset: 0 }) },
        h('option', { value: '' }, `${f.label}: alle`),
        options.map((o) => h('option', { value: o.value, selected: String(params[key] ?? '') === o.value }, o.label)));
      filterBar.append(sel);
    } else if (f.type === 'ref') {
      const picker = refPicker(f, params[key] ? Number(params[key]) : null, '', undefined);
      picker.el.classList.add('filter-combo');
      const inp = picker.el.querySelector('input');
      inp.placeholder = `${f.label} …`;
      inp.setAttribute('aria-label', f.label);
      if (params[key]) get(`/api/${f.ref}/${Number(params[key])}`).then((row) => picker.setValue(row.id, row._label)).catch(() => {});
      picker.el.addEventListener('change', (e) => update({ [key]: e.detail.id, offset: 0 }));
      picker.el.querySelector('.combo-clear').addEventListener('click', () => update({ [key]: '', offset: 0 }));
      filterBar.append(picker.el);
    } else {
      const inp = h('input', { type: 'text', placeholder: f.label, value: params[key] ?? '', 'aria-label': f.label });
      inp.addEventListener('change', () => update({ [key]: inp.value, offset: 0 }));
      filterBar.append(inp);
    }
  }
  const chips = h('div', { class: 'chips' });
  for (const [k, fmt] of Object.entries(SPECIAL_FILTERS)) {
    if (params[k] === undefined) continue;
    chips.append(h('span', { class: 'chip' }, fmt(params[k]), h('button', { class: 'icon-btn', 'aria-label': 'Filter entfernen', onclick: () => update({ [k]: undefined, offset: 0 }) }, '×')));
  }
  if (resName === 'assets' && params.active_only === undefined && !params.f_status) {
    chips.append(h('button', { class: 'chip ghost', onclick: () => update({ active_only: '1', offset: 0 }) }, 'Nur aktive anzeigen'));
  }

  const bulkBar = h('div', { class: 'bulkbar', hidden: true });
  const tableWrap = h('div', { class: 'table-wrap' }, h('div', { class: 'loading' }, 'Lade …'));
  const pager = h('div', { class: 'pager' });
  root.append(head, filterBar, chips, bulkBar, tableWrap, pager);

  function apiParams() {
    const p = { ...params };
    delete p.limit; delete p.offset;
    return p;
  }

  function update(changes) {
    for (const [k, v] of Object.entries(changes)) {
      if (v === undefined || v === '' || v === null) delete params[k]; else params[k] = String(v);
    }
    const hashParams = { ...params };
    if (hashParams.limit === 50 || hashParams.limit === '50') delete hashParams.limit;
    if (hashParams.offset === '0' || hashParams.offset === 0) delete hashParams.offset;
    history.replaceState(null, '', `#/r/${resName}${qs(hashParams)}`);
    load();
  }

  function refreshBulk() {
    clear(bulkBar);
    bulkBar.hidden = selected.size === 0;
    if (!selected.size) return;
    bulkBar.append(h('span', {}, `${selected.size} ausgewählt`),
      h('button', { class: 'btn small', onclick: () => openLabels([...selected]) }, 'Etiketten drucken'),
      h('button', { class: 'btn small ghost', onclick: () => { selected.clear(); load(); } }, 'Auswahl aufheben'));
  }

  let loadNo = 0;
  async function load() {
    const my = ++loadNo;
    let data;
    try { data = await get(`/api/${resName}${qs(params)}`); } catch (e) {
      if (my === loadNo) { clear(tableWrap).append(h('div', { class: 'empty-state' }, e.message)); }
      return;
    }
    if (my !== loadNo) return;
    const sort = params.sort || r.defaultSort;
    const sortField = sort.replace(/^-/, '');
    const desc = sort.startsWith('-');
    const selectable = resName === 'assets';
    const headerCells = listFields.map((f) => {
      const isSorted = sortField === f.name;
      return h('th', { 'aria-sort': isSorted ? (desc ? 'descending' : 'ascending') : 'none' },
        h('button', { class: 'th-sort', onclick: () => update({ sort: isSorted && !desc ? `-${f.name}` : f.name, offset: 0 }) },
          f.label, isSorted ? (desc ? ' ▼' : ' ▲') : ''));
    });
    const extraHead = extraColumns(resName).map((c) => h('th', {}, c.label));
    const allBox = selectable ? h('input', { type: 'checkbox', 'aria-label': 'Alle auswählen' }) : null;
    const tbody = h('tbody');
    for (const row of data.rows) {
      const box = selectable ? h('input', { type: 'checkbox', checked: selected.has(row.id), 'aria-label': 'Auswählen' }) : null;
      box?.addEventListener('change', () => { if (box.checked) selected.add(row.id); else selected.delete(row.id); refreshBulk(); });
      const tr = h('tr', { class: 'clickable', tabindex: '0' },
        selectable ? h('td', { class: 'cb' }, box) : null,
        listFields.map((f, i) => h('td', {}, i === 0 ? h('a', { href: `#/r/${resName}/${row.id}` }, formatValue(f, row) || `#${row.id}`) : renderValue(f, row))),
        extraColumns(resName).map((c) => h('td', {}, c.render(row))));
      tr.addEventListener('click', (e) => { if (!e.target.closest('a, input, button')) navigate(`#/r/${resName}/${row.id}`); });
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === tr) navigate(`#/r/${resName}/${row.id}`); });
      tbody.append(tr);
    }
    allBox?.addEventListener('change', () => {
      for (const row of data.rows) { if (allBox.checked) selected.add(row.id); else selected.delete(row.id); }
      tbody.querySelectorAll('td.cb input').forEach((b) => { b.checked = allBox.checked; });
      refreshBulk();
    });
    clear(tableWrap).append(data.rows.length
      ? h('table', { class: 'data' }, h('thead', {}, h('tr', {}, selectable ? h('th', { class: 'cb' }, allBox) : null, headerCells, extraHead)), tbody)
      : h('div', { class: 'empty-state' }, params.q || Object.keys(params).some((k) => k.startsWith('f_')) ? 'Keine Treffer für diese Filter.' : `Noch keine ${r.label} erfasst.`));

    clear(pager);
    const offset = Number(params.offset || 0);
    const limit = Number(params.limit || 50);
    if (data.total > 0) {
      pager.append(h('span', {}, `${offset + 1}–${Math.min(offset + limit, data.total)} von ${data.total}`),
        h('button', { class: 'btn small', disabled: offset === 0, onclick: () => update({ offset: Math.max(0, offset - limit) }) }, '‹ Zurück'),
        h('button', { class: 'btn small', disabled: offset + limit >= data.total, onclick: () => update({ offset: offset + limit }) }, 'Weiter ›'));
    }
    refreshBulk();
  }
  load();
}

function extraColumns(resName) {
  switch (resName) {
    case 'licenses': return [{ label: 'Belegt', render: (r) => h('span', { class: r.seats_used >= r.seats ? 'date-bad' : '' }, `${r.seats_used} / ${r.seats}`) }];
    case 'consumables': return [{ label: 'Status', render: (r) => (r.min_quantity > 0 && r.quantity <= r.min_quantity ? h('span', { class: 'badge st-defective' }, 'Nachbestellen') : h('span', { class: 'badge st-in_stock' }, 'OK')) }];
    case 'models': case 'locations': case 'categories': return [{ label: 'Geräte', render: (r) => r.asset_count }];
    case 'employees': return [{ label: 'Geräte', render: (r) => r.asset_count }];
    default: return [];
  }
}

// ======================= FORMULAR =======================
export async function renderForm(root, resName, id, prefill = {}) {
  const r = res(resName);
  let row = {};
  if (id) {
    try { row = await get(`/api/${resName}/${id}`); } catch (e) { root.append(h('div', { class: 'empty-state' }, e.message)); return; }
  } else {
    for (const f of stored(r)) if (f.default !== undefined) row[f.name] = f.default;
    Object.assign(row, prefill);
    // Labels für vorbelegte Referenzen laden
    for (const f of stored(r)) {
      if (f.type === 'ref' && row[f.name] && !row[`${f.name}_label`]) {
        try { row[`${f.name}_label`] = (await get(`/api/${f.ref}/${row[f.name]}`))._label; } catch { delete row[f.name]; }
      }
    }
  }
  const inputs = [];
  const form = h('form', { class: 'card form', novalidate: true });
  let section = h('div', { class: 'form-grid' });
  form.append(section);
  for (const f of r.fields) {
    if (f.type === 'section') {
      section = h('div', { class: 'form-grid' });
      form.append(h('h3', { class: 'form-section' }, f.label), section);
      continue;
    }
    if (f.readonly || (id && f.readonlyAfterCreate)) continue;
    const input = fieldInput(f, row[f.name], row);
    if (f.type === 'textarea') input.el.classList.add('span-2');
    inputs.push(input);
    section.append(input.el);
  }
  if (resName === 'assets' && !id) {
    const tagInput = form.querySelector('[data-field="asset_tag"] input');
    get('/api/assets/next-tag').then((d) => { tagInput.placeholder = `automatisch: ${d.asset_tag}`; }).catch(() => {});
  }
  const submit = h('button', { class: 'btn primary', type: 'submit' }, id ? 'Speichern' : 'Anlegen');
  const anotherBox = !id ? h('label', { class: 'checkline inline' }, h('input', { type: 'checkbox', id: 'another' }), 'Danach weiteren Eintrag anlegen') : null;
  form.append(h('div', { class: 'form-actions' },
    anotherBox,
    h('a', { class: 'btn', href: id ? `#/r/${resName}/${id}` : `#/r/${resName}` }, 'Abbrechen'), submit));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    for (const i of inputs) body[i.field.name] = i.getValue();
    submit.disabled = true;
    try {
      const saved = id ? await put(`/api/${resName}/${id}`, body) : await post(`/api/${resName}`, body);
      toast(id ? 'Gespeichert' : `${r.singular} angelegt`);
      if (!id && form.querySelector('#another')?.checked) { navigate(`#/r/${resName}/new?_=${Date.now()}`); return; }
      navigate(`#/r/${resName}/${saved.id}`);
    } catch (err) {
      applyFieldErrors(form, err);
      showError(err);
    } finally { submit.disabled = false; }
  });

  root.append(h('div', { class: 'page-head' },
    h('h1', {}, id ? `${r.singular} bearbeiten` : `${r.singular} anlegen`),
    id ? h('span', { class: 'muted' }, row._label) : null), form);
}

// ======================= DETAIL =======================
export async function renderDetail(root, resName, id) {
  const r = res(resName);
  let row;
  try { row = await get(`/api/${resName}/${id}`); } catch (e) { root.append(h('div', { class: 'empty-state' }, e.message)); return; }
  const reload = () => { clear(root); renderDetail(root, resName, id); };

  const actions = h('div', { class: 'actions' });
  if (can('editor')) actions.append(h('a', { class: 'btn', href: `#/r/${resName}/${id}/edit` }, 'Bearbeiten'));
  const canDelete = can(['assets', 'licenses', 'employees'].includes(resName) ? 'admin' : 'editor');
  if (canDelete) {
    actions.append(h('button', {
      class: 'btn danger ghost', onclick: async () => {
        if (!(await confirmDialog(`${r.singular} „${row._label}“ wirklich löschen? Dies kann nicht rückgängig gemacht werden.${resName === 'assets' ? ' Tipp: Geräte besser auf „Ausgemustert“ setzen, damit die Historie erhalten bleibt.' : ''}`, { okLabel: 'Löschen', danger: true }))) return;
        try { await del(`/api/${resName}/${id}`); toast('Gelöscht'); navigate(`#/r/${resName}`); } catch (e) { showError(e); }
      },
    }, 'Löschen'));
  }

  const head = h('div', { class: 'page-head' },
    h('div', {}, h('div', { class: 'crumb' }, h('a', { href: `#/r/${resName}` }, r.label)), h('h1', {}, row._label || `#${row.id}`)),
    actions);
  root.append(head);

  // Fachliche Aktionen
  const primary = h('div', { class: 'action-row' });
  if (resName === 'assets') assetActions(primary, row, reload);
  if (resName === 'licenses') licenseActions(primary, row, reload);
  if (resName === 'consumables') consumableActions(primary, row, reload);
  if (resName === 'employees') employeeActions(primary, row, reload);
  if (primary.childNodes.length) root.append(primary);

  // Kennzahlen
  const stats = h('div', { class: 'stat-row' });
  if (resName === 'assets') {
    stats.append(stat('Status', h('span', { class: `badge st-${row.status}` }, statusLabel(row.status))));
    if (row.employee_id) stats.append(stat('Ausgegeben an', h('a', { href: `#/r/employees/${row.employee_id}` }, row.employee_id_label), row.checkout_date ? `seit ${fmtDate(row.checkout_date)}` : ''));
    if (row.purchase_cost != null) stats.append(stat('Anschaffung', fmtMoney(row.purchase_cost), fmtDate(row.purchase_date)));
    if (row.book_value != null) stats.append(stat('Restbuchwert', fmtMoney(row.book_value), `lineare AfA über ${row.depreciation_months} Monate`));
    if (row.warranty_until) stats.append(stat('Garantie', renderValue({ name: 'warranty_until', type: 'date' }, row)));
  }
  if (resName === 'licenses') {
    stats.append(stat('Belegung', `${row.seats_used} / ${row.seats}`, `${row.seats_free} frei`));
    if (row.expiration_date) stats.append(stat('Ablauf', renderValue({ name: 'expiration_date', type: 'date' }, row)));
  }
  if (resName === 'consumables') {
    stats.append(stat('Bestand', String(row.quantity), row.min_quantity ? `Mindestbestand ${row.min_quantity}` : ''));
    if (row.stock_value != null) stats.append(stat('Lagerwert', fmtMoney(row.stock_value)));
  }
  if (stats.childNodes.length) root.append(stats);

  // Felder
  const card = h('div', { class: 'card' });
  let dl = h('dl', { class: 'props' });
  card.append(dl);
  for (const f of r.fields) {
    if (f.type === 'section') {
      dl = h('dl', { class: 'props' });
      card.append(h('h3', { class: 'form-section' }, f.label), dl);
      continue;
    }
    const v = renderValue(f, row);
    if (v === '' || v == null) continue;
    dl.append(h('dt', {}, f.label), h('dd', {}, v));
  }
  card.append(h('p', { class: 'muted small' }, `Angelegt ${fmtDateTime(row.created_at)} · Zuletzt geändert ${fmtDateTime(row.updated_at)}`));
  root.append(card);

  // Verknüpfte Daten
  const related = h('div', { class: 'related' });
  root.append(related);
  await relatedSections(related, resName, row, reload);
  related.append(await historySection(resName, id));
}

function stat(label, value, sub) {
  return h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), sub ? h('div', { class: 'stat-sub' }, sub) : null);
}

async function relatedList(title, resName, query, { cols, empty = 'Keine Einträge', action } = {}) {
  const section = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, title), action ?? null));
  try {
    const data = await get(`/api/${resName}${qs({ limit: 100, ...query })}`);
    const fields = stored(res(resName)).filter((f) => (cols ? cols.includes(f.name) : f.list));
    if (!data.rows.length) section.append(h('p', { class: 'muted' }, empty));
    else {
      section.append(h('table', { class: 'data compact' },
        h('thead', {}, h('tr', {}, fields.map((f) => h('th', {}, f.label)))),
        h('tbody', {}, data.rows.map((row) => h('tr', {}, fields.map((f, i) => h('td', {}, i === 0 ? h('a', { href: `#/r/${resName}/${row.id}` }, formatValue(f, row) || `#${row.id}`) : renderValue(f, row))))))));
      if (data.total > data.rows.length) section.append(h('p', { class: 'muted small' }, h('a', { href: `#/r/${resName}${qs(query)}` }, `Alle ${data.total} anzeigen`)));
    }
  } catch (e) { section.append(h('p', { class: 'error' }, e.message)); }
  return section;
}

async function relatedSections(container, resName, row, reload) {
  const id = row.id;
  switch (resName) {
    case 'assets': {
      const licSection = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Installierte Lizenzen')));
      const lic = await get(`/api/assets/${id}/licenses`).catch(() => []);
      licSection.append(lic.length ? h('ul', { class: 'plain' }, lic.map((l) => h('li', {}, h('a', { href: `#/r/licenses/${l.license_id}` }, l.name), h('span', { class: 'muted' }, ` · seit ${fmtDate(l.assigned_at)}`)))) : h('p', { class: 'muted' }, 'Keine Lizenzen zugewiesen'));
      container.append(licSection);
      container.append(await relatedList('Wartung & Reparaturen', 'maintenances', { f_asset_id: id }, {
        cols: ['title', 'type', 'start_date', 'end_date', 'cost'],
        action: can('editor') ? h('a', { class: 'btn small', href: `#/r/maintenances/new?asset_id=${id}` }, '+ Wartung') : null,
      }));
      break;
    }
    case 'employees': {
      container.append(await relatedList('Ausgegebene Geräte', 'assets', { f_employee_id: id }, { cols: ['asset_tag', 'name', 'model_id', 'serial', 'status'] }));
      const lic = await get(`/api/employees/${id}/licenses`).catch(() => []);
      container.append(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Lizenzen')),
        lic.length ? h('ul', { class: 'plain' }, lic.map((l) => h('li', {}, h('a', { href: `#/r/licenses/${l.license_id}` }, l.name)))) : h('p', { class: 'muted' }, 'Keine Lizenzen zugewiesen')));
      const cons = await get(`/api/employees/${id}/consumables`).catch(() => []);
      if (cons.length) {
        container.append(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Erhaltenes Zubehör')),
          h('table', { class: 'data compact' }, h('tbody', {}, cons.map((c) => h('tr', {}, h('td', {}, fmtDate(c.created_at)), h('td', {}, h('a', { href: `#/r/consumables/${c.consumable_id}` }, c.name)), h('td', {}, c.delta < 0 ? `${-c.delta} Stk. erhalten` : `${c.delta} Stk. zurück`), h('td', { class: 'muted' }, c.note || '')))))));
      }
      break;
    }
    case 'licenses': {
      const list = await get(`/api/licenses/${id}/assignments`).catch(() => []);
      container.append(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, `Zuweisungen (${list.length})`)),
        list.length ? h('table', { class: 'data compact' }, h('tbody', {}, list.map((a) => h('tr', {},
          h('td', {}, a.asset_id ? h('a', { href: `#/r/assets/${a.asset_id}` }, '🖥 ', a.asset_label) : h('a', { href: `#/r/employees/${a.employee_id}` }, '👤 ', a.employee_label)),
          h('td', { class: 'muted' }, fmtDate(a.assigned_at)),
          h('td', { class: 'muted' }, a.notes || ''),
          h('td', { class: 'right' }, can('editor') ? h('button', {
            class: 'btn small ghost', onclick: async () => {
              try { await del(`/api/licenses/${id}/assignments/${a.id}`); toast('Zuweisung entfernt'); reload(); } catch (e) { showError(e); }
            },
          }, 'Entfernen') : null))))) : h('p', { class: 'muted' }, 'Noch keine Zuweisungen')));
      break;
    }
    case 'consumables': {
      const moves = await get(`/api/consumables/${id}/movements`).catch(() => []);
      container.append(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Lagerbewegungen')),
        moves.length ? h('table', { class: 'data compact' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Datum'), h('th', {}, 'Menge'), h('th', {}, 'Empfänger / Gerät'), h('th', {}, 'Notiz'), h('th', {}, 'Durch'))),
          h('tbody', {}, moves.map((m) => h('tr', {},
            h('td', {}, fmtDateTime(m.created_at)),
            h('td', { class: m.delta < 0 ? 'neg' : 'pos' }, m.delta > 0 ? `+${m.delta}` : String(m.delta)),
            h('td', {}, m.employee_id ? h('a', { href: `#/r/employees/${m.employee_id}` }, m.employee_label) : m.asset_id ? h('a', { href: `#/r/assets/${m.asset_id}` }, m.asset_label) : ''),
            h('td', { class: 'muted' }, m.note || ''),
            h('td', { class: 'muted' }, m.user_label || ''))))) : h('p', { class: 'muted' }, 'Keine Bewegungen')));
      break;
    }
    case 'locations':
      container.append(await relatedList('Untergeordnete Standorte', 'locations', { f_parent_id: id }, { cols: ['name', 'type'] }));
      container.append(await relatedList('Geräte an diesem Standort', 'assets', { f_location_id: id }, { cols: ['asset_tag', 'name', 'model_id', 'status', 'employee_id'] }));
      container.append(await relatedList('Mitarbeiter an diesem Standort', 'employees', { f_location_id: id, f_active: 1 }, { cols: ['last_name', 'first_name', 'department'] }));
      break;
    case 'models':
      container.append(await relatedList('Geräte dieses Modells', 'assets', { f_model_id: id }, { cols: ['asset_tag', 'name', 'serial', 'status', 'employee_id'],
        action: can('editor') ? h('a', { class: 'btn small', href: `#/r/assets/new?model_id=${id}` }, '+ Gerät') : null }));
      break;
    case 'categories':
      container.append(await relatedList('Modelle', 'models', { f_category_id: id }, { cols: ['name', 'manufacturer_id', 'model_number'] }));
      break;
    case 'manufacturers':
      container.append(await relatedList('Modelle', 'models', { f_manufacturer_id: id }, { cols: ['name', 'category_id', 'model_number'] }));
      container.append(await relatedList('Lizenzen', 'licenses', { f_manufacturer_id: id }, { cols: ['name', 'license_type', 'seats', 'expiration_date'] }));
      break;
    case 'suppliers':
      container.append(await relatedList('Gelieferte Geräte', 'assets', { f_supplier_id: id }, { cols: ['asset_tag', 'name', 'model_id', 'status'] }));
      break;
    default:
  }
}

export function describeActivity(a) {
  const parts = [ACTION_LABELS[a.action] || a.action];
  if (a.target_label) parts.push(a.action === 'checkout' ? `an ${a.target_label}` : a.action === 'checkin' ? `von ${a.target_label}` : `→ ${a.target_label}`);
  const d = a.details;
  if (a.action === 'update' && d && typeof d === 'object') {
    const keys = Object.keys(d).filter((k) => !['updated_at'].includes(k));
    const r = state.meta.resources[a.entity];
    const labels = keys.map((k) => r?.fields.find((f) => f.name === k)?.label || k);
    if (labels.length) parts.push(`(${labels.join(', ')})`);
  }
  if (d?.note) parts.push(`– „${d.note}“`);
  if (d?.delta !== undefined) parts.push(`${d.delta > 0 ? '+' : ''}${d.delta} → Bestand ${d.quantity}`);
  if (d?.source) parts.push(`[${d.source}]`);
  return parts.join(' ');
}

export function activityTable(rows, { showEntity = false } = {}) {
  return h('table', { class: 'data compact' }, h('tbody', {}, rows.map((a) => {
    const changes = a.action === 'update' && a.details && typeof a.details === 'object' ? a.details : null;
    const r = state.meta.resources[a.entity];
    const detailBtn = changes ? h('details', {}, h('summary', {}, 'Änderungen'),
      h('table', { class: 'diff' }, h('tbody', {}, Object.entries(changes).map(([k, [from, to]]) => h('tr', {},
        h('td', {}, r?.fields.find((f) => f.name === k)?.label || k), h('td', { class: 'old' }, from ?? '–'), h('td', {}, '→'), h('td', { class: 'new' }, to ?? '–')))))) : null;
    return h('tr', {},
      h('td', { class: 'nowrap muted' }, fmtDateTime(a.ts)),
      showEntity ? h('td', {}, ENTITY_LABELS[a.entity] || a.entity, ' ', a.entity_id && state.meta.resources[a.entity] && a.action !== 'delete' ? h('a', { href: `#/r/${a.entity}/${a.entity_id}` }, a.entity_label || `#${a.entity_id}`) : (a.entity_label || '')) : null,
      h('td', {}, describeActivity(a), detailBtn),
      h('td', { class: 'muted nowrap' }, a.username || ''));
  })));
}

async function historySection(resName, id) {
  const section = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Verlauf')));
  try {
    const data = await get(`/api/activity${qs({ entity: resName, entity_id: id, limit: 100 })}`);
    section.append(data.rows.length ? activityTable(data.rows, { showEntity: true }) : h('p', { class: 'muted' }, 'Noch keine Einträge'));
  } catch (e) { section.append(h('p', { class: 'error' }, e.message)); }
  return section;
}

// ======================= AKTIONEN =======================
function actionForm(fields, onSubmit, submitLabel) {
  const inputs = fields.map((f) => fieldInput(f, f.value ?? null, f.row || {}));
  const form = h('form', { class: 'form', novalidate: true }, h('div', { class: 'form-grid one' }, inputs.map((i) => i.el)));
  const btn = h('button', { class: 'btn primary', type: 'submit' }, submitLabel);
  form.append(h('div', { class: 'form-actions' }, btn));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    for (const i of inputs) body[i.field.name] = i.getValue();
    btn.disabled = true;
    try { await onSubmit(body); } catch (err) { applyFieldErrors(form, err); showError(err); } finally { btn.disabled = false; }
  });
  return form;
}

function assetActions(bar, row, reload) {
  if (!can('editor')) { bar.append(h('button', { class: 'btn', onclick: () => openLabels([row.id]) }, 'Etikett drucken')); return; }
  if (row.employee_id) {
    bar.append(h('button', {
      class: 'btn primary', onclick: () => {
        const m = modal('Gerät zurücknehmen', actionForm([
          { name: 'status', label: 'Neuer Status', type: 'enum', required: true, value: 'in_stock', options: state.meta.asset_status.filter((s) => !['deployed', 'ordered'].includes(s.value)) },
          { name: 'location_id', label: 'Standort / Lagerort', type: 'ref', ref: 'locations', value: row.location_id, row: { location_id_label: row.location_id_label } },
          { name: 'condition', label: 'Zustand', type: 'text' },
          { name: 'note', label: 'Notiz', type: 'textarea' },
        ], async (body) => { await post(`/api/assets/${row.id}/checkin`, body); m.close(); toast('Zurückgenommen'); reload(); }, 'Zurücknehmen'));
      },
    }, '↩ Zurücknehmen'));
  } else if (['in_stock', 'ordered'].includes(row.status)) {
    bar.append(h('button', {
      class: 'btn primary', onclick: () => {
        const m = modal('Gerät ausgeben', actionForm([
          { name: 'employee_id', label: 'Mitarbeiter', type: 'ref', ref: 'employees', required: true },
          { name: 'checkout_date', label: 'Ausgabedatum', type: 'date', value: todayIso() },
          { name: 'expected_checkin', label: 'Rückgabe erwartet (optional, z. B. Leihgerät)', type: 'date' },
          { name: 'use_employee_location', label: 'Standort des Mitarbeiters übernehmen', type: 'bool', value: 1 },
          { name: 'note', label: 'Notiz (z. B. Übergabeprotokoll)', type: 'textarea' },
        ], async (body) => { await post(`/api/assets/${row.id}/checkout`, body); m.close(); toast('Ausgegeben'); reload(); }, 'Ausgeben'));
      },
    }, '→ Ausgeben'));
  }
  bar.append(h('button', {
    class: 'btn', onclick: () => {
      const m = modal('Inventur bestätigen', h('div', {},
        h('p', { class: 'muted' }, 'Bestätigt, dass das Gerät physisch vorhanden ist. Die nächste Inventur wird aus dem Kategorie-Intervall berechnet.'),
        actionForm([
          { name: 'location_id', label: 'Vorgefunden an Standort', type: 'ref', ref: 'locations', value: row.location_id, row: { location_id_label: row.location_id_label } },
          { name: 'next_audit', label: 'Nächste Inventur (leer = automatisch)', type: 'date' },
          { name: 'note', label: 'Notiz', type: 'textarea' },
        ], async (body) => { await post(`/api/assets/${row.id}/audit`, body); m.close(); toast('Inventur gespeichert'); reload(); }, 'Bestätigen')));
    },
  }, '✓ Inventur'));
  bar.append(h('a', { class: 'btn', href: `#/r/maintenances/new?asset_id=${row.id}` }, '🔧 Wartung erfassen'));
  bar.append(h('button', {
    class: 'btn', onclick: () => {
      const m = modal('Lizenz zuweisen', actionForm([
        { name: 'license_id', label: 'Lizenz', type: 'ref', ref: 'licenses', required: true },
        { name: 'notes', label: 'Notiz', type: 'text' },
      ], async (body) => { await post(`/api/licenses/${body.license_id}/assignments`, { asset_id: row.id, notes: body.notes }); m.close(); toast('Lizenz zugewiesen'); reload(); }, 'Zuweisen'));
    },
  }, 'Lizenz zuweisen'));
  bar.append(h('button', { class: 'btn', onclick: () => openLabels([row.id]) }, 'Etikett drucken'));
  bar.append(h('button', {
    class: 'btn ghost', title: 'Neues Gerät mit gleichen Stammdaten anlegen', onclick: () => {
      const copy = {};
      for (const k of ['model_id', 'location_id', 'supplier_id', 'purchase_date', 'purchase_cost', 'order_number', 'invoice_number', 'warranty_until', 'os', 'cpu', 'ram_gb', 'storage_gb', 'cost_center']) if (row[k] != null) copy[k] = row[k];
      navigate(`#/r/assets/new${qs(copy)}`);
    },
  }, 'Duplizieren'));
}

function licenseActions(bar, row, reload) {
  if (!can('editor')) return;
  bar.append(h('button', {
    class: 'btn primary', disabled: row.seats_free <= 0, title: row.seats_free <= 0 ? 'Alle Plätze belegt' : '', onclick: () => {
      const picker = { name: 'target', label: 'Zuweisen an', type: 'enum', required: true, value: row.license_type === 'Pro Gerät' ? 'asset' : 'employee', options: [{ value: 'employee', label: 'Mitarbeiter' }, { value: 'asset', label: 'Gerät' }] };
      const m = modal('Lizenz zuweisen', actionForm([
        picker,
        { name: 'employee_id', label: 'Mitarbeiter (bei Zuweisung an Mitarbeiter)', type: 'ref', ref: 'employees' },
        { name: 'asset_id', label: 'Gerät (bei Zuweisung an Gerät)', type: 'ref', ref: 'assets' },
        { name: 'notes', label: 'Notiz', type: 'text' },
      ], async (body) => {
        const payload = { notes: body.notes };
        if (body.target === 'asset') payload.asset_id = body.asset_id; else payload.employee_id = body.employee_id;
        await post(`/api/licenses/${row.id}/assignments`, payload); m.close(); toast('Zugewiesen'); reload();
      }, 'Zuweisen'));
    },
  }, '+ Zuweisen'));
}

function consumableActions(bar, row, reload) {
  if (!can('editor')) return;
  const open = (type, title, fields, label) => () => {
    const m = modal(title, actionForm(fields, async (body) => {
      const r = await post(`/api/consumables/${row.id}/movements`, { ...body, type });
      m.close(); toast(`Gebucht – neuer Bestand: ${r.quantity}`); reload();
    }, label));
  };
  bar.append(
    h('button', { class: 'btn primary', disabled: row.quantity === 0, onclick: open('issue', 'Ausgabe', [
      { name: 'quantity', label: `Menge (verfügbar: ${row.quantity})`, type: 'int', required: true, value: 1, min: 1, max: row.quantity },
      { name: 'employee_id', label: 'An Mitarbeiter', type: 'ref', ref: 'employees' },
      { name: 'asset_id', label: 'Für Gerät (z. B. eingebaute Komponente)', type: 'ref', ref: 'assets' },
      { name: 'note', label: 'Notiz', type: 'text' },
    ], 'Ausgeben') }, '− Ausgabe'),
    h('button', { class: 'btn', onclick: open('receive', 'Wareneingang', [
      { name: 'quantity', label: 'Menge', type: 'int', required: true, value: 1, min: 1 },
      { name: 'note', label: 'Notiz (z. B. Lieferschein)', type: 'text' },
    ], 'Buchen') }, '+ Zugang'),
    h('button', { class: 'btn', onclick: open('return', 'Rückgabe', [
      { name: 'quantity', label: 'Menge', type: 'int', required: true, value: 1, min: 1 },
      { name: 'employee_id', label: 'Von Mitarbeiter', type: 'ref', ref: 'employees' },
      { name: 'note', label: 'Notiz', type: 'text' },
    ], 'Buchen') }, '↩ Rückgabe'),
    h('button', { class: 'btn ghost', onclick: open('correction', 'Inventur-Korrektur', [
      { name: 'quantity', label: 'Gezählter Ist-Bestand', type: 'int', required: true, value: row.quantity, min: 0 },
      { name: 'note', label: 'Begründung', type: 'text', required: true },
    ], 'Korrigieren') }, 'Bestand korrigieren'));
}

function employeeActions(bar, row, reload) {
  if (!can('editor')) return;
  if (row.active) {
    bar.append(h('button', {
      class: 'btn danger ghost', onclick: () => {
        const m = modal('Offboarding', h('div', {},
          h('p', {}, `Alle ${row.asset_count} ausgegebenen Geräte werden zurückgenommen, alle Lizenzen freigegeben und der Mitarbeiter wird deaktiviert.`),
          actionForm([
            { name: 'exit_date', label: 'Austrittsdatum', type: 'date', value: row.exit_date || todayIso() },
            { name: 'location_id', label: 'Geräte einlagern in', type: 'ref', ref: 'locations' },
          ], async (body) => {
            const r = await post(`/api/employees/${row.id}/offboard`, body);
            m.close(); toast(`${r.assets_returned} Geräte zurückgenommen, ${r.licenses_released} Lizenzen freigegeben`); reload();
          }, 'Offboarding durchführen')));
      },
    }, 'Offboarding'));
  }
}

export { parseHash };
