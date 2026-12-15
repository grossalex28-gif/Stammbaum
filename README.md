# Familienstammbaum – Web-App

Stammbäume mit Fotos anlegen, gemeinsam mit der Familie bearbeiten und als PDF (A4 bis A0) drucken.

- **Online-Modus:** Anmeldung mit Google oder per E-Mail-Link. Jede Familie hat eigene Mitglieder mit Rollen (*Verwalter*, *Bearbeiten*, *Nur ansehen*). Änderungen erscheinen bei allen sofort.
- **Offline-Modus:** „Ohne Anmeldung nur auf diesem Gerät“. Die Daten bleiben im Browser. Mit „Teilen“ entsteht eine einzelne HTML-Datei, die ohne Internet funktioniert.

## Wie die Daten geschützt sind

Auf GitHub Pages liegt **nur der Programmcode, keine Familiendaten**. Eine Pages-Seite ist immer öffentlich erreichbar, deshalb kommt der Schutz nicht von GitHub.

Die Familiendaten (Namen, Daten, Fotos) liegen in einer **Firebase-Firestore-Datenbank**. Dort prüfen die Sicherheitsregeln in [`firestore.rules`](firestore.rules) bei jedem Zugriff auf dem Server:

| Wer | darf |
|---|---|
| nicht angemeldet | nichts |
| angemeldet, aber nicht Mitglied | nichts lesen, nichts ändern, nur eine eigene neue Familie anlegen |
| Mitglied „Nur ansehen“ | die Familie lesen |
| Mitglied „Bearbeiten“ | lesen und Personen, Beziehungen, Fotos und Titel ändern |
| Verwalter | zusätzlich einladen, Rollen ändern, Mitglieder entfernen, Familie löschen |

Mitglied wird man nur über einen **Einladungslink**. Der Link enthält einen zufälligen Code, ist höchstens 14 Tage gültig und kann vom Verwalter widerrufen werden. Die Regeln sind mit automatischen Tests abgesichert (`tests/rules.test.mjs`, `tests/e2e.mjs`).

Die Werte in `web/firebase-config.js` sind **nicht geheim**. Sie stehen bei jeder Firebase-Web-App öffentlich im Browser.

## Einrichtung (einmalig, ca. 20 Minuten, kostenlos)

### 1. Firebase-Projekt anlegen

1. <https://console.firebase.google.com> → **Projekt hinzufügen**, z. B. „familienstammbaum“. Google Analytics wird nicht gebraucht.
2. **Authentication** → *Jetzt starten* → **Anmeldemethode**:
   - **Google** aktivieren.
   - **E-Mail/Passwort** aktivieren und dort **„E-Mail-Link (Anmeldung ohne Passwort)“** einschalten.
3. **Authentication → Einstellungen → Autorisierte Domains** → Domain hinzufügen: `grossalex28-gif.github.io`
4. **Firestore Database** → *Datenbank erstellen*:
   - Standort **eur3 (Europa)** oder **europe-west3 (Frankfurt)**,
   - **Produktionsmodus**,
   - Tab **Regeln**: den kompletten Inhalt von [`firestore.rules`](firestore.rules) einfügen → **Veröffentlichen**.
5. **Projekteinstellungen** (Zahnrad) → *Allgemein* → *Meine Apps* → Web-Symbol `</>` → App registrieren (ohne Firebase Hosting). Aus dem angezeigten `firebaseConfig` die Werte `apiKey`, `authDomain`, `projectId` und `appId` in [`web/firebase-config.js`](web/firebase-config.js) eintragen.

Es bleibt beim kostenlosen **Spark-Tarif**, eine Kreditkarte ist nicht nötig. Er bietet 1 GB Datenbank, 50.000 Lesezugriffe und 20.000 Schreibzugriffe pro Tag. Ein Stammbaum mit 90 Personen und Fotos braucht ca. 5 MB. Fotos werden verkleinert direkt in der Datenbank gespeichert, Firebase Storage wird nicht benötigt.

### 2. Veröffentlichen mit GitHub Pages

1. Im Repository: **Settings → Pages → Build and deployment → Source: „GitHub Actions“**.
2. Jede Änderung auf `main` wird automatisch veröffentlicht (Workflow `.github/workflows/pages.yml`).
3. Adresse der App: `https://grossalex28-gif.github.io/<Repository-Name>/`

> **Hinweis zu privaten Repositories:** GitHub Pages funktioniert bei privaten Repositories nur mit einem kostenpflichtigen Konto (GitHub Pro). Die Seite selbst ist auch dann öffentlich. Da im Repository keine Familiendaten liegen, kann es ohne Risiko öffentlich sein.

### 3. Optional: API-Schlüssel auf die eigene Domain beschränken

Google Cloud Console → *APIs & Dienste* → *Anmeldedaten* → den „Browser key“ des Projekts öffnen → **Websites** → `https://grossalex28-gif.github.io/*` erlauben.

## Benutzung

1. App öffnen → anmelden → **＋ Neue Familie**. Dabei kann man auch einen vorhandenen Stand übernehmen, aus einer Datei oder aus diesem Browser.
2. Rechts im Panel **Mitglieder & Einladen** → **Link erstellen** („darf bearbeiten“ oder „darf nur ansehen“) → Link per WhatsApp oder Mail schicken.
3. Die eingeladene Person öffnet den Link, meldet sich an und ist Mitglied.
4. Über **☁ Name** oben rechts: Familien wechseln, Mitglieder verwalten, abmelden.

## Entwicklung

```bash
npm install
npm run serve          # http://localhost:5055 (nutzt die Firebase-Emulatoren)
npm run test:rules     # Sicherheitsregeln gegen den Emulator testen (Java nötig)
npm run test:e2e       # kompletter Ablauf im Browser: Anmelden, Einladen, Live-Abgleich, Rollen
npm run build:vendor   # Firebase-SDK neu bündeln (web/vendor/firebase.js)
npm run build:offline  # eigenständige Offline-Datei Stammbaum.html erzeugen
```

Aufbau:
- `web/index.html`: die App (läuft auch komplett ohne Online-Teil),
- `web/cloud.js`: Anmeldung, Familien, Einladungen und Live-Abgleich,
- `web/vendor/firebase.js`: gebündeltes Firebase-SDK (Apache-2.0), damit kein fremdes CDN nötig ist.
