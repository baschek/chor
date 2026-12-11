# Chor

Übe-App für Jonathans Abichor. Er singt Bass und driftet beim Singen gern in andere Stimmen ab. Die App läuft im Browser (installierbare PWA),
spielt über geschlossene Kopfhörer die anderen Stimmen, hört über das Mikrofon seine Stimme und zeigt, ob er seine Stimme hält oder in eine
andere rutscht („Du singst gerade Tenor“). Lieder und Fortschritt synchronisiert sie mit TESS auf dem Raspberry Pi.

Stack: Vite, React, TypeScript, vite-plugin-pwa, Web Audio, [pitchy](https://github.com/ianprime0509/pitchy) (McLeod-Tonhöhenerkennung), IndexedDB (`idb`), Vitest.
Wie die anderen TESS-Apps (Werkstatt, Gym) ist sie eine reine statische Seite ohne eigenen Server.

## Urheberrecht

Das Repo ist öffentlich. **Hier liegt kein echtes Lied.** Der Demo-Modus nutzt eine selbst geschriebene vierstimmige Übung
(16 Takte Kadenz-Ostinato in C-Dur, SATB, `src/data/demo.ts`). Echte Lieder (Noten, Arrangements) liegen nur auf dem Pi und in der
lokalen Offline-Kopie (IndexedDB) im Browser; der GitHub-Pages-Build enthält sie nie.

## Start

```bash
npm install
npm run dev          # http://localhost:5173/chor/ (Demo-Modus, solange keine TESS-Adresse eingetragen ist)
npm test             # Vitest
npm run lint         # ESLint
npm run build        # nach dist/ (inkl. Service Worker und Manifest), Base-Pfad /chor/
npm run preview      # gebaute Version auf http://localhost:4173/chor/
```

Node 20 oder neuer. Mikrofon und Service Worker brauchen `https://` oder `http://localhost`.

### Demo-Modus

Ist weder `VITE_TESS_URL` gesetzt noch in den Einstellungen eine Adresse eingetragen, läuft ein `MockBackend` (`src/data/mock.ts`), der den
TESS-Server nach dem Chor-Vertrag simuliert (rev, Konflikte, Tombstones, 410, idempotente Ops). Er liefert die Übung und einen Beispiel-Übeplan.
Der „Server“ lebt im localStorage, die Kopie in IndexedDB; „Demo zurücksetzen“ in den Einstellungen löscht alles. Das Mikrofon funktioniert im Demo-Modus genauso.

## Kopplung mit TESS

Der Vertrag steht im TESS-Repo (`docs/chor-sync-protocol.md`, Transport/Auth wie `docs/werkstatt-sync-protocol.md`): `/chor/v1/*`, Header `X-Chor-*`.

Auf dem Pi:

```bash
./tessctl chor-pair               # Einmalcode für ein Gerät (signierte Anfragen, mehrere Geräte möglich)
./tessctl chor-devices            # gekoppelte Geräte; ./tessctl chor-revoke <id>
./tessctl chor-passkey-code       # Einmalcode, um einen Passkey einzurichten
./tessctl chor-passkeys           # ./tessctl chor-passkey-revoke <id>
```

In `TESS_CHOR_WEB_ORIGINS` (kommagetrennt) muss die Herkunft der App stehen, sonst gibt es kein CORS und keine Passkeys:
`https://baschek.github.io` (Standard) und für die Entwicklung `http://localhost:5173`. `TESS_CHOR_WEB_RP_ID` ist standardmäßig `baschek.github.io`
(für Passkeys aus der Entwicklung `localhost`).

In der App: Einstellungen → Verbindung → TESS-Adresse eintragen (HTTPS, Tailscale-Funnel, `*.ts.net`) → Code eingeben → „Gerät koppeln“
(nicht exportierbarer ECDSA-Schlüssel in IndexedDB) oder „Passkey einrichten“ und danach „Mit Passkey anmelden“ (Sitzungs-Token nur in `sessionStorage`).
Alternativ die Adresse beim Bauen fest einbauen: `VITE_TESS_URL=https://…ts.net npm run build`.

Die App funktioniert offline: Lieder und Sitzungen liegen in IndexedDB, Änderungen gehen in eine Outbox. Synchronisiert wird beim Start, nach jeder
Sitzung, bei „wieder online“ und per Klick auf den Status oben rechts. Status: *verbunden*, *offline*, *nicht angemeldet*.

## Bedienung

1. **Lieder**: Übepläne von Claude stehen oben (Schwerpunkt-Takte, Stufe, Ziel-Tempo; „Üben“ übernimmt sie). Pro Lied: Prüfstatus (`entwurf`/`geprueft`),
   Prüfbericht, „MusicXML herunterladen“ (zum Kontrollieren in MuseScore), eigene Stimme wählen (wird zu TESS geschickt), Lied löschen.
2. **Üben**: Abschnitt (Ganzes Lied, Studierbuchstaben, freie Takte, Schleife), Stufe 1–6, Tempo (40–100 % und absolute bpm), Metronom
   (aus / alle Viertel / nur 2 und 4), 1 Takt Einzählen, Fassung/Ablauf, eigene Aufnahme als Begleitung, Mixer je Stimme (Lautstärke, Mute, Solo, Panorama), Rückmeldung (`live`, `traffic_light`, `summary_only`).
3. **Verlauf**: Übezeit pro Woche, Tempo, Trefferquote je Abschnitt, Sitzungen (löschbar).
4. **Einstellungen**: Verbindung, Mikrofon/Latenz, Farbschema (hell/dunkel/System).

Tasten (im Üben): `Leertaste` Start/Stopp (auch wenn ein Knopf den Fokus hat; Knöpfe löst dann `Enter` aus), `←` `→` voriger/nächster Abschnitt, `1`–`6` Stufe.
Beim ersten Mikrofonstart kommt der Hinweis auf geschlossene Kopfhörer.

### Stufen

| Stufe | Mix |
|---|---|
| 1 | eigene Stimme laut, andere leise (−12 dB) |
| 2 | alle gleich |
| 3 | eigene Stimme sehr leise (−15 dB), andere normal (−6 dB) |
| 4 | eigene Stimme aus |
| 5 | eigene aus, Melodiestimme +6 dB |
| 6 | eigene aus, Melodiestimme und nächste Stimme (kleinster Abstand der mittleren Tonhöhe) +6 dB |

Die Melodiestimme ist die mit `"melody": true` im Lied; fehlt das Flag, fragt die App einmal (bei Stufe 5/6) und merkt sich die Antwort lokal je Lied.

### Ampel

grün = richtiger Ton (±50 Cent), gelb = richtige Tonklasse in falscher Oktave, rot = falscher Ton, grau = nicht gesungen.
Eine Sitzung wird nur gespeichert, wenn tatsächlich Töne erkannt wurden (Mikrofon an, mindestens 3 s).

## Entscheidungen

- **Tonhöhe: `AnalyserNode` im `requestAnimationFrame`-Takt statt AudioWorklet.** Kein zusätzliches Worklet-Skript unter der strengen CSP und im Service-Worker-Cache,
  `pitchy` läuft auf dem Hauptthread; Fenster 2048 Samples (≈ 43 ms bei 48 kHz, gut 3 Perioden bei 70 Hz), ≈ 60 Auswertungen pro Sekunde, Klarheits-Schwelle 0,9,
  Bereich je Stimmlage (Bass 70–350 Hz), 5-Frame-Median gegen Oktavsprünge. Nachteil: Bei verdecktem Tab drosselt der Browser rAF; geübt wird im sichtbaren Fenster.
- **Mikrofon** ohne Echo-Unterdrückung, Rauschfilter und Auto-Pegel; das Signal geht nicht zum Ausgang (keine Rückkopplung).
- **Latenz**: Zeitstempel der Frames = Fenstermitte − gemeldete Ein-/Ausgabelatenz − manueller Regler (Einstellungen, −300…+500 ms). „Latenz messen“ spielt vier Klicks
  und misst, wann das Mikrofon sie hört (geht nur, wenn der Klick das Mikrofon erreicht, z. B. über Lautsprecher).
- **Synth-Klänge** selbst gebaut (`src/audio/timbres.ts`), keine Samples/CDNs: eine `PeriodicWave` je Stimme; Sopran weich mit Vibrato, Alt dreieckig, Tenor hohl
  (ungerade Obertöne), Bass obertonreich, damit er auch auf kleinen Lautsprechern klar erkennbar bleibt. Tone.js wird nicht gebraucht (Lookahead-Scheduler in `src/audio/player.ts`).
- **Wiederholungen und Ablauf** (`src/music/flow.ts`, rein und getestet): Aus `structure` (repeat-start/-end, volta, segno, coda, to-coda, ds-al-coda, fine) wird die Spielfolge
  (Liste gedruckter Takte) berechnet. Wiederholung ohne Anfangszeichen geht zum Liedanfang, mehrere Klammern werden unterstützt. Ist die Struktur unstimmig, läuft das Lied
  linear, und die Liedprüfung zeigt eine Warnung. Player, Notenband, Mikrofon-Bewertung und Auswertung arbeiten auf der Spielfolge (virtuelle Zeit: Folgetakt k beginnt bei k·Takt).
  Pro Lied gibt es eine „Fassung“ (nur lokal, IndexedDB): Takte weglassen, eigener Ablauf wie „10-30, 39-61“, optional „Pausen der eigenen Stimme kürzen“.
- **Notenansicht** (`src/notation/`, `src/ui/NotationView.tsx`): eigener Canvas-Renderer mit SMuFL-Glyphen (Bravura), alle Stimmen mit Schlüssel, Vorzeichen, Taktstrichen, Taktzahlen,
  Bindebögen und Pausen; geschrieben wird Tenor (`treble_8`) eine Oktave höher als klingend; fehlt eine Tonart im Lied, wird sie aus den Tönen geschätzt. Eigene Stimme groß und getönt,
  die anderen leise; das Band läuft an einem festen Lesekopf vorbei, es werden nur sichtbare Takte gezeichnet. Treffer, Oktave, Abdriften und nicht gesungen zeigen Farbe und Form.
  Bekannte Grenzen: Fähnchen statt Balken, keine Warnvorzeichen nach Taktwechsel.
- **Aufnahme vom Pi** (`song.data.audio`, Vertrag v2): wird mit dem Gerätetoken von `GET /chor/v1/songs/<id>/audio` geladen, gegen die sha256 geprüft und in IndexedDB (Speicher `audio`,
  Schlüssel sha256) zwischengespeichert; danach läuft sie offline. Die `timemap` ordnet jedem Takt der notierten Spielfolge die Startzeit in der Datei zu (`src/audio/timemap.ts`): Übungsbereiche
  und Fassungen springen an die richtige Stelle, das Tempo kommt aus der Aufnahme, Takte ohne Eintrag bleiben stumm und der Synthesizer spielt sie. Im Übungstempo wird gedehnt (WSOLA, Tonhöhe bleibt).
  `transpose` (Aufnahme klingt so viele Halbtöne höher als die Noten) gleicht die Tonhöhe an; der Schalter „Originaltonart“ lässt die Aufnahme unverändert und schiebt Synthesizer und Auswertung.
  „Takt 1 antippen“ und die lokale Datei (mp3/m4a/wav, nur in diesem Browser, nie synchronisiert) bleiben nur Ausweichlösung. Tempowechsel mitten im Lauf ändern bis zum nächsten Start die Tonhöhe.
  Mit Kopfhörern üben, sonst hört das Mikrofon die Aufnahme mit (oder „Echo unterdrücken“ einschalten).
- **Klavier aus Akkorden** (`src/music/chords.ts`, `piano.ts`): ohne Aufnahme begleitet ein abklingender Klavierklang aus den Akkordsymbolen (Bass tief, Akkord in der Mitte, ruhiges Muster), eigene Lautstärke.
- **Liedtext** (`src/notation/lyrics.ts`): Silben unter der eigenen Stimme (Trennstriche, Melisma-Linie), bei Wiederholungen die Strophe des Durchgangs; auch in Liedprüfung und Auswertung.
  Das Demo-Lied hat einen selbst erfundenen Text.
- **Gesungene Linie**: Klarheit ab 0,75 mit Hysterese (hält bis 0,6), Lücken bis 150 ms überbrückt, zeitproportional abgetastet statt Treppen, Oktavfehler tiefer Stimmen werden korrigiert.
  Die Sitzung sendet `trace` (Tonverlauf, höchstens 15 000 Werte), `seq_times` und `seq_bars` an den Pi.
- **Lesansicht**: „Zeile“ (etwa vier Takte stehen, ein Cursor läuft, dann wird umgeblättert, die nächste Zeile ist schon sichtbar) oder „Laufband“ (fester Lesekopf); „Automatisch“ nimmt die Zeile ab Tempo 120.
- **Schriften** selbst ausgeliefert (`@fontsource`): Archivo, Martian Mono und Bravura, alle SIL OFL, Lizenztexte in `public/licenses/`. Vite bettet keine Schriften ein
  (`assetsInlineLimit: 0`), weil die CSP kein `data:` erlaubt.
- **Zeitachse**: Positionen in Viertelnoten; `beat`/`dur` des Vertrags sind schon Viertel. Bindungen (`tie`) werden stimmenweise zusammengefasst, `kind: clap` wird ein Klick und nicht bewertet.
  Fermaten werden wie im Vertrag ignoriert.
- **Drift-Erkennung** (`src/scoring/drift.ts`, rein): Pro gesungener Note wird die Tonklasse (oktavgefaltet, ±50 Cent) mit allen Stimmen verglichen. Passt sie zu genau einer fremden
  und nicht zur eigenen Stimme, zählt das für diese Stimme; gleiche Tonklasse in eigener und fremder oder in mehreren fremden Stimmen ist nicht eindeutig und zählt nicht.
  Drift zu V gilt, wenn im Fenster (2 Takte) V mindestens 3 Treffer hat, mindestens doppelt so viele wie die eigene Stimme, und die aktuelle Note nicht zur eigenen passt.
  Meldung nur im Modus `live`. Eine Oktave daneben ist gelb, keine Drift.
- **Rückmeldung**: Bewertet wird immer; angezeigt wird je Modus (`live`: Linie, Ampel, Meldung · `traffic_light`: nur Ampel · `summary_only`: nichts bis zum Ende).
- **Sitzungsdokument** nach Vertrag (`runs`, Zähler, `drift`, `per_bar`); Segmente je Durchlauf/Tempowechsel werden getrennt bewertet, `tempo_bpm` ist das höchste benutzte.
- **Aufbau wie Werkstatt**: CSP-Plugin in `vite.config.ts` (nur `'self'` und `https://*.ts.net`, keine externen Skripte/Samples/Schriften, Systemschrift), Token nur in
  `sessionStorage`, Geräteschlüssel nicht exportierbar in IndexedDB, Sync-Motor mit Outbox, Konflikt-Hinweisen, `410 resync_required` → Snapshot. Unbekannte Felder der Dokumente bleiben beim Ändern erhalten.

## Aufbau

```
src/data/      Typen nach Vertrag, IndexedDB-Kopie + Outbox (repo.ts), Sync-Motor, HttpBackend (Signatur, Passkey), MockBackend, Demo-Übung
src/music/     Zeitachse (Takte/Beats → Sekunden, Bindungen, Abschnitte), Stufen-Mix
src/audio/     Player (Web Audio, Mixer, Metronom, Schleife), Klänge, Mikrofon + pitchy
src/scoring/   Tonhöhen-Aufbereitung, Notenbewertung, Drift-Erkennung, Auswertung/Sitzung, Fortschritt (alles rein)
src/session/   Übe-Steuerung (verbindet Player, Mikrofon, Auswertung, Sitzung)
src/notation/  Notenlayout (Tonhöhe, Schlüssel, Vorzeichen), SMuFL-Glyphen, Canvas-Renderer
src/ui/        Bildschirme, Notenansicht (Canvas), Einstellungen
tests/         Vitest (Zeitachse, Bindungen, Stufen, Bewertung, Drift, Sync-Motor, Signatur, Player-Ereignisse, Fortschritt)
```

## GitHub Pages

`.github/workflows/pages.yml` baut bei jedem Push auf `main` (Lint, Tests, Build mit `npm ci --ignore-scripts`) und veröffentlicht `dist/` unter
`https://baschek.github.io/chor/` (Base-Pfad `/chor/`). Einmalig einrichten: Repository → Settings → Pages → Source „GitHub Actions“.
Die TESS-Adresse wird in der App eingetragen (Einstellungen); im Pages-Build ist keine Adresse fest eingebaut.
