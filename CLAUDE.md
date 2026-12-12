# CLAUDE.md

Personal Knowledge Engine: z historie YouTube dělá knihovnu, témata, doporučení a znalosti (Gemini). Komunikace s uživatelem česky, texty v aplikaci česky.

Než začneš, přečti `docs/STATUS.md` (směr, co funguje, co zbývá ověřit) a podle potřeby `docs/ARCHITECTURE.md`. Důvody změn jsou v `git log`.

## Zásady

- **Aplikace je obecná.** Uživatel je jen první klient. Žádné jeho cíle, témata, kanály, jména ani data v kódu, promptech, testech ani dokumentaci. Názvy témat a vše odvozené vzniká z dat.
- **Klíče jen v `server/.env`** (`GEMINI_API_KEY`, Google OAuth). Nikdy v klientském kódu, logech, odpovědích API, testech ani Gitu. O klíč nežádej v chatu a nevypisuj ho.
- **Historie sledování je citlivá.** Soubory z Takeoutu a obsah databáze nevypisuj celé; když je potřeba je zkoumat, jen souhrny a počty.
- **Náklady.** Každé placené volání Gemini jde přes `GeminiClient.generate()` (`server/src/gemini/client.ts`), kde ho hlídá denní rozpočet a eviduje spotřeba. Nové placené funkce stavěj tak, aby šly přes něj a ukládaly `usageMetadata`. Analýza se ve výchozím stavu nespouští sama. Batch API mimo výchozí cestu.
- **Ceník a ceny nejsou v kódu** – jen z prostředí (`PRICE_*_USD_PER_M`, `USD_CZK`).
- Před odstraňováním dat nebo změnou schématu mysli na existující databázi uživatele: migrace jen přidávají (`server/src/db/migrations/NNN_*.sql`, další číslo v řadě), nikdy nepřepisuj starou.

## Stack

- `server/`: Node 24, TypeScript spouštěný přímo (type stripping, bez buildu), `node:test`, PGlite (Postgres ve WASM) s pgvector a unaccent. HTTP bez frameworku v `src/http/app.ts`.
- `web/`: Angular (standalone komponenty, signals, OnPush). Server servíruje build z `web/dist/web/browser`.
- `extension/`: rozšíření pro Chrome (Manifest V3), mluví se serverem na `127.0.0.1:3000`.

## Příkazy

```bash
cd server && npm test            # všechny testy
cd server && npm run typecheck
cd web && npm run build          # nutné, aby server ukazoval nový web
cd server && npm start           # http://127.0.0.1:3000
```

Vývoj webu s hot reloadem: běžící server + `cd web && npm start` (port 4200).

## Databáze

- Data v `server/data/pglite`, zálohy v `server/data/backups` (server zálohuje sám jednou denně).
- **PGlite unese jen jeden proces.** CLI nad databází (`npm run backup`, `restore`, `import-history`, `embeddings`…) pouštěj jen při zastaveném serveru; jinak skončí chybou zámku. Za běhu ověřuj stav přes HTTP API serveru.
- Restart serveru dělá uživatel – po změně serveru nebo webu mu řekni, že je potřeba.

## Testy a změny

- Ke každé změně chování test v `server/test/` (Gemini a YouTube se v testech nevolají, používají se falešné klienty).
- Po změně: `npm test` + `npm run typecheck` v `server/`, `npm run build` ve `web/`.
- Aktualizuj `README.md` (nastavení, proměnné prostředí) a `docs/STATUS.md` (počet testů, co je ověřené), když se mění.
