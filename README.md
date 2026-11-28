# IT-Inventar

Inventarisierungssoftware für IT-Unternehmen und IT-Abteilungen: Hardware,
Softwarelizenzen, Zubehör/Verbrauchsmaterial, Mitarbeiter, Standorte,
Wartungen, Inventur mit Barcode-Scanner und automatische Erfassung per Agent.

* **Keine externen Abhängigkeiten.** Nur Node.js ≥ 22.13 (mit eingebautem SQLite). Kein `npm install`, kein Build-Schritt.
* **Eine Datei als Datenbank** (`data/inventar.sqlite`), dadurch einfach zu sichern.
* **Weboberfläche auf Deutsch**, für Handy, Tablet und Desktop, mit hellem und dunklem Design.
* **REST-API** mit API-Tokens für eigene Skripte und Integrationen.

---

## Schnellstart

```bash
git clone https://github.com/Ayranius/Claudeweb.git it-inventar && cd it-inventar
npm start                 # startet auf http://localhost:3000
```

Beim ersten Start wird ein Administrator angelegt. Benutzername und zufälliges
Passwort stehen in der Konsole. Das Passwort muss bei der ersten Anmeldung
geändert werden. Alternativ geben Sie die Zugangsdaten vor:

```bash
INVENTAR_ADMIN_USER=admin INVENTAR_ADMIN_PASSWORD='mind-10-zeichen' npm start
```

Beispieldaten zum Ausprobieren (nur in eine leere Datenbank):

```bash
npm run seed && npm start
```

Tests:

```bash
npm test                  # 48 Unit- und API-Tests (node:test)
```

### Docker

```bash
docker compose up -d      # Daten liegen im Volume "inventar-data"
docker compose logs inventar | grep Passwort
```

### Konfiguration (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Adresse, auf der der Server lauscht |
| `INVENTAR_DB` | `./data/inventar.sqlite` | Pfad zur Datenbank |
| `INVENTAR_ADMIN_USER` / `INVENTAR_ADMIN_PASSWORD` | `admin` / zufällig | Erster Administrator (nur beim ersten Start) |
| `INVENTAR_SECURE_COOKIES` | aus | `1` = Cookie nur über HTTPS (hinter Reverse-Proxy **empfohlen**) |
| `INVENTAR_TRUST_PROXY` | aus | `1` = Client-IP aus `X-Forwarded-For` (für die Login-Sperre) |

Für den produktiven Einsatz gehört ein Reverse-Proxy mit TLS davor, etwa nginx,
Caddy oder Traefik. Den Server selbst sollten Sie nicht direkt ins Internet stellen.

---

## Funktionsumfang

### Hardware (Assets)
* Fortlaufende **Inventarnummer** (Präfix und Stellenzahl einstellbar), Seriennummer eindeutig
* Lebenszyklus-Status: Bestellt → Im Lager → Im Einsatz → Wartung/Defekt → Ausgemustert / Verloren
* **Ausgabe und Rücknahme** an Mitarbeiter mit Datum, erwarteter Rückgabe (Leihgeräte), Zustand und Notiz.
  „Im Einsatz“ lässt sich nur über eine Ausgabe setzen. Ausgegebene Geräte können weder gelöscht noch umgestellt werden.
* Netzwerkdaten (Hostname, IP, MAC normalisiert), technische Daten, BIOS, **Festplattenverschlüsselung**
* Einkauf: Kaufdatum, Kosten, Lieferant, Bestell- und Rechnungsnummer, Kostenstelle, **Garantieende**
* **Restbuchwert** durch lineare, monatsgenaue AfA (Nutzungsdauer je Modell, z. B. 36 Monate für Notebooks)
* **EOL** je Modell, **Duplizieren** für Sammelbestellungen
* Wartungen und Reparaturen inkl. Garantiefällen, DGUV-V3-Prüfungen, Kosten und Ticketnummer

### Lizenzen
* Lizenzarten: pro Gerät, pro Benutzer, Concurrent, Abo, Volumen, OEM
* **Platzverwaltung**: Zuweisung an Mitarbeiter oder Gerät, Überbuchung wird verhindert
* Ablaufdatum **und Kündigungsfrist** (Abo-Falle), monatliche/jährliche Kosten → Software-Kosten p. a.
* Lizenzschlüssel sind für „Nur Lesen“-Benutzer, im Export und im Änderungsprotokoll verborgen

### Zubehör & Material
* Bestand ändert sich nur über Buchungen: Ausgabe, Zugang, Rückgabe, Inventurkorrektur. Jede Buchung wird protokolliert.
* **Mindestbestand** mit Nachbestell-Warnung, Lagerwert

### Organisation
* Mitarbeiter mit Abteilung, Kostenstelle, Vorgesetzten, Ein- und Austritt
* **Offboarding** auf Knopfdruck: nimmt alle Geräte zurück, gibt alle Lizenzen frei und deaktiviert den Mitarbeiter
* Standorte hierarchisch (Standort → Gebäude → Etage → Raum → Rack, Lager, Homeoffice), ohne Zyklen

### Inventur & Etiketten
* **Etiketten mit Code-128-Barcode** (Bogen 70 × 37 mm, 3 × 8). Jeder USB- oder Bluetooth-Handscanner kann sie lesen.
* **Inventur-Modus:** Geräte eines Raums nacheinander scannen und abschließen. Das setzt Inventurdatum, nächste Fälligkeit
  (Intervall je Kategorie) und optional den Standort. Unbekannte Nummern werden gemeldet.
* Globale Suche: Ein Scan in das Suchfeld (Taste `/`) öffnet das Gerät direkt.

### Dashboard („Handlungsbedarf“)
Ablaufende Garantien, Lizenzabläufe und Kündigungsfristen, voll belegte Lizenzen,
Mindestbestand, fällige Inventuren, überfällige Rückgaben, **ausgetretene Mitarbeiter
mit Geräten**, Geräte über EOL und **unverschlüsselte ausgegebene Rechner**.
Außerdem Kennzahlen zu Bestand, Anschaffungs- und Restbuchwert, Lagerwert und Software-Kosten.

### Import / Export
* CSV-Export jeder Liste (Excel-kompatibel: Semikolon, UTF-8-BOM, deutsches Zahlenformat), gefilterte Exporte möglich
* CSV-Import mit **Testlauf** und „alles oder nichts“ (bei Fehlern wird nichts gespeichert, Fehler pro Zeile)
* Spalten werden über die Bezeichnung oder den Feldnamen erkannt. Verknüpfungen werden über den Namen aufgelöst,
  Mitarbeiter auch über E-Mail oder Personalnummer. Modus „aktualisieren“ (Abgleich über Inventar- oder Seriennummer).

### Automatische Erfassung (Agent)
Unter `agent/` liegen Skripte für **Windows (PowerShell)** und **Linux/macOS (Bash)**.
Sie melden Seriennummer, Hersteller, Modell, Hostname, IP, MAC, Betriebssystem, CPU,
RAM, Speicher, BIOS und den BitLocker-, LUKS- oder FileVault-Status an `POST /api/agent/report`.
Bekannte Geräte werden über die Seriennummer aktualisiert. Unbekannte werden samt
Hersteller, Modell und Kategorie angelegt. Platzhalter-Seriennummern wie
„To Be Filled By O.E.M.“ werden abgelehnt.

```powershell
# z. B. als GPO-Anmeldeskript, Intune-Plattformskript oder geplante Aufgabe
powershell -ExecutionPolicy Bypass -File inventar-agent.ps1 -Server https://inventar.firma.local -Token inv_…
```
```bash
sudo ./inventar-agent.sh https://inventar.firma.local inv_…      # z. B. täglich per cron
```

### Benutzer, Rechte, Revision
| Rolle | Rechte |
|---|---|
| Administrator | alles, inkl. Benutzer, Einstellungen, Backup, Löschen von Geräten, Lizenzen und Mitarbeitern |
| Bearbeiter | Daten pflegen, Ausgabe/Rücknahme, Inventur, Import, Stammdaten löschen |
| Nur Lesen | Einsicht und Export, ohne Lizenzschlüssel |

* **Lückenloses Änderungsprotokoll:** Jede Anlage, Änderung (Feld alt → neu), Löschung (mit Snapshot), Ausgabe, Buchung und Anmeldung.
  Pro Datensatz als „Verlauf“ sichtbar, global filterbar.
* Persönliche **API-Tokens** mit optionalem Ablaufdatum, die nur gehasht gespeichert werden

### Sicherheit
* Passwörter mit scrypt gehasht (mindestens 10 Zeichen), Initialpasswort muss geändert werden
* Sitzungen als HttpOnly-Cookie mit `SameSite=Strict` und 12 h gleitender Gültigkeit. Beim Passwortwechsel werden andere Sitzungen beendet.
* CSRF-Schutz über einen Pflicht-Header bei allen schreibenden Anfragen
* **Login-Sperre** nach 10 Fehlversuchen pro Benutzer bzw. 50 pro IP in 15 Minuten. Die Antwortzeit verrät nicht, ob ein Benutzer existiert.
* Strenge Content-Security-Policy, keine Inline-Skripte. Nutzerdaten werden nie als HTML eingefügt (Schutz vor XSS).
* Durchgehend parametrisierte SQL-Abfragen, Sortierung nur über eine Whitelist, maskierte LIKE-Platzhalter
* Schutz vor CSV-/Formel-Injection beim Export, Schutz vor Path-Traversal, Größenlimits für Anfragen
* Es muss immer ein aktiver Administrator bleiben. Selbstsperre und Selbstherabstufung sind nicht möglich.

### Datensicherung
* Admin → Einstellungen → „Backup herunterladen“ erzeugt per `VACUUM INTO` eine konsistente Kopie im laufenden Betrieb
* `scripts/backup.sh` für automatische Sicherungen per cron, mit Integritätsprüfung und Aufbewahrungsdauer
* Wiederherstellen: Server stoppen, Datei als `data/inventar.sqlite` ablegen und neu starten

---

## Einordnung: Vergleich mit bestehenden Lösungen

Als Vorlage dienten die Konzepte verbreiteter Systeme:

| Konzept | Vorbild | Umsetzung hier |
|---|---|---|
| Assets mit Status, Ausgabe/Rücknahme, Lizenzplätze, Zubehör, Etiketten, Abschreibung | **Snipe-IT** | ✓ |
| Agentenbasierte Inventarisierung, Wartungen | **GLPI** + GLPI-Agent / OCS | ✓ (schlanke Skripte statt eigenem Agentendienst) |
| Standort- und Rack-Hierarchie, Netzwerkdaten | **NetBox**, **i-doit** | ✓ (Standortbaum, IP/MAC/Hostname; kein IPAM) |
| Inventur mit Fälligkeit, revisionssicheres Protokoll | **i-doit**, **Ralph** | ✓ |

**Ergänzungen** gegenüber den Vorbildern, gezielt für IT-Dienstleister und den deutschen Raum:
Kündigungsfristen für Abos, Offboarding-Prüfung und Offboarding mit einem Klick,
Verschlüsselungs-Compliance auf dem Dashboard, deutsches Datums- und Zahlenformat
im Import, Excel-taugliche CSV, DGUV-V3-Prüfungen als Wartungsart, Kostenstellen
und eine Installation ohne Abhängigkeiten.

**Bewusst nicht enthalten.** Mögliche Erweiterungen:
* LDAP/Active-Directory- bzw. Entra-ID-Anmeldung (SSO) und Mitarbeiter-Sync
* Dateianhänge (Rechnungen, Übergabeprotokolle als PDF)
* E-Mail-Benachrichtigungen (die Warnungen stehen auf dem Dashboard und sind per API abrufbar)
* Benutzerdefinierte Felder, Mandantenfähigkeit für mehrere Kunden
* Vollständiges IPAM/DCIM (dafür eignet sich NetBox)

---

## API

Alle Endpunkte liefern JSON. Die Authentifizierung läuft über ein Sitzungs-Cookie
(Weboberfläche, Header `X-Requested-With: inventar` bei schreibenden Anfragen)
oder über `Authorization: Bearer <API-Token>`.

| Methode & Pfad | Zweck |
|---|---|
| `GET /api/{bereich}` | Liste. `q` = Suche, `f_{feld}=wert[,wert]` (auch `null`/`notnull`), `sort=[-]feld`, `limit`, `offset` |
| `GET/POST/PUT/DELETE /api/{bereich}[/{id}]` | CRUD. Bereiche: `assets`, `licenses`, `consumables`, `maintenances`, `employees`, `locations`, `models`, `categories`, `manufacturers`, `suppliers` |
| `GET /api/{bereich}/export.csv` · `POST /api/{bereich}/import?mode=create\|upsert&dry_run=1` | CSV |
| `POST /api/assets/{id}/checkout` · `/checkin` · `/audit` | Ausgabe, Rücknahme, Inventur |
| `POST /api/audit/bulk` | Inventur per Liste von Inventar- oder Seriennummern |
| `GET/POST /api/licenses/{id}/assignments`, `DELETE …/{aid}` | Lizenzzuweisungen |
| `GET/POST /api/consumables/{id}/movements` | Lagerbuchungen (`issue`, `receive`, `return`, `correction`) |
| `POST /api/employees/{id}/offboard` | Offboarding |
| `POST /api/agent/report` | Agent-Meldung |
| `GET /api/dashboard` · `/api/activity` · `/api/search?q=` | Übersicht, Protokoll, Suche |

Spezielle Listenfilter: `assets?warranty_expiring=60`, `assets?audit_due=1`,
`assets?overdue_checkin=1`, `assets?active_only=1`, `licenses?expiring=60`,
`consumables?low_stock=1`.

Beispiel:

```bash
curl -H "Authorization: Bearer inv_…" "https://inventar.firma.local/api/assets?f_status=deployed&q=latitude"
```

---

## Aufbau

```
server/
  schema.js       Datenmodell. Daraus entstehen Tabellen, Validierung, API, CSV und Formulare
  db.js           SQLite, Migrationen, Transaktionen
  crud.js         generische Listen, Suche, Filter, CRUD, Geschäftsregeln, Änderungsprotokoll
  actions.js      Ausgabe/Rücknahme, Inventur, Lizenzzuweisung, Lagerbuchungen, Offboarding
  reports.js      Dashboard, Aktivitätsprotokoll, Agent-Schnittstelle
  importexport.js CSV-Import/-Export
  auth.js         Passwörter, Sitzungen, Tokens, Rollen, Login-Sperre
  app.js          HTTP-Routen
public/           Single-Page-App (Vanilla JS, ES-Module, kein Build)
agent/            Erfassungs-Skripte für Windows und Linux/macOS
test/             Unit- und API-Tests
```

Ein neues Feld kommt in `server/schema.js` hinzu. Die Spalte wird beim nächsten
Start automatisch angelegt, und Formulare, Detailansicht, Validierung und CSV
übernehmen das Feld ohne weitere Änderungen.
