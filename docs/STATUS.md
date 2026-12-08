# Stav prototypu

Stav k 4. 12. 2026.

## Funguje (ověřeno)

Server: 106 automatických testů (`npm test`) a typová kontrola (`npm run typecheck`).

**Skutečné volání Gemini z aplikace funguje** (3. 12. 2026, na Macu uživatele): video Lattice `KoTG-0_smTE` → 7 segmentů, 23 s, 94 111 tokenů, validace prošla a výsledek se uložil.

| Oblast | Jak ověřeno |
|---|---|
| Rozpoznání YouTube ID z watch/youtu.be/shorts/embed/live, odmítnutí cizích domén | unit test |
| Validace segmentů: počet 5–8, povinná pole, celá nezáporná čísla, začátek < konec, pořadí, nepřekrývání, prázdné `segments` = chyba | unit test |
| Parser odpovědi: `generateContent`, dávka (2 varianty zanoření), vytažený `{segments, usageMetadata}`; `MAX_TOKENS`, blokace, nevalidní JSON | unit test |
| Syntetický výsledek přímého volání (8 segmentů) projde | test, `validate-result`, `import-result` |
| Syntetický výsledek dávky (`JOB_STATE_SUCCEEDED`, `{"segments":[]}`) neprojde s `SEGMENTS_EMPTY`; uloží se stav, spotřeba i surová odpověď | test, `validate-result`, `import-result` |
| Uložení: YouTube ID, URL, segmenty, model, `modelVersion`, verze zadání, doba běhu, stav, `usageMetadata` | integrační test |
| Deduplikace podle YouTube ID, jeden běh při souběžném importu, opakování po chybě | integrační test |
| Data přežijí restart; nedoběhlé běhy → `INTERRUPTED` | integrační test (souborová DB) |
| Ruční oprava zachová původní hodnoty modelu; odkaz se odvodí z opraveného času; neplatná oprava (překryv) se odmítne | integrační + HTTP test |
| Fulltext bez diakritiky a s prefixy, jen v knihovně daného uživatele | integrační test |
| Klíč jen v hlavičce, ne v URL ani v chybové hlášce | unit test |
| Import historie z Takeout: zhlédnutí s časem, název a autor z exportu, přeskočení reklam, odstraněných videí a jiných aktivit; HTML export se odmítne s radou | unit + integrační test |
| Opakovaný import historie nic nezdvojí; nepřepíše název, který už video má; historie je osobní | integrační test |
| 20 000 záznamů historie se uloží zhruba za 1,2 s, výpis knihovny s 5 000 videi za ~50 ms (PGlite, kontejner) | integrační test |
| Knihovna: filtry podle stavu analýzy, hledání v názvu a autorovi bez diakritiky, stránkování, souhrn | integrační + HTTP test |
| Analýza videa z historie tlačítkem; existující analýza se znovu použije | integrační + HTTP test |
| UI: nahrání historie (1 208 záznamů) → souhrn → filtry → hledání → „Načíst další“ → detail se zhlédnutími → „Analyzovat“ → hotovo; opakovaný import ukáže duplicity; mobil + tmavý režim | Playwright proti napodobenině Gemini API |
| UI: vložení odkazu → „Analyzuje se“ → „Hotovo“ → detail → oprava → hledání → odkaz `&t=Ns`; chybový běh s `SEGMENTS_EMPTY`; mobil + tmavý režim, bez chyb v konzoli | Playwright proti lokální napodobenině Gemini API |
| Připojení účtu Google: PKCE, šifrované tokeny, export → import → automatická analýza jen videí zhlédnutých po připojení, denní limit, navazující export, jednorázový přístup, odvolaný přístup, omezení počtu exportů, odpojení | integrační testy proti napodobenině Google |
| UI panel „Účet YouTube“ a přesměrování na souhlas Google (`302` se správným rozsahem a PKCE) | ruční kontrola v kontejneru |
| Živá analýza: rozšíření v Chromiu na napodobené stránce YouTube → po prahu hlášení → analýza (napodobenina Gemini) → popup „Analýza hotová · 8 segmentů“; limit, duplicity, odmítnutí cizího obsahu | Playwright s načteným rozšířením + integrační testy |
| Hledání podle významu: embeddingy se doplní samy po analýze i opravě, hybridní řazení, štítek „podobný význam“, podobná videa, záloha na fulltext; tvar požadavku Gemini embeddings | integrační testy (falešný embedder) + Playwright proti napodobenině |
| Zámek databáze: druhý proces se odmítne se srozumitelnou hláškou, zámek se po ukončení uvolní, opuštěný se převezme | test + ruční kontrola |
| Zápisek k videu (shrnutí, myšlenky, „vyzkoušej“, fakta, pojmy, časy): vzniká v rámci analýzy; ke starším analýzám se jednou dopočítá ze segmentů textovým voláním; časy za koncem videa se zahodí | integrační + HTTP testy (napodobenina Gemini) + Playwright (vzhled) |
| Zeptej se knihovny: hybridní hledání → max. 12 číslovaných zdrojů → odpověď s [n], pokrytí, neshody; vymyšlené citace se odstraní; bez zdrojů se model nevolá; historie otázek | integrační testy (napodobenina Gemini) + Playwright (vzhled) |
| Feed: nová videa oblíbených kanálů (UC… i @handle), bez Shorts/starých/viděných, kontrola max. 1× za 6 h, řazení a důvody, 👍/👎 a skrytí kanálu mění pořadí, dokoukávání z rozšíření mění oblíbenost kanálu; Najdi mi video (plán, filtr délky, výběr s důvodem, neplatné indexy pryč, kvóta) | integrační + HTTP testy (napodobenina YouTube API a Gemini) + Playwright (vzhled, mobil, tmavý režim) |
| Přehled: témata z celé historie, podíl, měsíční časová osa, vývoj (nové/roste/stálé/slábne/spí); znalostní karta ze zápisků s citacemi, nepočítá se beze změny, denní limit, ruční obnovení, přenos při přepočtu; přiřazení nově analyzovaných videí; doplnění znalostí (max. 5) | integrační + HTTP testy (napodobenina Gemini) + Playwright (vzhled, mobil, tmavý režim) |
| Objevuj: embeddingy názvů celé historie, témata (váha, aktuálnost), pojmenování přes Gemini se zálohou, sloučení duplicit, doporučení bez viděných/Shorts/přenosů, důvod, kvóta, zamítnutí přetrvá obnovení, analýza doporučení | integrační testy + Playwright proti napodobenině Gemini a YouTube API (desktop, mobil, tmavý režim) |

## Zbývá ověřit

1. **Skutečné přílohy** `gemini-api-vysledek.json` a `gemini-batch-vysledek.json` nebyly v pracovním prostředí. Fixtures jsou syntetické a jejich tvar je odvozený z popisu. Ověření:
   ```bash
   cd server && npm run validate-result -- gemini-api-vysledek.json gemini-batch-vysledek.json
   ```
   Očekávání: první `VALIDNÍ: 8 segmentů`, druhý `SEGMENTS_EMPTY`, exit code 1. Pokud vyjde `UNKNOWN_SHAPE`, je potřeba doplnit tvar do `server/src/gemini/response.ts`.
2. **Import skutečného exportu z Takeout.** Formát je převzatý z komunitních popisů, ne z oficiální specifikace. Ověřit: název souboru a složek v české lokalizaci, předponu titulku v češtině (odhadem „Zhlédnuto“), jak vypadají reklamy, Shorts a YouTube Music. Popisky kroků v Takeout jsou ověřené ze screenshotu (4. 12. 2026). Fixture `takeout-watch-history.synthetic.json` je syntetická.
3. **Zadání (prompt) vs. ověřený `work/gemini-request.json`.** Soubor nebyl k dispozici, prompt a schéma jsou napsané znovu podle popisu. Porovnej je a při změně zvyš `PROMPT_VERSION`.
4. **oEmbed** (název, autor): youtube.com byl z prostředí nedostupný. Selhání import nezastaví.
5. **Konce segmentů a věrnost popisů obrazu** jsme nezávisle neověřili přehráním. UI to uvádí pod segmenty.
6. **Fakturované částky** vs. přepočet z ceníku.
7. **Batch API:** pilot na více videích, než se zapne.
8. **Rozšíření na skutečném YouTube.** Selektory názvu a kanálu (`ytd-watch-metadata`) a třída reklamy `ad-showing` se mohou měnit; při chybě se použije název z titulku stránky. Ověřit i Safari (vyžaduje převod přes Xcode).
9. **Embeddingy se skutečným klíčem:** název modelu (`npm run embeddings -- --check`), model ověřen (768 rozměrů, kalibrace prahu 0,66 na 4 dotazech); zbývá kvalita na skutečné knihovně.
10. **Objevuj na skutečné historii:** kvalita témat (počet, pojmenování), doporučení z YouTube Data API se skutečným klíčem, rychlost prvního doplnění embeddingů ~7 500 názvů a limity API.
11. **Zápisky a odpovědi se skutečným modelem:** kvalita a konkrétnost zápisků (čísla, postupy), přesnost časů, zda odpověď drží jen zdroje a správně cituje; cena dopočtu zápisků ke starším analýzám (textové volání, odhadem ~2–4 tis. tokenů na video).
12. **Feed se skutečným klíčem YouTube:** chybí `YOUTUBE_API_KEY`. Ověřit playlist nahraných videí (UU…), `forHandle`, kvalitu pořadí a výběru „Najdi mi video“, hlášení dokoukávání z rozšíření 0.2.0 na skutečném YouTube.
13. **Přehled na skutečné historii:** kvalita a počet dlouhodobých témat (k až 24), doba přepočtu nad ~7 000 videi, kvalita znalostních karet a mezer.
14. **Data Portability API se skutečným účtem.** Ověřit: dostupnost pro účet v ČR, jak dlouho trvá export, přesný obsah ZIPu (názvy souborů, JSON vs. HTML, zda obsahuje i vyhledávání), `accessType` po volbě 30/180 dní a chování po 7 dnech v režimu Testing.

## Mimo rozsah tohoto kroku (vědomě)

- Přihlášení a více uživatelů. Schéma je na to připravené (`library_items.user_id`), RLS přijde se Supabase.
- Embeddingy, sémantické a hybridní vyhledávání, grounded odpovědi (AI Memory). Teď je jen fulltext.
- Automatická synchronizace historie (Data Portability API), HTML formát Takeout, klasifikace, adaptivní hloubka, hromadná analýza, graf, dashboard, doporučování.
- Přepočet tokenů na cenu. Ukládá se `usageMetadata`; ceník nemá být natvrdo v kódu.
- Mazání videí z knihovny, export dat, retence.
- Testy Angular komponent. UI je ověřené jen e2e skriptem mimo repozitář.
- Research z úvodního zadání (konkurence, Google Data Portability API, Takeout, podmínky YouTube/Gemini pro komerční provoz). V tomto kroku se neprováděl; patří do Phase 0 před dalším rozšiřováním.
