import { h, clear, toast, showError, fmtDate } from '../ui.js';
import { get, post, api, qs, download } from '../api.js';
import { state, can, ACTION_LABELS, ENTITY_LABELS } from '../state.js';
import { refPicker } from '../fields.js';
import { navigate } from '../router.js';
import { code128Svg } from '../barcode.js';
import { activityTable } from './resource.js';

// ======================= ETIKETTEN =======================
export function openLabels(ids) {
  navigate(`#/labels?ids=${ids.join(',')}`);
}

export async function renderLabels(root, query) {
  const ids = String(query.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
  root.append(h('div', { class: 'page-head no-print' }, h('h1', {}, 'Etiketten drucken'),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => window.print() }, 'Drucken'))));
  root.append(h('p', { class: 'muted no-print' }, 'Code-128-Barcode der Inventarnummer – lesbar mit jedem USB-/Bluetooth-Handscanner und in der Inventur-Ansicht. Tipp: Im Druckdialog Ränder auf „Keine“ stellen; das Raster ist für Etikettenbögen 70 × 37 mm (3 × 8) ausgelegt.'));
  if (!ids.length) { root.append(h('div', { class: 'empty-state' }, 'Keine Geräte ausgewählt. Wählen Sie in der Hardware-Liste Geräte per Checkbox aus.')); return; }
  const sheet = h('div', { class: 'label-sheet' });
  root.append(sheet);
  const rows = await Promise.all(ids.map((id) => get(`/api/assets/${id}`).catch(() => null)));
  for (const a of rows.filter(Boolean)) {
    let code;
    try { code = code128Svg(a.asset_tag, { height: 40, module: 1.4 }); } catch (e) { code = h('div', { class: 'error' }, e.message); }
    sheet.append(h('div', { class: 'label' },
      h('div', { class: 'label-company' }, state.settings.company_name || ''),
      code,
      h('div', { class: 'label-tag' }, a.asset_tag),
      h('div', { class: 'label-meta' }, [a.manufacturer_label, a.model_id_label].filter(Boolean).join(' '), a.serial ? ` · S/N ${a.serial}` : '')));
  }
}

// ======================= INVENTUR (Scanner) =======================
export function renderAudit(root) {
  root.append(h('div', { class: 'page-head' }, h('h1', {}, 'Inventur')));
  if (!can('editor')) { root.append(h('p', {}, 'Für die Inventur sind Bearbeiter-Rechte erforderlich.')); return; }
  const scanned = [];
  const list = h('ul', { class: 'scan-list' });
  const counter = h('span', { class: 'badge' }, '0');
  const input = h('input', { type: 'text', class: 'scan-input mono', placeholder: 'Inventar- oder Seriennummer scannen / eingeben und Enter', autocomplete: 'off', 'aria-label': 'Scan' });
  const locField = { name: 'location_id', label: 'Standort', type: 'ref', ref: 'locations' };
  const loc = refPicker(locField, null, '', 'audit-loc');
  const resultBox = h('div');

  const renderList = () => {
    clear(list);
    for (const s of [...scanned].reverse()) {
      list.append(h('li', { class: s.status }, h('span', { class: 'mono' }, s.tag), ' ', s.label ? h('span', { class: 'muted' }, s.label) : null,
        s.status === 'missing' ? h('span', { class: 'badge st-defective' }, 'unbekannt') : h('span', { class: 'badge st-in_stock' }, 'gefunden'),
        h('button', { class: 'icon-btn', 'aria-label': 'Entfernen', onclick: () => { scanned.splice(scanned.indexOf(s), 1); renderList(); } }, '×')));
    }
    counter.textContent = String(scanned.length);
  };

  input.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const tag = input.value.trim();
    input.value = '';
    if (!tag) return;
    if (scanned.some((s) => s.tag.toLowerCase() === tag.toLowerCase())) { toast(`${tag} wurde bereits erfasst`, 'warn'); return; }
    const entry = { tag, status: 'pending' };
    scanned.push(entry);
    renderList();
    try {
      const res = await get(`/api/search${qs({ q: tag })}`);
      const hit = res.results.find((r) => r.resource === 'assets' && r.exact);
      if (hit) { entry.status = 'found'; entry.label = `${hit.model_id_label ?? ''} ${hit.employee_id_label ? '· ' + hit.employee_id_label : ''}`; }
      else entry.status = 'missing';
    } catch { entry.status = 'missing'; }
    renderList();
  });

  const submit = h('button', {
    class: 'btn primary', onclick: async () => {
      if (!scanned.length) { toast('Noch nichts gescannt', 'warn'); return; }
      submit.disabled = true;
      try {
        const r = await post('/api/audit/bulk', { asset_tags: scanned.map((s) => s.tag), location_id: loc.getValue() || undefined });
        clear(resultBox).append(h('div', { class: 'card' },
          h('h2', {}, `${r.audited} Geräte inventarisiert`),
          r.missing.length ? h('div', {}, h('p', { class: 'error' }, `${r.missing.length} Nummern nicht im Bestand gefunden:`), h('p', { class: 'mono' }, r.missing.join(', '))) : null,
          loc.getValue() ? h('p', { class: 'muted' }, 'Der Standort der gefundenen Geräte wurde aktualisiert.') : null));
        scanned.length = 0; renderList();
        toast('Inventur gespeichert');
      } catch (e) { showError(e); } finally { submit.disabled = false; }
    },
  }, 'Inventur abschließen');

  root.append(h('div', { class: 'card' },
    h('p', { class: 'muted' }, 'Scannen Sie die Etiketten der Geräte in einem Raum nacheinander. Optional wird der Standort aller gefundenen Geräte auf den gewählten Raum gesetzt. Nicht gescannte Geräte mit fälliger Inventur finden Sie danach über den Filter „Inventur fällig“.'),
    h('div', { class: 'form-grid' }, h('div', { class: 'field' }, h('label', { for: 'audit-loc' }, 'Raum / Standort (optional)'), loc.el)),
    h('div', { class: 'scan-row' }, input, counter), list,
    h('div', { class: 'form-actions' }, h('a', { class: 'btn', href: '#/r/assets?audit_due=1' }, 'Fällige Inventuren anzeigen'), submit)), resultBox);
  setTimeout(() => input.focus(), 0);
}

// ======================= IMPORT =======================
export function renderImport(root, resName) {
  const r = state.meta.resources[resName];
  if (!r) { root.append(h('div', { class: 'empty-state' }, 'Unbekannter Bereich')); return; }
  root.append(h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'crumb' }, h('a', { href: `#/r/${resName}` }, r.label)), h('h1', {}, `${r.label} importieren`))));
  const file = h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'CSV-Datei' });
  const mode = h('select', {}, h('option', { value: 'create' }, 'Nur neue Einträge anlegen'), h('option', { value: 'upsert' }, 'Vorhandene aktualisieren, neue anlegen'));
  const out = h('div');
  const run = async (dry) => {
    if (!file.files[0]) { toast('Bitte eine CSV-Datei wählen', 'warn'); return; }
    if (file.files[0].size > 10 * 1024 * 1024) { toast('Datei ist größer als 10 MB', 'error'); return; }
    const text = await file.files[0].text();
    try {
      const res = await api('POST', `/api/${resName}/import${qs({ mode: mode.value, dry_run: dry ? '1' : '' })}`, text, { contentType: 'text/csv' });
      clear(out).append(h('div', { class: 'card' },
        h('h2', {}, res.ok ? (res.committed ? '✓ Import abgeschlossen' : '✓ Prüfung erfolgreich – keine Fehler') : `✗ ${res.error_count} fehlerhafte Zeile(n) – es wurde nichts gespeichert`),
        h('p', {}, `${res.rows} Zeilen · ${res.created} neu · ${res.updated} aktualisiert${res.dry_run ? ' (Testlauf)' : ''}`),
        res.unknown_columns.length ? h('p', { class: 'muted' }, `Ignorierte Spalten: ${res.unknown_columns.join(', ')}`) : null,
        res.errors.length ? h('table', { class: 'data compact' }, h('thead', {}, h('tr', {}, h('th', {}, 'Zeile'), h('th', {}, 'Fehler'))),
          h('tbody', {}, res.errors.map((e) => h('tr', {}, h('td', {}, String(e.row)), h('td', {}, e.errors.join('; ')))))) : null,
        res.committed ? h('a', { class: 'btn', href: `#/r/${resName}` }, `Zu den ${r.label}`) : null));
    } catch (e) { showError(e); }
  };
  root.append(h('div', { class: 'card' },
    h('ol', { class: 'steps' },
      h('li', {}, 'Vorlage herunterladen ', h('button', { class: 'btn small', onclick: () => download(`/api/${resName}/template.csv`, 'vorlage.csv').catch(showError) }, 'Vorlage (CSV)'), ' oder einen Export als Ausgangsbasis verwenden.'),
      h('li', {}, 'Spaltenüberschriften dürfen die Feldbezeichnung (z. B. „Seriennummer“) oder den technischen Namen (z. B. „serial“) enthalten. Trennzeichen ; , oder Tab werden erkannt.'),
      h('li', {}, 'Verknüpfungen (Modell, Standort, Mitarbeiter …) werden über ihren Namen gefunden – Mitarbeiter auch über E-Mail oder Personalnummer. Datumsangaben als TT.MM.JJJJ oder JJJJ-MM-TT.'),
      h('li', {}, 'Erst „Prüfen“, dann „Importieren“. Enthält eine Zeile einen Fehler, wird nichts gespeichert.')),
    h('div', { class: 'form-grid' }, h('div', { class: 'field' }, h('label', {}, 'CSV-Datei'), file), h('div', { class: 'field' }, h('label', {}, 'Modus'), mode)),
    h('div', { class: 'form-actions' }, h('button', { class: 'btn', onclick: () => run(true) }, 'Prüfen (Testlauf)'), h('button', { class: 'btn primary', onclick: () => run(false) }, 'Importieren'))), out);
}

// ======================= AKTIVITÄTSPROTOKOLL =======================
export async function renderActivity(root, query) {
  root.append(h('div', { class: 'page-head' }, h('h1', {}, 'Änderungsprotokoll')));
  const params = { limit: 100, offset: 0, ...query };
  const entity = h('select', { 'aria-label': 'Bereich' }, h('option', { value: '' }, 'Alle Bereiche'),
    Object.entries(ENTITY_LABELS).map(([k, v]) => h('option', { value: k, selected: params.entity === k }, v)));
  const action = h('select', { 'aria-label': 'Aktion' }, h('option', { value: '' }, 'Alle Aktionen'),
    Object.entries(ACTION_LABELS).map(([k, v]) => h('option', { value: k, selected: params.action === k }, v)));
  const from = h('input', { type: 'date', value: params.from || '', 'aria-label': 'Von' });
  const to = h('input', { type: 'date', value: params.to || '', 'aria-label': 'Bis' });
  const out = h('div', { class: 'card' });
  const pager = h('div', { class: 'pager' });
  const load = async () => {
    const p = { ...params, entity: entity.value, action: action.value, from: from.value, to: to.value };
    history.replaceState(null, '', `#/activity${qs({ entity: p.entity, action: p.action, from: p.from, to: p.to, offset: p.offset || '' })}`);
    try {
      const data = await get(`/api/activity${qs(p)}`);
      clear(out).append(data.rows.length ? activityTable(data.rows, { showEntity: true }) : h('p', { class: 'muted' }, 'Keine Einträge'));
      clear(pager);
      const off = Number(p.offset) || 0;
      pager.append(h('span', {}, `${data.total ? off + 1 : 0}–${Math.min(off + 100, data.total)} von ${data.total}`),
        h('button', { class: 'btn small', disabled: off === 0, onclick: () => { params.offset = Math.max(0, off - 100); load(); } }, '‹ Zurück'),
        h('button', { class: 'btn small', disabled: off + 100 >= data.total, onclick: () => { params.offset = off + 100; load(); } }, 'Weiter ›'));
    } catch (e) { showError(e); }
  };
  for (const el of [entity, action, from, to]) el.addEventListener('change', () => { params.offset = 0; load(); });
  root.append(h('div', { class: 'filters' }, entity, action, h('label', { class: 'inline' }, 'von ', from), h('label', { class: 'inline' }, 'bis ', to)), out, pager);
  load();
}

// ======================= SUCHE =======================
export async function renderSearch(root, query) {
  const term = String(query.q || '').trim();
  root.append(h('div', { class: 'page-head' }, h('h1', {}, `Suche: „${term}“`)));
  if (!term) return;
  const data = await get(`/api/search${qs({ q: term })}`);
  // Exakter Scan-Treffer → direkt öffnen
  const exact = data.results.filter((r) => r.exact);
  if (exact.length === 1 && query.auto === '1') { navigate(`#/r/assets/${exact[0].id}`); return; }
  if (!data.results.length) { root.append(h('div', { class: 'empty-state' }, 'Keine Treffer.')); return; }
  const groups = {};
  for (const r of data.results) (groups[r.resource] ||= []).push(r);
  for (const [resName, rows] of Object.entries(groups)) {
    root.append(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, state.meta.resources[resName].label),
      h('a', { href: `#/r/${resName}${qs({ q: term })}` }, 'Alle Treffer')),
    h('ul', { class: 'plain' }, rows.map((r) => h('li', {}, h('a', { href: `#/r/${resName}/${r.id}` }, r._label),
      r.model_id_label ? h('span', { class: 'muted' }, ` · ${r.model_id_label}`) : null,
      r.serial ? h('span', { class: 'muted' }, ` · S/N ${r.serial}`) : null,
      r.email ? h('span', { class: 'muted' }, ` · ${r.email}`) : null,
      r.employee_id_label ? h('span', { class: 'muted' }, ` · ${r.employee_id_label}`) : null,
      r.exact ? h('span', { class: 'badge st-in_stock' }, 'exakt') : null)))));
  }
}

export { fmtDate };
