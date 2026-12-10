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

Es gibt keine allgemeine Bestandsmigration, Umbenennung oder automatische Seitenvertauschung.
Die gezielte Umstellung belegter lokaler synthetischer Demo-Daten ist unten beschrieben.
Neue Patienten erhalten genau die 59 Katalogschlüssel mit den bisherigen
Standardwerten 0. Bestehende Dictionaries werden beim Lesen nicht ergänzt:
fehlend bedeutet nicht erfasst, 0 bedeutet nicht markiert und keinen bestätigten
Negativbefund. Die Oberfläche unterscheidet fehlende Regionen durch helle,
gestrichelte Flächen und einen entsprechenden zugänglichen Namen.

Unbekannte Schlüssel einschließlich ihrer originalen Zahlenwerte sind als
Altdaten außerhalb der SVG-Karte sichtbar und nicht direkt veränderbar.
Die fachliche Freigabe für abweichende Altregionen und historische Seitenwahl
steht weiterhin aus.

### Gleiche Schlüssel, andere Bildseite

16 links/rechts-Schlüssel der Vorderansicht (Schulter, Oberarm, Unterarm, Hand,
Oberschenkel, Knie, Unterschenkel, Fuß) gibt es im alten und neuen Katalog. Die
alte Karte zeichnete `_links_` im Bild links, die neue zeichnet es rechts. Aus
dem Schlüssel lässt sich nicht ableiten, welche Körperseite gemeint war.

Die Migration `GuardLegacySideBodyMarks` bricht deshalb das Upgrade ab, wenn
eine Karte aus dem alten Katalog (erkennbar an ausgesonderten Schlüsseln) bei
einem dieser 16 Schlüssel eine Markierung hat. Sie ändert keine Daten. Frühere
Migrationen desselben Updates bleiben angewendet. Für belegte Demo-Daten hilft
das unten beschriebene Werkzeug, reine Testdatenbanken können neu aufgesetzt
werden. Echte Karten brauchen vorher eine fachliche Entscheidung.

Annahme, auf der die Sperre beruht (Projektentscheidung vom 10.12.2026, keine
fachliche Freigabe): Es gibt keine echten Bestandsmarkierungen, keine Geräte mit
wartenden Körperkarten-Aufträgen und beim Upgrade keine noch geöffnete alte
App-Version. Der Server erkennt die alte Bedeutung dieser 16 Schlüssel nicht und
nimmt solche Aufträge an. Trifft die Annahme nicht zu, braucht es vor dem Upgrade
eine Katalogkennung im Schreibauftrag.

Responder-Schreibvorgänge ändern genau einen gültigen Zielschlüssel. Der
Admin-Endpunkt führt jetzt einen sparsamen Merge aus: nur übermittelte gültige
Schlüssel mit 0/1 werden geschrieben. Fehlende neue Schlüssel und sämtliche
Altdaten bleiben unverändert. Neue Admin-Clients senden nur die seit dem Laden
geänderten Regionen. So bleibt eine Markierung erhalten, die ein Responder
inzwischen gesetzt hat.
Alte Admin-Clients mit unbekannten Eingabeschlüsseln erhalten 400; ihre Angaben
werden nicht stillschweigend entfernt. Für klinische Korrekturen gilt weiterhin
die vorhandene serverseitige Begründungsvalidierung.

## Aufträge und Idempotenz

Bereits verarbeitete Körperregionsaufträge werden nach Berechtigungsprüfung und
Sperre anhand ihrer unveränderten UUID und Prüfsumme geprüft, bevor ein alter
Regionsschlüssel abgelehnt wird. Exakte Wiederholungen bleiben wirkungslos;
abweichende Inhalte derselben UUID bleiben 409. Neue Aufträge für entfernte
Schlüssel erhalten 400 mit einem Hinweis auf die ausstehende fachliche Zuordnung.
Die Offline-Behandlung blockiert solche Aufträge sichtbar, erhält Payload und
UUID und bietet Export/manuelle Bearbeitung statt endloser Retries. Die Queue
wird nicht beim Laden umgeschrieben.

Regionszeitstempel, Schreibentscheidungen, Belege und die Konfliktmeldungen aus
`main` bleiben bestehen. Vorne/hinten in der Meldung kommt aus dem Katalog, weil
vier Rückenregionen nicht auf `_hinten` enden. Es werden keine Zeiten auf andere
Schlüssel kopiert; historische Audit-Daten und gespeicherte Antworten bleiben
unverändert.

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

## Ergänzung am 01.12.2026: Demo-Daten und Nachprüfung

Die gemeinsame Darstellung enthält jetzt je Grafik genau eine Ansichtsüberschrift,
den Hinweis „Seitenangaben aus Sicht der Person“ und Seitenangaben oberhalb der
SVG-Flächen. Vorderansicht: Rechts/Links im Bild; Rückansicht: Links/Rechts.
Responder und Admin verwenden dieselbe Komponente; Geometrien und Schlüssel
bleiben unverändert. Der Admin-Browsertest öffnet die Karte über Administration →
Patienten verwalten → Suche → Details / korrigieren → Weitere Patientendaten bearbeiten und prüft
nach Speichern und erneutem Öffnen den Zustand.

Das explizite Wartungswerkzeug unter
[`backend/tools/DemoBodyRegions`](../../backend/tools/DemoBodyRegions/README.md)
erstellt zunächst einen lesenden, nicht überschreibbaren Plan. Nur der vollständige
Vierer-Seed mit passendem Szenennamen **und** Beschreibung, Farb-/GPS-Tupeln,
Anlagezeiten und ohne manuelle Kennung/Benutzerzuordnung ist zugelassen.
`DevelopmentSamples` liefert Seeder und Werkzeug dieselbe Herkunftssignatur.
Geänderte Vorschaugrundlagen oder markierte unbekannte Schlüssel führen zum Abbruch.
Es wird kein zusätzlicher API-Endpunkt und kein automatischer Startvorgang eingeführt.

Tatsächlich umgestellt wurde ausschließlich die lokale Datenbank `ambulanzsystem`
auf localhost:5434, Szene 1 „Demo-Event Wien“ mit Beschreibung
„Seeded demo scene for local development.“. Die vier Patienten stammen aus der
Anlagesequenz vom 16.09.2026; Farb-/GPS-Kombinationen und zeitlicher Zusammenhang
mit Szene und Body entsprechen dem Seeder:

| Patient | Nachgewiesener Seed | Vorher | Nachher |
| --- | --- | --- | --- |
| 1 | rot, 48.2082 / 16.3738 | 54 Schlüssel, unmarkiert | 59 Zielschlüssel, unmarkiert |
| 2 | gelb, 48.2100 / 16.3700 | 54 Schlüssel, unmarkiert | 59 Zielschlüssel, unmarkiert |
| 3 | gruen, 48.2050 / 16.3750 | 54 Schlüssel, unmarkiert | 59 Zielschlüssel, unmarkiert |
| 4 | schwarz, 48.2000 / 16.3800 | 58 Schlüssel, fünf markiert | 59 Zielschlüssel, dieselben fünf technischen Schlüssel markiert |

Bei Patient 4 bleiben `hals_vorne`, `hals_hinten`, `knie_links_vorne`,
`knie_rechts_hinten` und `ruecken_links` jeweils 1. Alle ausgesonderten 21 alten
Schlüssel waren bei allen vier Patienten 0. Neue Schlüssel erhalten 0.
Dies ist der ausdrücklich definierte neue synthetische Testzustand
`synthetic-seeded-demo-59-v1`, keine fachlich bestätigte Übersetzung historischer
Seitenwahl. Es wurde keine Ähnlichkeit von Bezeichnungen zur Zuordnung verwendet.

Der geprüfte Plan liegt lokal, nicht versioniert, unter
`backend/.test-artifacts/body-regions/local-demo-preview.json`.
Erster Aufruf: **4 Änderungen**, Wiederholung desselben Plans: **0 Änderungen**.
Lesende Nachprüfung: alle fünf aktiven Karten enthalten 59 Schlüssel; Patient 5
war bereits eine 59er-Karte und blieb vollständig unverändert. Vergleichshashes
vorher/nachher stimmen für sämtliche Patientenzeilen, die Karte von Patient 5,
alle Body-Anlage-/Änderungszeiten, 83 Audit-Einträge und 13 Regions-Idempotenz-Belege
überein. In dieser Datenbank gibt es keine Regionszeitstempelspalte und keine
zusätzlichen Patientenbelege des separaten offenen Idempotenz-PR.
Die 24 historischen `ambulanzsystem_test_*`-Datenbanken bleiben gemäß ausdrücklicher
Vorgabe unverändert. Die automatisierten Tests verwenden eigene isolierte Datenbanken.

Reguläre Browser-Fixtures werden vollständig aus dem 59er-Katalog aufgebaut;
gezielte Legacy-/Sparse-Fixtures bleiben für Übergangstests erhalten. Zusätzliche
Backendtests prüfen den 59er-Seed, Speichern/Lesen über beide API-Wege sowie
Vorschau, Wiederholung, Abbruch, unveränderte weitere Patienten/Audit/Belege und
den Erhalt vorhandener Zeiten in einer optionalen Regionszeitstempelspalte.

Aktuelle Prüfungen:

- 28 gezielte Backendtests erfolgreich, 0 Fehler, 0 übersprungen (4 min 57 s):
  `DataSeederTests`, `BodyRegionTransitionTests`, `BodyPartIdempotencyTests`,
  `BodyPartsConcurrencyTests` und `AdminPatientSearchTests`. Getrennte Build-Ausgabe
  über `--artifacts-path` ließ die laufende lokale API unangetastet. Vorhandene
  EF-Core-Relational-Versionswarnungen bleiben bestehen.
- 58 gezielte Frontendtests in vier Dateien erfolgreich (Renderer, Responder,
  Admin und Offline-Queue).
- Vier Browsertests erfolgreich: Responder und tatsächliche Admin-Navigation
  jeweils bei 390 und 1280 px, inklusive Orientierung, Bedienbarkeit und erneutem
  Laden. Die APIs sind dabei gemockt; kein vollständiger Browserlauf gegen die
  aktive Demo-Datenbank. Echte Backend-Speicherwege werden separat mit HTTP-Tests
  und isolierter PostgreSQL-Datenbank geprüft.
- PLS-Referenzvergleich, Vertragslint, generierte Artefakte, Frontend-Typprüfung,
  Accessibility-/Protokoll-/Produktionsprüfung und Produktionsbuild erfolgreich.
  Bestehende Bundle-/CSS-/CommonJS-Warnungen bleiben bestehen.

Verbleibende Unterschiede der Systeme sind deren API-/Persistenzformen und die
unabhängigen Projektstrukturen (PLS-Komponenten gegenüber gemeinsamem TRIAS-Katalog
und Renderer). Die 59 Schlüssel, Körperseiten und SVG-Flächen stimmen überein.
Eine zusätzliche systemübergreifende Synchronisation gehört nicht zu diesem Auftrag.
Allgemeine Altbestände bleiben geschützt; deren fachliche Zuordnung ist weiterhin
offen. Der separate Idempotenz-PR muss später mit den oben genannten Prüfungen
zusammengeführt werden; diese Integration ist hier nicht vorweggenommen.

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
- `backend/src/Ambulanzsystem.Api/Data/DevelopmentSamples.cs`
- `backend/src/Ambulanzsystem.Api/Data/DataSeeder.cs`
- `backend/tools/DemoBodyRegions/` (Werkzeug und Ausführungsanleitung)
- `backend/src/Ambulanzsystem.Tests/DataSeederTests.cs`
- `backend/src/Ambulanzsystem.Tests/Ambulanzsystem.Tests.csproj`
- `backend/src/Ambulanzsystem.Api/Data/Migrations/20261210125511_GuardLegacySideBodyMarks.cs`
- `backend/src/Ambulanzsystem.Tests/LegacySideBodyMarkGuardTests.cs`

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
Seeder und Patientenanlage verwenden weiterhin `BodyRegions.DefaultBodyPartsJson()`;
sie erhalten durch den Katalog automatisch die neuen 59 Standardregionen.

## Ergänzung am 10.12.2026: Merge mit `main` und Review

`main` (`6467df3`) ist zusammengeführt. Dazu kommen die Upgrade-Sperre, das
Speichern nur geänderter Regionen im Admin, die dunkle Darstellung der neuen
Karte, mindestens 44 px hohe Listeneinträge und die Anpassung der Browsertests
an die neue Karte. Die SVG-Flächen behalten die PLS-Geometrie und dürfen kleiner
als 44 px sein; dieselben Regionen sind über die Liste bedienbar.

Prüfungen: 291 Backendtests (PostgreSQL 16), 311 Frontend-Unit-Tests, 33
Offline-Browsertests und 12 Browsertests gegen das echte Backend erfolgreich.
Ein Test auf einem physischen Gerät steht aus.
