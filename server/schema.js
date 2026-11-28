// Zentrale Datenmodell-Definition.
// Aus dieser Beschreibung werden Datenbanktabellen-Validierung, generische
// CRUD-Endpunkte, CSV-Import/-Export und die Formulare im Frontend abgeleitet.

export const ASSET_STATUS = [
  { value: 'ordered', label: 'Bestellt' },
  { value: 'in_stock', label: 'Im Lager' },
  { value: 'deployed', label: 'Im Einsatz' },
  { value: 'maintenance', label: 'In Wartung/Reparatur' },
  { value: 'defective', label: 'Defekt' },
  { value: 'retired', label: 'Ausgemustert' },
  { value: 'lost', label: 'Verloren/Gestohlen' },
];

// Status, aus denen ein Gerät ausgegeben werden darf.
export const DEPLOYABLE_STATUS = ['in_stock', 'ordered'];

export const ROLES = [
  { value: 'admin', label: 'Administrator' },
  { value: 'editor', label: 'Bearbeiter' },
  { value: 'viewer', label: 'Nur Lesen' },
];

const opts = (...labels) => labels.map((l) => ({ value: l, label: l }));

export const RESOURCES = {
  locations: {
    label: 'Standorte',
    singular: 'Standort',
    display: "{t}.name",
    defaultSort: 'name',
    fields: [
      { name: 'name', label: 'Name', type: 'text', required: true, searchable: true, list: true },
      { name: 'type', label: 'Art', type: 'enum', options: opts('Standort', 'Gebäude', 'Etage', 'Raum', 'Serverraum', 'Rack', 'Lager', 'Homeoffice', 'Kunde'), default: 'Standort', list: true, filter: true },
      { name: 'parent_id', label: 'Übergeordnet', type: 'ref', ref: 'locations', list: true, filter: true },
      { name: 'address', label: 'Adresse', type: 'textarea', searchable: true },
      { name: 'notes', label: 'Notizen', type: 'textarea' },
    ],
  },
  manufacturers: {
    label: 'Hersteller',
    singular: 'Hersteller',
    display: "{t}.name",
    defaultSort: 'name',
    fields: [
      { name: 'name', label: 'Name', type: 'text', required: true, unique: true, searchable: true, list: true },
      { name: 'website', label: 'Website', type: 'url', list: true },
      { name: 'support_phone', label: 'Support-Telefon', type: 'text', list: true },
      { name: 'support_email', label: 'Support-E-Mail', type: 'email', list: true },
      { name: 'support_url', label: 'Support-/Garantieportal', type: 'url' },
      { name: 'notes', label: 'Notizen', type: 'textarea' },
    ],
  },
  suppliers: {
    label: 'Lieferanten',
    singular: 'Lieferant',
    display: "{t}.name",
    defaultSort: 'name',
    fields: [
      { name: 'name', label: 'Name', type: 'text', required: true, unique: true, searchable: true, list: true },
      { name: 'contact', label: 'Ansprechpartner', type: 'text', searchable: true, list: true },
      { name: 'email', label: 'E-Mail', type: 'email', list: true },
      { name: 'phone', label: 'Telefon', type: 'text', list: true },
      { name: 'website', label: 'Website', type: 'url' },
      { name: 'customer_number', label: 'Kundennummer', type: 'text', searchable: true },
      { name: 'address', label: 'Adresse', type: 'textarea' },
      { name: 'notes', label: 'Notizen', type: 'textarea' },
    ],
  },
  categories: {
    label: 'Kategorien',
    singular: 'Kategorie',
    display: "{t}.name",
    defaultSort: 'name',
    fields: [
      { name: 'name', label: 'Name', type: 'text', required: true, unique: true, searchable: true, list: true },
      { name: 'requires_audit', label: 'Inventurpflichtig', type: 'bool', default: 1, list: true },
      { name: 'audit_interval_months', label: 'Inventur-Intervall (Monate)', type: 'int', min: 1, max: 120, default: 12, list: true },
      { name: 'notes', label: 'Notizen', type: 'textarea' },
    ],
  },
  models: {
    label: 'Modelle',
    singular: 'Modell',
    display: "{t}.name",
    defaultSort: 'name',
    fields: [
      { name: 'name', label: 'Bezeichnung', type: 'text', required: true, searchable: true, list: true },
      { name: 'manufacturer_id', label: 'Hersteller', type: 'ref', ref: 'manufacturers', list: true, filter: true },
      { name: 'category_id', label: 'Kategorie', type: 'ref', ref: 'categories', required: true, list: true, filter: true },
      { name: 'model_number', label: 'Modellnummer / SKU', type: 'text', searchable: true, list: true },
      { name: 'depreciation_months', label: 'Abschreibung (Monate)', type: 'int', min: 0, max: 600, default: 36, list: true, help: 'Lineare AfA, z. B. 36 Monate für Notebooks (AfA-Tabelle)' },
      { name: 'eol_months', label: 'Lebensdauer / EOL (Monate)', type: 'int', min: 0, max: 600, default: 60 },
      { name: 'notes', label: 'Notizen', type: 'textarea' },
    ],
    uniqueTogether: [['name', 'manufacturer_id']],
  },
  employees: {
    label: 'Mitarbeiter',
    singular: 'Mitarbeiter',
    display: "({t}.last_name || ', ' || {t}.first_name)",
    defaultSort: 'last_name',
    fields: [
      { name: 'last_name', label: 'Nachname', type: 'text', required: true, searchable: true, list: true },
      { name: 'first_name', label: 'Vorname', type: 'text', required: true, searchable: true, list: true },
      { name: 'email', label: 'E-Mail', type: 'email', unique: true, searchable: true, list: true },
      { name: 'personnel_number', label: 'Personalnummer', type: 'text', unique: true, searchable: true, list: true },
      { name: 'department', label: 'Abteilung', type: 'text', searchable: true, list: true, filter: true },
      { name: 'cost_center', label: 'Kostenstelle', type: 'text', searchable: true },
      { name: 'job_title', label: 'Position', type: 'text' },
      { name: 'phone', label: 'Telefon', type: 'text' },
      { name: 'location_id', label: 'Standort', type: 'ref', ref: 'locations', list: true, filter: true },
      { name: 'manager_id', label: 'Vorgesetzte/r', type: 'ref', ref: 'employees' },
      { name: 'entry_date', label: 'Eintritt', type: 'date' },
      { name: 'exit_date', label: 'Austritt', type: 'date', help: 'Bei Austritt erscheinen noch ausgegebene Geräte auf dem Dashboard.' },
      { name: 'active', label: 'Aktiv', type: 'bool', default: 1, list: true, filter: true },
      { name: 'notes', label: 'Notizen', type: 'textarea' },
    ],
  },
  assets: {
    label: 'Hardware',
    singular: 'Gerät',
    display: "({t}.asset_tag || coalesce(' · ' || {t}.name, ''))",
    defaultSort: 'asset_tag',
    fields: [
      { name: 'asset_tag', label: 'Inventarnummer', type: 'text', unique: true, searchable: true, list: true, help: 'Leer lassen für automatische Vergabe' },
      { name: 'name', label: 'Bezeichnung', type: 'text', searchable: true, list: true },
      { name: 'model_id', label: 'Modell', type: 'ref', ref: 'models', required: true, list: true, filter: true },
      { name: 'serial', label: 'Seriennummer', type: 'text', unique: true, searchable: true, list: true },
      { name: 'status', label: 'Status', type: 'enum', options: ASSET_STATUS, default: 'in_stock', required: true, list: true, filter: true },
      { name: 'employee_id', label: 'Ausgegeben an', type: 'ref', ref: 'employees', readonly: true, list: true, filter: true, help: 'Wird über „Ausgeben“/„Zurücknehmen“ gesetzt' },
      { name: 'checkout_date', label: 'Ausgegeben am', type: 'date', readonly: true },
      { name: 'expected_checkin', label: 'Rückgabe erwartet', type: 'date', readonly: true },
      { name: 'location_id', label: 'Standort', type: 'ref', ref: 'locations', list: true, filter: true },
      { name: 'group_network', label: 'Netzwerk', type: 'section' },
      { name: 'hostname', label: 'Hostname', type: 'hostname', searchable: true, list: true },
      { name: 'ip_address', label: 'IP-Adresse', type: 'ip', searchable: true },
      { name: 'mac_address', label: 'MAC-Adresse', type: 'mac', searchable: true },
      { name: 'group_tech', label: 'Technische Daten', type: 'section' },
      { name: 'os', label: 'Betriebssystem', type: 'text', searchable: true },
      { name: 'cpu', label: 'Prozessor', type: 'text' },
      { name: 'ram_gb', label: 'RAM (GB)', type: 'number', min: 0, max: 100000 },
      { name: 'storage_gb', label: 'Speicher (GB)', type: 'number', min: 0, max: 10000000 },
      { name: 'firmware', label: 'BIOS/Firmware', type: 'text' },
      { name: 'encrypted', label: 'Festplatte verschlüsselt', type: 'bool', default: 0, filter: true },
      { name: 'group_purchase', label: 'Einkauf & Garantie', type: 'section' },
      { name: 'purchase_date', label: 'Kaufdatum', type: 'date' },
      { name: 'purchase_cost', label: 'Anschaffungskosten (€)', type: 'money', min: 0 },
      { name: 'supplier_id', label: 'Lieferant', type: 'ref', ref: 'suppliers', filter: true },
      { name: 'order_number', label: 'Bestellnummer', type: 'text', searchable: true },
      { name: 'invoice_number', label: 'Rechnungsnummer', type: 'text', searchable: true },
      { name: 'warranty_until', label: 'Garantie bis', type: 'date', list: true },
      { name: 'cost_center', label: 'Kostenstelle', type: 'text', searchable: true },
      { name: 'group_audit', label: 'Inventur', type: 'section' },
      { name: 'last_audit', label: 'Letzte Inventur', type: 'date', readonly: true },
      { name: 'next_audit', label: 'Nächste Inventur', type: 'date' },
      { name: 'notes', label: 'Notizen', type: 'textarea', searchable: true },
    ],
  },
  licenses: {
    label: 'Lizenzen',
    singular: 'Lizenz',
    display: "{t}.name",
    defaultSort: 'name',
    fields: [
      { name: 'name', label: 'Software / Produkt', type: 'text', required: true, searchable: true, list: true },
      { name: 'manufacturer_id', label: 'Hersteller', type: 'ref', ref: 'manufacturers', list: true, filter: true },
      { name: 'license_type', label: 'Lizenzart', type: 'enum', options: opts('Pro Gerät', 'Pro Benutzer', 'Concurrent', 'Abonnement', 'Volumenlizenz', 'OEM', 'Open Source'), default: 'Pro Benutzer', list: true, filter: true },
      { name: 'seats', label: 'Anzahl Plätze', type: 'int', min: 1, max: 1000000, default: 1, required: true, list: true },
      { name: 'product_key', label: 'Lizenzschlüssel', type: 'secret', help: 'Nur für Bearbeiter und Admins sichtbar' },
      { name: 'licensed_to', label: 'Lizenziert auf', type: 'text', searchable: true },
      { name: 'purchase_date', label: 'Kaufdatum', type: 'date' },
      { name: 'purchase_cost', label: 'Kosten (€)', type: 'money', min: 0 },
      { name: 'billing_cycle', label: 'Abrechnung', type: 'enum', options: opts('Einmalig', 'Monatlich', 'Jährlich'), default: 'Einmalig' },
      { name: 'supplier_id', label: 'Lieferant', type: 'ref', ref: 'suppliers' },
      { name: 'order_number', label: 'Bestellnummer', type: 'text', searchable: true },
      { name: 'expiration_date', label: 'Ablaufdatum', type: 'date', list: true },
      { name: 'termination_date', label: 'Kündigungsfrist bis', type: 'date', help: 'Letzter Tag, um ein Abo zu kündigen' },
      { name: 'notes', label: 'Notizen', type: 'textarea' },
    ],
  },
  consumables: {
    label: 'Zubehör & Material',
    singular: 'Artikel',
    display: "{t}.name",
    defaultSort: 'name',
    fields: [
      { name: 'name', label: 'Bezeichnung', type: 'text', required: true, searchable: true, list: true },
      { name: 'kind', label: 'Art', type: 'enum', options: opts('Zubehör', 'Verbrauchsmaterial', 'Komponente', 'Kabel', 'Ersatzteil'), default: 'Zubehör', list: true, filter: true },
      { name: 'manufacturer_id', label: 'Hersteller', type: 'ref', ref: 'manufacturers', filter: true },
      { name: 'model_number', label: 'Artikelnummer', type: 'text', searchable: true, list: true },
      { name: 'location_id', label: 'Lagerort', type: 'ref', ref: 'locations', list: true, filter: true },
      { name: 'quantity', label: 'Bestand', type: 'int', min: 0, max: 10000000, default: 0, required: true, list: true, readonlyAfterCreate: true, help: 'Nach dem Anlegen nur über Zugang/Ausgabe änderbar' },
      { name: 'min_quantity', label: 'Mindestbestand', type: 'int', min: 0, max: 10000000, default: 0, list: true },
      { name: 'unit_cost', label: 'Stückpreis (€)', type: 'money', min: 0 },
      { name: 'supplier_id', label: 'Lieferant', type: 'ref', ref: 'suppliers' },
      { name: 'notes', label: 'Notizen', type: 'textarea' },
    ],
  },
  maintenances: {
    label: 'Wartungen',
    singular: 'Wartung',
    display: "{t}.title",
    defaultSort: '-start_date',
    fields: [
      { name: 'asset_id', label: 'Gerät', type: 'ref', ref: 'assets', required: true, onDelete: 'CASCADE', list: true, filter: true },
      { name: 'title', label: 'Titel', type: 'text', required: true, searchable: true, list: true },
      { name: 'type', label: 'Art', type: 'enum', options: opts('Reparatur', 'Wartung', 'Upgrade', 'Software-Update', 'Reinigung', 'Prüfung (DGUV V3)', 'Garantiefall'), default: 'Reparatur', list: true, filter: true },
      { name: 'start_date', label: 'Beginn', type: 'date', required: true, list: true },
      { name: 'end_date', label: 'Ende', type: 'date', list: true },
      { name: 'cost', label: 'Kosten (€)', type: 'money', min: 0, list: true },
      { name: 'supplier_id', label: 'Dienstleister', type: 'ref', ref: 'suppliers' },
      { name: 'ticket', label: 'Ticket-/Vorgangsnummer', type: 'text', searchable: true },
      { name: 'notes', label: 'Notizen', type: 'textarea' },
    ],
  },
};

// SQL-Spaltentyp je Feldtyp
export function sqlType(field) {
  switch (field.type) {
    case 'int': case 'bool': case 'ref': return 'INTEGER';
    case 'number': case 'money': return 'REAL';
    default: return 'TEXT';
  }
}

export function storedFields(res) {
  return res.fields.filter((f) => f.type !== 'section');
}

export function getResource(name) {
  if (!Object.prototype.hasOwnProperty.call(RESOURCES, name)) return null;
  return RESOURCES[name];
}
