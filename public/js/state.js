export const state = {
  user: null,
  meta: null,
  settings: {},
  version: '',
};

const RANK = { viewer: 1, editor: 2, admin: 3 };
export const can = (role) => !!state.user && RANK[state.user.role] >= RANK[role];

export const statusLabel = (v) => state.meta?.asset_status.find((s) => s.value === v)?.label ?? v;

export const ACTION_LABELS = {
  create: 'angelegt', update: 'geändert', delete: 'gelöscht', checkout: 'ausgegeben', checkin: 'zurückgenommen',
  audit: 'inventarisiert', assign: 'zugewiesen', unassign: 'Zuweisung entfernt', stock_issue: 'Ausgabe', stock_receive: 'Zugang',
  stock_return: 'Rückgabe', stock_correction: 'Bestandskorrektur', offboard: 'Offboarding', login: 'Anmeldung',
  login_failed: 'Fehlgeschlagene Anmeldung', password_change: 'Passwort geändert', backup: 'Backup erstellt', agent_report: 'Agent-Meldung',
};

export const ENTITY_LABELS = {
  assets: 'Gerät', licenses: 'Lizenz', employees: 'Mitarbeiter', consumables: 'Artikel', locations: 'Standort', models: 'Modell',
  manufacturers: 'Hersteller', suppliers: 'Lieferant', categories: 'Kategorie', maintenances: 'Wartung', users: 'Benutzer',
  api_tokens: 'API-Token', settings: 'Einstellungen',
};
