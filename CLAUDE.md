# Hinweise für Claude

## Git
- Commit-Nachrichten und PR-Beschreibungen ohne `Co-Authored-By:`-Zeile, ohne `Claude-Session:`-Zeile und ohne „Generated with Claude Code“-Hinweis (Wunsch von Jonathan).
- Commits auf Deutsch.

## Subagenten
- Subagenten nur mit dem Modell Sonnet starten, nie Opus (Wunsch von Jonathan).

## Urheberrecht
- Das Repo ist öffentlich: **keine echten Lieder** (Noten, Arrangements, Transkriptionen) im Repo, in Tests oder im Build. Demo und Tests nutzen nur die selbst geschriebene Übung `src/data/demo.ts`. Echte Lieder liegen nur auf dem Pi (TESS) und in der lokalen Offline-Kopie im Browser.

## Entwicklung
- Vertrag mit dem Server: `docs/chor-sync-protocol.md` im TESS-Repo (nicht hier kopieren). Vor jedem Commit: `npm run lint && npm test && npm run build`.
