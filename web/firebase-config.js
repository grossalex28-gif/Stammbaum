/* Firebase-Konfiguration für die Online-Version.
   Nach dem Einrichten des Firebase-Projekts hier die Werte aus
   Firebase-Konsole → Projekteinstellungen → Allgemein → „Meine Apps“ → Web-App → „Konfiguration“ eintragen.
   Diese Werte sind nicht geheim (sie stehen in jeder Firebase-Web-App öffentlich im Browser).
   Geschützt werden die Daten durch die Anmeldung und die Sicherheitsregeln (firestore.rules).
   Bleibt apiKey leer, läuft die App wie bisher nur lokal auf dem jeweiligen Gerät. */
window.FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAlubZI-t6p3b-Kf6JanTDJVHX4kLwSYj8',
  authDomain: 'stammbaum-f2596.firebaseapp.com',
  projectId: 'stammbaum-f2596',
  appId: '1:325102242110:web:e05fc61f18f6a6ac3f446f',
  // App Check (Schutz vor Zugriffen, die nicht von dieser Web-App kommen): hier den Websiteschlüssel von
  // reCAPTCHA Enterprise eintragen. Leer = App Check aus. Erst in der Firebase-Konsole „Erzwingen“, wenn alles läuft.
  appCheckKey: ''
};
