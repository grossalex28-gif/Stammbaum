/* Firebase-Konfiguration für die Online-Version.
   Nach dem Einrichten des Firebase-Projekts hier die Werte aus
   Firebase-Konsole → Projekteinstellungen → Allgemein → „Meine Apps“ → Web-App → „Konfiguration“ eintragen.
   Diese Werte sind nicht geheim (sie stehen in jeder Firebase-Web-App öffentlich im Browser).
   Geschützt werden die Daten durch die Anmeldung und die Sicherheitsregeln (firestore.rules).
   Bleibt apiKey leer, läuft die App wie bisher nur lokal auf dem jeweiligen Gerät. */
window.FIREBASE_CONFIG = {
  apiKey: '',
  authDomain: '',
  projectId: '',
  appId: ''
};
