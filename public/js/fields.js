// Eingabe-Elemente je Feldtyp und Anzeige-Formatierung.
import { h, debounce, fmtDate, fmtMoney, fmtNumber, clear } from './ui.js';
import { get, qs } from './api.js';
import { state, statusLabel } from './state.js';

export function formatValue(field, row) {
  const v = row[field.name];
  if (field.type === 'ref') return row[`${field.name}_label`] ?? '';
  if (v === null || v === undefined || v === '') return '';
  switch (field.type) {
    case 'enum': return field.name === 'status' ? statusLabel(v) : (field.options.find((o) => o.value === v)?.label ?? v);
    case 'bool': return v ? 'Ja' : 'Nein';
    case 'date': return fmtDate(v);
    case 'money': return fmtMoney(v);
    case 'number': case 'int': return fmtNumber(v);
    default: return String(v);
  }
}

/** Darstellung als DOM-Knoten (Links für Referenzen, Status-Badges …). */
export function renderValue(field, row) {
  const text = formatValue(field, row);
  if (field.type === 'ref' && row[field.name]) return h('a', { href: `#/r/${field.ref}/${row[field.name]}` }, text);
  if (field.name === 'status' && row.status) return h('span', { class: `badge st-${row.status}` }, text);
  if (field.type === 'url' && text) return h('a', { href: text, target: '_blank', rel: 'noopener noreferrer' }, text);
  if (field.type === 'email' && text) return h('a', { href: `mailto:${text}` }, text);
  if (field.type === 'secret' && text) return h('code', { class: 'secret' }, text);
  if (field.type === 'textarea' && text) return h('div', { class: 'pre' }, text);
  if (field.type === 'date' && row[field.name] && ['warranty_until', 'expiration_date', 'next_audit', 'expected_checkin', 'termination_date'].includes(field.name)) {
    const days = Math.round((new Date(row[field.name] + 'T00:00:00') - new Date(new Date().toDateString())) / 86400000);
    const cls = days < 0 ? 'date-bad' : days <= 60 ? 'date-warn' : '';
    return h('span', { class: cls, title: days < 0 ? `seit ${-days} Tagen abgelaufen` : `in ${days} Tagen` }, text);
  }
  return text;
}

/** Erstellt ein Eingabeelement. Rückgabe: { el, getValue() } */
export function fieldInput(field, value, row = {}) {
  const id = `f_${field.name}_${Math.random().toString(36).slice(2, 7)}`;
  let control;
  let getValue;
  const common = { id, name: field.name, required: field.required && field.type !== 'bool' };
  switch (field.type) {
    case 'textarea':
      control = h('textarea', { ...common, rows: 3, maxlength: 10000 }, value ?? '');
      getValue = () => control.value;
      break;
    case 'enum':
      control = h('select', common,
        field.required ? null : h('option', { value: '' }, '–'),
        field.options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
      getValue = () => control.value;
      break;
    case 'bool':
      control = h('input', { ...common, type: 'checkbox', checked: !!value });
      getValue = () => control.checked;
      break;
    case 'ref': {
      const picker = refPicker(field, value, row[`${field.name}_label`], id);
      control = picker.el;
      getValue = picker.getValue;
      break;
    }
    case 'date':
      control = h('input', { ...common, type: 'date', value: value ?? '' });
      getValue = () => control.value;
      break;
    case 'int': case 'number': case 'money':
      control = h('input', {
        ...common, type: 'number', value: value ?? '', inputmode: field.type === 'int' ? 'numeric' : 'decimal',
        step: field.type === 'int' ? '1' : field.type === 'money' ? '0.01' : 'any', min: field.min, max: field.max,
      });
      getValue = () => control.value;
      break;
    case 'email':
      control = h('input', { ...common, type: 'email', value: value ?? '', maxlength: 254, autocomplete: 'off' });
      getValue = () => control.value;
      break;
    case 'url':
      control = h('input', { ...common, type: 'url', value: value ?? '', placeholder: 'https://', maxlength: 500 });
      getValue = () => control.value;
      break;
    case 'secret':
      control = h('input', { ...common, type: 'text', value: value ?? '', autocomplete: 'off', spellcheck: 'false', class: 'mono', maxlength: 500 });
      getValue = () => control.value;
      break;
    case 'ip': case 'mac': case 'hostname':
      control = h('input', { ...common, type: 'text', value: value ?? '', class: 'mono', spellcheck: 'false', autocomplete: 'off', maxlength: 253,
        placeholder: field.type === 'ip' ? '192.168.1.10' : field.type === 'mac' ? 'AA:BB:CC:DD:EE:FF' : 'pc-0815' });
      getValue = () => control.value;
      break;
    default:
      control = h('input', { ...common, type: 'text', value: value ?? '', maxlength: 500 });
      getValue = () => control.value;
  }
  const label = h('label', { for: id }, field.label, field.required ? h('span', { class: 'req', title: 'Pflichtfeld' }, ' *') : null);
  const wrap = h('div', { class: `field type-${field.type}`, dataset: { field: field.name } },
    field.type === 'bool' ? h('div', { class: 'checkline' }, control, label) : [label, control],
    field.help ? h('div', { class: 'help' }, field.help) : null);
  return { el: wrap, getValue, field };
}

/** Suchfeld mit Vorschlagsliste für Verknüpfungen (skaliert auch bei tausenden Einträgen). */
export function refPicker(field, value, label, id) {
  let selectedId = value ?? null;
  const input = h('input', { type: 'text', id, value: label ?? '', autocomplete: 'off', placeholder: `${state.meta.resources[field.ref].singular} suchen …`, role: 'combobox', 'aria-expanded': 'false' });
  const list = h('ul', { class: 'combo-list', role: 'listbox', hidden: true });
  const clearBtn = h('button', { type: 'button', class: 'icon-btn combo-clear', title: 'Auswahl entfernen', 'aria-label': 'Auswahl entfernen' }, '×');
  const wrap = h('div', { class: 'combo' }, input, clearBtn, list);
  let items = [];
  let active = -1;
  let lastLabel = label ?? '';
  let reqNo = 0;

  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; };
  const choose = (item) => {
    selectedId = item.id; lastLabel = item._label; input.value = item._label; close();
    wrap.dispatchEvent(new CustomEvent('change', { detail: item, bubbles: true }));
  };
  const render = () => {
    clear(list);
    if (!items.length) list.append(h('li', { class: 'empty' }, 'Keine Treffer'));
    items.forEach((it, i) => {
      list.append(h('li', {
        role: 'option', class: i === active ? 'active' : '', 'aria-selected': String(it.id === selectedId),
        onmousedown: (e) => { e.preventDefault(); choose(it); },
      }, it._label, it.model_id_label ? h('small', {}, ` – ${it.model_id_label}`) : null, it.active === 0 ? h('small', {}, ' (inaktiv)') : null));
    });
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const search = debounce(async () => {
    const my = ++reqNo;
    try {
      const params = { q: input.value.trim(), limit: 15 };
      if (field.ref === 'employees') params.sort = 'last_name';
      const res = await get(`/api/${field.ref}${qs(params)}`);
      if (my !== reqNo) return;
      items = res.rows; active = items.length ? 0 : -1; render();
    } catch { /* Netzwerkfehler ignorieren */ }
  }, 200);

  input.addEventListener('input', () => { selectedId = null; search(); });
  input.addEventListener('focus', () => search());
  input.addEventListener('blur', () => {
    setTimeout(close, 100);
    // Freitext ohne Auswahl → letzte gültige Auswahl wiederherstellen bzw. leeren
    if (selectedId == null && input.value.trim() !== '') { input.value = ''; lastLabel = ''; }
    if (input.value.trim() === '') { selectedId = null; lastLabel = ''; }
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); render(); }
    else if (e.key === 'Enter' && active >= 0 && items[active]) { e.preventDefault(); choose(items[active]); }
    else if (e.key === 'Escape') { e.stopPropagation(); close(); input.value = lastLabel; }
  });
  clearBtn.addEventListener('click', () => { selectedId = null; lastLabel = ''; input.value = ''; input.focus(); });
  return { el: wrap, getValue: () => selectedId ?? '', setValue: (id, lbl) => { selectedId = id; lastLabel = lbl; input.value = lbl; } };
}
