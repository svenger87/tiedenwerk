Tiedenwerk – E-Mail-Benachrichtigungen (Arbeitsstand)

Dieses ZIP enthält ausschließlich die geänderten/neuen Dateien.
Den Inhalt über dem Repository-Stammverzeichnis entpacken, sodass
CHANGELOG.md und webapp/ an ihren vorhandenen Positionen liegen.

Datenbankmigration: webapp/docker/migrations/167_email_notifications.sql
Diese Migration muss vor dem ersten Einsatz der E-Mail-Funktion ausgeführt werden.

Geprüft: JSON-Syntax und identische Locale-Keysets (de/en/fr/zh),
Schema-Expectations (71 Tabellen / 780 Spalten), TypeScript-Syntax aller
geänderten TS/TSX-Dateien, gezielte Preference-/SMTP-Passwortregeln sowie
Cron-Parität in Compose, Dockerfile und internem Scheduler.

Noch nicht ausführbar: vollständiger Next-Build, ESLint und Playwright-Suite.
Das Quellcode-ZIP enthielt kein node_modules; die Paketinstallation war in
dieser Umgebung nicht verfügbar. SMTP wurde noch nicht gegen einen echten
Mailserver getestet.
