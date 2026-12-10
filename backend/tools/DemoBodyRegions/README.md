# Lokale synthetische Demo-Karten auf 59 Regionen umstellen

Dieses Werkzeug ist kein API-Endpunkt und keine Datenbankmigration. Es wird nur
ausdrücklich aufgerufen. Standardmäßig gibt es keinen Datenbank-Schreibzugriff:
`preview` arbeitet in einer `READ ONLY`-Transaktion und legt eine neue Plandatei an.

Die Verbindung muss explizit über `DEMO_BODY_REGIONS_CONNECTION` gesetzt werden.
Zulässig ist nur localhost und eine Datenbank mit `deployment_id=development`.
Keine Passwörter oder vollständigen Verbindungszeichenfolgen in die Plandatei übernehmen.

```powershell
# Getrennte Build-Ausgabe hält eine eventuell laufende lokale API unangetastet.
dotnet build backend/tools/DemoBodyRegions --artifacts-path backend/.test-artifacts/body-regions -p:UseAppHost=false
$env:DEMO_BODY_REGIONS_CONNECTION = 'Host=localhost;Port=5434;Database=ambulanzsystem;Username=pls;Password=<lokales-Passwort>'
dotnet backend/.test-artifacts/body-regions/bin/DemoBodyRegions/debug/DemoBodyRegions.dll preview backend/.test-artifacts/body-regions/reviewed-demo-plan.json

# Zuerst den ausgegebenen Plan lesen: Datenbank, Patient-/Body-IDs, Originalwerte,
# entfernte Schlüssel, vollständiger neuer synthetischer Zustand und Zeitstempel.
dotnet backend/.test-artifacts/body-regions/bin/DemoBodyRegions/debug/DemoBodyRegions.dll apply backend/.test-artifacts/body-regions/reviewed-demo-plan.json
```

Die Plandatei darf noch nicht existieren: Vorschau und Originalnachweis werden
nicht überschrieben. Ein zweites `apply` desselben Plans meldet 0 Änderungen.

## Nachweis der Herkunft

Es muss genau der vollständige Vierer-Seed aus `DevelopmentSamples` vorliegen:
Szenenname **und** Beschreibung, jeweils eindeutige Farbe/GPS-Kombination,
ursprüngliche Anlage innerhalb von zehn Sekunden nach der Szene und Body-Anlage
innerhalb von zehn Sekunden nach dem Patienten. Manuelle Kennung, Client-UUID
oder zugeordneter Benutzer schließen einen Patienten aus. Fehlende Namen allein
sind ausdrücklich kein Auswahlkriterium. Doppelte/unvollständige Signaturen
führen zum Abbruch; weitere Patienten in derselben Szene werden nicht geändert.

## Behandlungsregel `synthetic-seeded-demo-59-v1`

- Alle 59 Zielschlüssel stammen aus dem gemeinsamen Katalog.
- Werte bereits identischer technischer Schlüssel bleiben unverändert (0/1).
- Fehlende Zielschlüssel erhalten den normalen synthetischen Seed-Wert 0.
- Auszusondernde Nicht-PLS-Schlüssel müssen Wert 0 haben. Bei einer alten
  Markierung ungleich 0 wird abgebrochen, statt Namen ähnlich zuzuordnen.
- Dies ist ein neuer synthetischer Testzustand, keine klinisch belegte Übersetzung
  historischer Körperseiten. Es gibt keine pauschale Seitenvertauschung.
- `region_timestamps_json` wird im Plan gesichert. Zeiten unverändert
  übernommener Schlüssel bleiben erhalten; Zeiten entfernter alter Schlüssel
  werden nur in diesem synthetischen Zustand entfernt. Neue Schlüssel erhalten
  keine erfundenen Zeiten.
- Bricht der Start der Anwendung mit „Upgrade stopped“ ab, stellt dieses Werkzeug
  die belegten Demo-Karten um, danach läuft das Upgrade durch. Andere Karten
  mit alten Seitenmarkierungen stellt es nicht um.
- `created_at`, `updated_at`, Patienten-/Szenendaten, Audit und sämtliche
  Idempotenz-Belege werden nicht geändert. Änderungen erfolgen gemeinsam in
  einer Transaktion und unter Zeilensperren. Geänderte Planbasis führt zum Abbruch.

Die Anwendung anschließend neu laden; es gibt keinen zusätzlichen Sync oder
Realtime-Schreibweg für diesen einmaligen lokalen Wartungsschritt.
Historische isolierte `ambulanzsystem_test_*`-Datenbanken werden nicht automatisch
ausgewählt oder bereinigt. Dafür ist gegebenenfalls ein eigener benannter Umfang nötig.

## Tests

`DataSeederTests` prüft den vollständigen 59er-Seed, lesende Vorschau, Wiederholung,
Erhalt eines zusätzlichen manuellen Patienten, vorhandener Zeitstempel,
Audit-/Idempotenz-Belege sowie Abbruch bei markierten alten Regionen und
zwischenzeitlich geänderten Karten. Alle Datenbanktests verwenden isolierte,
zufällig benannte Datenbanken.
