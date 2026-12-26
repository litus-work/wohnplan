# Wohnplan – Grundriss und 3D-Modell aus Handyfotos

Fotos oder ein Rundgang-Video einer Wohnung hochladen → Claude erstellt einen Grundriss-Entwurf → im Editor korrigieren → die Wohnung in 3D begehen, Türen öffnen und Möbel stellen. Jedes Möbelstück wird geprüft: passt es unter die Dachschräge, stößt es an einen Heizkörper, blockiert es eine Tür oder einen Durchgang?

Gedacht für alle, die möblierte Wohnungen planen oder vermieten: Wie viele Schlafplätze passen hinein, wo steht der Schrank, wie groß ist die Wohnfläche nach WoFlV?

![3D-Ansicht der Demo-Wohnung](docs/hero-3d.jpg)

| Begehen | Grundriss-Editor |
|---|---|
| ![Begehen](docs/walk.jpg) | ![Editor](docs/editor.jpg) |

## Was es kann

- **Upload:** Fotos (JPEG, PNG, WebP, HEIC) und Videos (MP4, MOV, WebM). Fotos werden serverseitig neu kodiert, EXIF- und GPS-Daten sind danach weg. Aus Videos holt `ffmpeg` gleichmäßig verteilte Standbilder.
- **KI-Entwurf:** Claude Vision bekommt bis zu 24 Bilder und füllt über einen erzwungenen Tool-Aufruf ein JSON-Schema: Räume als Polygone, Türen, Fenster, Dachschrägen, Einbauteile, offene Fragen. Ist die Antwort ungültig (z. B. überlappende Räume), geht die Fehlermeldung einmal zurück an das Modell.
- **Editor (SVG):** Ecken ziehen (mit Fang an 5-cm-Raster und Nachbarecken), Räume verschieben, zeichnen, Türen und Fenster an Wände setzen, Türanschlag drehen, Maßstab über eine gemessene Wand umrechnen, Dachschrägen einstellen. Rückgängig/Wiederholen, Speichern mit Konfliktprüfung.
- **3D (three.js):** Wände, Öffnungen, Stürze und die Dachfläche mit Knick und Dachfenstern werden aus dem JSON-Grundriss erzeugt. Modi: Begehen (Wegfindung auf einem 10-cm-Raster, Türen gehen beim Durchlaufen auf), 3D-Puppenhaus, Grundriss von oben, Messen.
- **Möbel:** 35 Typen, frei verschiebbar mit Fang an Wände und andere Möbel, Maße editierbar, Spiegeln für Ecksofas. Kollisionsprüfung gegen Wände, Schrägen, Einbauteile, Türschwenkbereiche und Durchgänge. Schlafplätze werden gezählt.

## Architektur

```
Browser (Astro + TypeScript + three.js)
   │  /api/*  JSON, X-Edit-Key
   ▼
Caddy ──► Django + DRF (Gunicorn) ──► PostgreSQL
                │                        ▲
                └─ Medien-Volume ◄── Worker (run_worker): ffmpeg, Claude API
```

| Teil | Entscheidung und Grund |
|---|---|
| Datenmodell | `Project` mit dem Plan als **JSONB** (wird als Ganzes geladen und gespeichert), dazu eigene Tabellen für `MediaFile`, `Frame`, `AnalysisJob` und `FurnitureItem`, weil diese einen eigenen Lebenszyklus haben. |
| Plan-Schema | Ein Pydantic-Modell (`backend/plans/schema.py`) ist der Vertrag zwischen API, KI und 3D: Polygone ohne Selbstschnitt, keine überlappenden Räume, Türen und Fenster mit gültigen Maßen. Das Frontend vertraut nur validierten Plänen. |
| KI-Schritt | Das Modell füllt einen **vereinfachten Entwurf** („Tür zwischen Raum A und B bei Punkt P, öffnet nach B“). Die exakte Geometrie (Anschlag, Winkel, Wandposition) berechnet `draft_to_plan` deterministisch und testbar. |
| Warteschlange | Jobs liegen in PostgreSQL, Worker holen sie mit `SELECT … FOR UPDATE SKIP LOCKED`. Ein Partial-Unique-Index erlaubt nur einen aktiven Job pro Wohnung (Kostenkontrolle). Hängengebliebene Jobs werden nach 15 Minuten neu eingereiht, höchstens dreimal. |
| Zugriff | Keine Benutzerkonten: Wer eine Wohnung anlegt, bekommt einmalig einen Bearbeitungsschlüssel (gespeichert als SHA-256, Vergleich in konstanter Zeit). Lesen geht mit der UUID allein, so lässt sich ein Plan per Link teilen. |
| Schutz | Dateityp nach Inhalt statt Endung, Größenlimits, Rate-Limits pro IP (Anlegen, Upload, Analyse), Demo schreibgeschützt, Sicherheits-Header in Caddy. |
| 3D-Geometrie | Jede Raumkante baut ihre Wand nach außen; geteilte Wände je zur Hälfte, Außenwände voll. Öffnungen werden aus den Wänden ausgespart, die Decke wird an den Knicklinien der Dachschräge exakt geteilt (`frontend/src/lib/plan.ts`, ohne three.js testbar). |

## Lokal starten

Voraussetzungen: Python 3.13, Node 22, PostgreSQL 16, ffmpeg.

```bash
# Datenbank
createuser -P wohnplan   # Passwort: wohnplan
createdb -O wohnplan wohnplan

# Backend
cd backend
pip install -r requirements-dev.txt
export DJANGO_DEBUG=1 ANTHROPIC_API_KEY=sk-ant-...   # ohne Key funktioniert alles außer der KI-Analyse
python manage.py migrate && python manage.py createcachetable && python manage.py load_demo
python manage.py runserver        # API auf :8000
python manage.py run_worker       # zweites Terminal: verarbeitet Analysen

# Frontend
cd frontend
npm install
npm run dev                       # http://localhost:4321, /api wird an :8000 weitergeleitet
```

Ohne Backend zeigt `/demo` die Demo-Wohnung aus `frontend/public/demo/*.json`.

## Tests

```bash
cd backend && pytest        # 22 Tests: Schema, KI-Umwandlung und Korrekturschleife, API, Uploads, Queue
cd frontend && npm test     # Geometrie: Wände, Öffnungen, Dachschräge, Dachfenster, Türen
```

Die Tests ersetzen die Anthropic API durch einen Fake-Client, der vorgegebene Antworten liefert. So lassen sich auch die ungültige Antwort und die Korrektur durch das Modell prüfen. GitHub Actions führt beide Suiten mit einem echten PostgreSQL aus.

## Betrieb auf einem VPS (z. B. IONOS)

```bash
cp .env.example .env    # Domain, Secret Key, Datenbank-Passwort, ANTHROPIC_API_KEY eintragen
docker compose up -d --build
```

Caddy holt das HTTPS-Zertifikat automatisch, sobald die Domain auf den Server zeigt. Beim Start laufen Migrationen und das Demo-Projekt wird angelegt. Mehr Worker: `docker compose up -d --scale worker=2`.

### Neben einer anderen Website auf demselben VPS

Gehören die Ports 80/443 schon einem anderen Webserver (nginx, Caddy, Traefik), lauscht Wohnplan nur lokal:

```bash
docker compose -f docker-compose.yml -f docker-compose.behind-proxy.yml up -d --build
```

In `.env` dann `PUBLIC_SITE_URL=https://wohnplan.example.de` setzen. Der vorhandene Webserver leitet die Subdomain an `127.0.0.1:8081` weiter (Uploads bis 220 MB erlauben, Timeout 10 min) und kümmert sich um das Zertifikat.

## Statische Demo auf Cloudflare Pages

Das Frontend läuft auch ohne Server: `/demo` lädt Plan und Möbel dann aus `public/demo/`, Änderungen bleiben im Browser. Upload und KI-Auswertung zeigen in diesem Modus einen Hinweis.

Cloudflare Pages → *Connect to Git* → dieses Repository, dann:

| Einstellung | Wert |
|---|---|
| Framework preset | Astro |
| Root directory | `frontend` |
| Build command | `npm run build` |
| Build output | `dist` |

Mit Backend: Django wie oben auf dem VPS betreiben, in Pages die Variable `PUBLIC_API_URL=https://api.example.de` setzen und im Backend `CORS_ALLOWED_ORIGINS=https://<projekt>.pages.dev` eintragen. Die Authentifizierung läuft über den Header `X-Edit-Key`, ohne Cookies.

## API (Auszug)

| Methode | Pfad | |
|---|---|---|
| POST | `/api/projects` | Wohnung anlegen, liefert `edit_key` einmalig |
| GET / PATCH / DELETE | `/api/projects/{id}` | lesen, Plan speichern (`base_revision` gegen Überschreiben), alles löschen |
| POST | `/api/projects/{id}/media` | Fotos und Videos (multipart, Feld `files`) |
| POST | `/api/projects/{id}/analyze` | KI-Analyse einreihen, Hinweise: Fliesengröße, Raumhöhe, Notizen |
| GET | `/api/jobs/{id}` | Status, Stufe, Tokens, Hinweise der KI |
| PUT / DELETE | `/api/projects/{id}/furniture/{key}` | Möbelstück speichern oder löschen |
| GET | `/api/demo` | Demo-Wohnung |

## Grenzen

- Der KI-Entwurf ist ein **Entwurf**. Topologie (welche Räume, welche Türen) trifft Claude meist gut, Maße liegen ohne Referenz oft 10–30 % daneben. Darum gibt es das Maßstab-Werkzeug und die Liste „Bitte nachmessen“.
- Die Demo-Wohnung ist von Hand nachgearbeitet (Fliesenraster und Fotogrammetrie aus dem Video), Genauigkeit etwa ±5 cm.
- Datenschutz: Bilder gehen zur Auswertung an Anthropic. Das Formular fragt vorher nach Zustimmung, Ortsdaten werden entfernt. Projekt und Dateien lassen sich per API löschen.
- Ein Docker-Image wurde in der Entwicklungsumgebung nicht gebaut (kein Zugriff auf Docker Hub); Backend und Frontend laufen ohne Docker getestet.

## Wie das Projekt entstanden ist

Entwickelt mit Claude als KI-Pair-Programmer. Ausgangspunkt war ein Prototyp für eine echte Dachgeschosswohnung in Göttingen: Fotos und ein Handyvideo, aus denen über das 50-cm-Fliesenraster und eine Fotogrammetrie-Rekonstruktion (COLMAP) Maße gewonnen wurden. Daraus wurde dieses allgemeine Werkzeug mit eigener Geometrie-Engine, API und KI-Schritt.

## Lizenz

MIT
