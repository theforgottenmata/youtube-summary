# Personal Knowledge Engine – prototyp

Co prototyp umí:
- **Import historie z Google Takeout:** nahraješ export a v knihovně máš zhlédnutá videa s datem, zatím bez AI analýzy.
- **Analýza videa:** u vybraného videa (nebo vloženého odkazu) model vrátí segmenty s časem; výsledek se ověří a uloží.
- **Hledání:** poznatek najdeš i později a otevřeš video přesně v daném místě.

Prototyp běží lokálně pro jednoho uživatele, bez přihlášení. Proto server ve výchozím stavu naslouchá jen na `127.0.0.1`.

| Část | Co to je |
|---|---|
| `server/` | Node 22 + TypeScript (bez build kroku), API, import, validace, PGlite (vestavěný PostgreSQL) |
| `web/` | Angular 22: standalone komponenty, signals, OnPush, light/dark podle systému |
| `docs/ARCHITECTURE.md` | Rozhodnutí a cesta k MVP (Supabase, pgvector) |
| `docs/STATUS.md` | Co funguje, co zbývá ověřit |

## Spuštění

Požadavky: Node `^22.22.3`, `^24.15` nebo `>=26` (požadavek Angularu 22).

```bash
cd server && npm install && cp .env.example .env
```

Do `server/.env` doplň `GEMINI_API_KEY`. Bez klíče fungují knihovna a hledání, nový import ne.

```bash
cd web && npm install && npm run build
```

```bash
cd server && npm start
```

Aplikace pak běží na http://127.0.0.1:3000. Data jsou v `server/data/pglite` a přežijí restart.

Vývoj klienta s hot reloadem: nech běžet server a v `web/` spusť `npm start` (http://localhost:4200, `/api` se přesměruje na port 3000).

## Import historie sledování

V aplikaci: Knihovna → „Import historie z Google Takeout“ → vyber soubor. Postup, jak export získat, je přímo v aplikaci. Aplikace přečte výchozí HTML export (`historie-sledování.html`) i JSON.

Z příkazové řádky (server přitom nesmí běžet, PGlite pracuje s daty jen v jednom procesu):

```bash
cd server && npm run import-history -- "/cesta/historie-sledování.html"
```

Opakovaný import stejného souboru nic nezdvojí.

## Ověření uložených výsledků Gemini

Stejná validace jako při importu, nic se neukládá:

```bash
cd server && npm run validate-result -- /cesta/gemini-api-vysledek.json /cesta/gemini-batch-vysledek.json
```

Uložení již existujícího výsledku do knihovny bez nového volání modelu. Nevalidní výsledek se uloží jako neúspěšný běh s důvodem:

```bash
cd server && npm run import-result -- --url https://www.youtube.com/watch?v=KoTG-0_smTE --file /cesta/gemini-api-vysledek.json --duration-ms 32000
```

## Testy

```bash
cd server && npm test && npm run typecheck
```

Fixtures v `server/test/fixtures/*.synthetic.json` jsou **syntetické**. Tvarem odpovídají popsaným výsledkům a mají stejné počty tokenů, ale text segmentů je vymyšlený a ID videa je `TESTVIDEO01`.
