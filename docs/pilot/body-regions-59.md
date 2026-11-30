# Körperregionen: PLS-Katalog und Übergang

## Quelle und Darstellung

`contract/body-regions.json` ist die einzige gepflegte Regionsdefinition in TRIAS.
Sie enthält 59 unveränderte PLS-Schlüssel (30 vorne, 29 hinten), deutsche Namen,
Körperseiten, SVG-Attribute, Koordinatensysteme und feste Zeichenreihenfolgen.
Frontend und Backend lesen diesen Katalog. Responder und Admin verwenden dieselbe
Komponente `frontend/src/app/shared/body-region-map.ts`, einschließlich einer
zusätzlichen bedienbaren Liste für kleine SVG-Flächen.

Referenz: PLS-Arbeitsstand `71b67d0`, `BodyPartConstants.cs`,
`BodyPartsFront.tsx`, `BodyPartsBack.tsx`, `ShowBodyFront.tsx`, `ShowBodyBack.tsx`.
Die Shapes benötigen keine separaten Bild-Assets. Vorderansicht: Körper links
liegt rechts im Bild; Rückansicht: Körper links liegt links im Bild.
Die Zeichenreihenfolge entspricht der Initialisierung durch PLS-Konstanten und
ist unabhängig von eingehenden Dictionary-Reihenfolgen; Augen/Mund liegen über
dem Kopf. Die Historien-Feld-IDs 100–158 wurden unverändert aus
`ChangeFields.cs` des lokal verfügbaren PLS-`origin/main` (`7df5ff8`) übernommen.
Sie sind Metadaten, keine neu vergebenen TRIAS-Datenbank-IDs.

`npm run generate` in `contract/` erzeugt zuerst das Schlüsselschema und dann
die bestehenden OpenAPI-Typen. `npm run check:generated` prüft beide Artefakte.
Ein optionaler vollständiger, rein lesender Referenzvergleich ist möglich:

```powershell
node contract/scripts/body-regions.mjs --pls "../PLS_Trias_Integration"
```

Die separate Protokollkarte (`view`, `marker`, `x`, `y`) bleibt unverändert.

## Bestandsdaten und Schreibverhalten

Es gibt keine Bestandsmigration, Umbenennung oder automatische Seitenvertauschung.
Neue Patienten erhalten genau die 59 Katalogschlüssel mit den bisherigen
Standardwerten 0. Bestehende Dictionaries werden beim Lesen nicht ergänzt:
fehlend bedeutet nicht erfasst, 0 bedeutet nicht markiert und keinen bestätigten
Negativbefund. Die Oberfläche unterscheidet fehlende Regionen durch helle,
gestrichelte Flächen und einen entsprechenden zugänglichen Namen.

Unbekannte Schlüssel einschließlich ihrer originalen Zahlenwerte sind als
Altdaten außerhalb der SVG-Karte sichtbar und nicht direkt veränderbar.
Auch identische alte Schlüssel werden nicht anatomisch neu interpretiert.
Die fachliche Freigabe für abweichende Altregionen und historische Seitenwahl
steht weiterhin aus.

Responder-Schreibvorgänge ändern genau einen gültigen Zielschlüssel. Der
Admin-Endpunkt führt jetzt einen sparsamen Merge aus: nur übermittelte gültige
Schlüssel mit 0/1 werden geschrieben. Fehlende neue Schlüssel und sämtliche
Altdaten bleiben unverändert. Neue Admin-Clients senden nur bereits vorhandene
oder ausdrücklich bearbeitete Zielschlüssel, keine künstlichen 59 Nullwerte.
Alte Admin-Clients mit unbekannten Eingabeschlüsseln erhalten 400; ihre Angaben
werden nicht stillschweigend entfernt. Für klinische Korrekturen gilt weiterhin
die vorhandene serverseitige Begründungsvalidierung.

## Aufträge, Idempotenz und späterer Merge

Der Ausgangsbranch `melanie/koerperkarte-59` basiert auf `origin/main` `0e1bf13`.
Vorhanden sind Körperregions-Idempotenz mit Request-Prüfsumme, Audit und die
IndexedDB-Warteschlange samt sichtbaren blockierten Aufträgen. Nicht enthalten
sind die zusätzlichen Regionszeitstempel, Schreibentscheidungen und
Patientenbelege aus dem separaten offenen Idempotenz-PR.

Bereits verarbeitete Körperregionsaufträge werden nach Berechtigungsprüfung und
Sperre anhand ihrer unveränderten UUID und Prüfsumme geprüft, bevor ein alter
Regionsschlüssel abgelehnt wird. Exakte Wiederholungen bleiben wirkungslos;
abweichende Inhalte derselben UUID bleiben 409. Neue Aufträge für entfernte
Schlüssel erhalten 400 mit einem Hinweis auf die ausstehende fachliche Zuordnung.
Die vorhandene Offline-Behandlung blockiert solche Aufträge sichtbar, erhält
Payload und UUID und bietet Export/manuelle Bearbeitung statt endloser Retries.
Die Queue wird nicht beim Laden umgeschrieben.

Beim späteren Merge des Idempotenz-PR ausdrücklich zusammenführen und testen:

- Belegprüfung vor Ablehnung alter Regionsschlüssel erhalten; ursprüngliche
  Request-Prüfsummen, UUIDs und gespeicherte Entscheidungen nicht verändern.
- `RegionTimestampsJson` weder zurücksetzen noch mit Umstellungszeiten ergänzen.
  Ohne fachlich freigegebenes Mapping keine Zeiten auf andere Schlüssel kopieren.
- Historische Audit-Daten und `PatientWriteReceipt.ResultJson` unverändert
  erhalten; auch alte Antworten können historische Regionskarten enthalten.
- Sparsamen Admin-Merge und Altdatenanzeige in die erweiterte Schreiblogik
  übernehmen; keine zusätzlichen Admin-Vorrangregeln in dieser Aufgabe.
- Bestehende Queue- und Konfliktlogik des PR erhalten. Tests für Nullmarkierungen,
  alte UUIDs, ältere/neue Bearbeitungszeiten und noch ausstehende Altaufträge
  zusammen mit dessen Tests ausführen.

## Prüfungen

Die automatischen Tests decken den Katalog, Körperseiten, feste Reihenfolge,
Tastatur/Klick, API-Aufruf, erneutes Laden, sparse Daten, Admin-Payloads,
unveränderte Altaufträge und blockierte Wiederholungen ab. Browserprüfungen
verwenden eine isolierte Chrome-Sitzung, die gebaute Anwendung und gemockte APIs;
sie ersetzen keine echte Backend-Integration.

Die Backend-Tests nutzen ausschließlich `TestDatabaseIsolation` mit zufällig
benannten Testdatenbanken. Eine erreichbare PostgreSQL-Instanz ist Voraussetzung.
Keine Entwicklungsdatenbank für diese Tests migrieren oder zurücksetzen.

Ergebnis am 30.11.2026:

- 189 Frontend-Unit-Tests erfolgreich, einschließlich Übergangs-/Queue-Tests.
- Drei Chrome-Tests erfolgreich (Responder 390/1280 px und Admin), gegen den
  Produktionsbuild mit isolierten Browserdaten und gemockten APIs. Screenshots
  von Vorder-/Rückansichten und Admin-Karte zusätzlich visuell kontrolliert.
- Frontend-Typprüfung und Produktionsbuild erfolgreich. Build meldet Warnungen
  zu Bundle-/CSS-Budgets und CommonJS-Abhängigkeiten.
- PLS-Referenzvergleich einschließlich Geometrie, Views und Zeichenreihenfolge
  erfolgreich; alle 59 Historien-IDs zusätzlich mit PLS-`ChangeFields.cs` verglichen.
- Vertragslint, generierte Typen/Schema, Live-Region-, Protokoll- und
  Produktionsbundle-Prüfungen erfolgreich; `git diff --check` ohne Befund.
- Backend einschließlich neuer Tests kompiliert. Warnung über unterschiedliche
  EF-Core-Relational-Versionen im vorhandenen Testaufbau. Nach Start des vorhandenen
  PostgreSQL-Containers `trias-db-1` wurden die Tests erneut ausgeführt:
  **21 erfolgreich, 0 fehlgeschlagen, 0 übersprungen** (Dauer 1 min 40 s).
  Enthalten sind `BodyRegionTransitionTests`, `BodyPartIdempotencyTests`,
  `BodyPartsConcurrencyTests` und `AdminPatientSearchTests`.
  Der erste Wiederholungslauf scheiterte am Windows-Eventlog-Zugriff. Mit
  `Logging__EventLog__LogLevel__Default=None` ausschließlich im Testprozess
  läuft dieselbe Auswahl erfolgreich. Keine Änderung der Anwendungskonfiguration.
  Die Testdatenbanken werden durch `TestDatabaseIsolation` zufällig benannt,
  separat migriert und nach Prozessende entfernt; keine Entwicklungsdatenbank
  migriert oder zurückgesetzt.
- Formatierung der bearbeiteten TypeScript-/Browser-Testdateien geprüft. Der
  globale Formatcheck meldet außerdem Probleme in unverändertem Ausgangscode;
  keine projektweite Neuformatierung vorgenommen.

## Dateien dieser Änderung

Vertrag:

- `contract/body-regions.json`
- `contract/openapi.yaml`
- `contract/package.json`
- `contract/scripts/body-regions.mjs`
- `contract/schemas/body-region-key.schema.json` (generiert)

Backend:

- `backend/src/Ambulanzsystem.Api/Data/BodyRegions.cs`
- `backend/src/Ambulanzsystem.Api/Controllers/BodyPartsController.cs`
- `backend/src/Ambulanzsystem.Api/Controllers/AdminManagementController.cs`
- `backend/src/Ambulanzsystem.Api/Dtos/BodyPartsDtos.cs`
- `backend/src/Ambulanzsystem.Api/Dtos/AdminDtos.cs`
- `backend/src/Ambulanzsystem.Tests/BodyPartsConcurrencyTests.cs`
- `backend/src/Ambulanzsystem.Tests/BodyRegionTransitionTests.cs`

Frontend:

- `frontend/src/app/shared/body-regions.ts`
- `frontend/src/app/shared/body-region-map.ts`
- `frontend/src/app/shared/body-region-map.spec.ts`
- `frontend/src/app/responder/pages/body-map-page.ts`
- `frontend/src/app/admin/pages/admin-dashboard.ts`
- `frontend/src/app/admin/pages/admin-dashboard.spec.ts`
- `frontend/src/app/api/openapi-types.ts` (generiert)
- `frontend/src/app/api/api-client.spec.ts`
- `frontend/src/app/sync/offline-queue.service.spec.ts`
- `frontend/src/styles.css` (Ausrichtung der beiden Admin-Ansichten)
- `frontend/tests/offline/body-map-59.spec.ts`

Dokumentation: `docs/pilot/body-regions-59.md`.
Seeder und Patientenanlage verwenden unverändert `BodyRegions.DefaultBodyPartsJson()`;
sie erhalten durch den Katalog automatisch die neuen 59 Standardregionen.
