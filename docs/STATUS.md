# Stav prototypu

Stav k 10. 12. 2026.

## Směr (dohodnuto 10. 12. 2026)

Produkt pro lidi, kteří se hodně učí z YouTube; zatím ho používá jen autor. Jádro je trojice **novost → opakování → vyzkoušej** nad osobní historií a stránka **Dnes**: ke každému zhlédnutému videu levný přínos (z popisu, u témat učení z řeči), večer výběr videí k plné analýze (snímek po vteřině). Automatická analýza je ve výchozím stavu vypnutá. **v1 = jen Mac** (rozšíření prohlížeče); mobil přijde později. Feed, Objevuj, mapa a „Najdi mi video“ zůstávají, ale nerozvíjí se.

## Skutečná data (Mac uživatele)

- Knihovna: 7 508 videí, 8 003 zhlédnutí (20. 4. – 9. 12. 2026) ze skutečného HTML exportu Takeout (`watch-history.html`, import 4. 12.), 20 analyzovaných videí, 20 zápisků.
- `YOUTUBE_API_KEY` je nastavený: detaily (popis, štítky, kategorie) staženy u 7 225 videí, feed má položky.
- Skutečné volání Gemini z aplikace funguje (3. 12. 2026): video Lattice `KoTG-0_smTE` → 7 segmentů, 23 s, 94 111 tokenů.

## Funguje (ověřeno)

Server: 176 automatických testů (`npm test`) a typová kontrola (`npm run typecheck`).

Denní rozpočet na Gemini (`GEMINI_DAILY_BUDGET_TOKENS`, výchozí 2 mil. tokenů) a automatické zálohy databáze (`server/data/backups`, 7 posledních) – v testech ověřené, první záloha na skutečných datech 123 MB (databáze 312 MB), jde načíst.

Záznam používání (Útrata a používání) – sbírá data od 12. 12. 2026 pro týden používání (bod 1 níže).

| Oblast | Jak ověřeno |
|---|---|
| Rozpoznání YouTube ID z watch/youtu.be/shorts/embed/live, odmítnutí cizích domén | unit test |
| Validace segmentů: počet 5–8, povinná pole, celá nezáporná čísla, začátek < konec, pořadí, nepřekrývání, prázdné `segments` = chyba | unit test |
| Parser odpovědi: `generateContent`, dávka (2 varianty zanoření), vytažený `{segments, usageMetadata}`; `MAX_TOKENS`, blokace, nevalidní JSON | unit test |
| Syntetický výsledek přímého volání (8 segmentů) projde; dávka s `{"segments":[]}` neprojde s `SEGMENTS_EMPTY` (uloží se stav, spotřeba i surová odpověď) | test, `validate-result`, `import-result` |
| Uložení: YouTube ID, URL, segmenty, model, `modelVersion`, verze zadání, doba běhu, stav, `usageMetadata` | integrační test |
| Deduplikace podle YouTube ID, jeden běh při souběžném importu, opakování po chybě | integrační test |
| Data přežijí restart; nedoběhlé běhy → `INTERRUPTED` | integrační test (souborová DB) |
| Ruční oprava zachová původní hodnoty modelu; odkaz se odvodí z opraveného času; neplatná oprava (překryv) se odmítne | integrační + HTTP test |
| Hloubka analýzy: ručně spuštěné video (tlačítko, odkaz, výběr na Dnes, Doplnit znalosti) snímek po vteřině, automatické podle `ANALYSIS_FPS` | unit + integrační test |
| Klíč jen v hlavičce, ne v URL ani v chybové hlášce | unit test |
| Import historie z Takeout (HTML i JSON): zhlédnutí s časem, název a autor, přeskočení reklam, odstraněných videí a jiných aktivit; opakovaný import nic nezdvojí | unit + integrační test; skutečný HTML export (4. 12.) |
| 20 000 záznamů historie se uloží zhruba za 1,2 s, výpis knihovny s 5 000 videi za ~50 ms | integrační test |
| Knihovna: filtry, hledání v názvu a autorovi bez diakritiky, stránkování, souhrn | integrační + HTTP test |
| Připojení účtu Google: PKCE, šifrované tokeny, export → import, navazující export, jednorázový přístup, odvolaný přístup, odpojení; automatická analýza jen při `AUTO_ANALYZE_DAILY_LIMIT` > 0 (výchozí 0) | integrační testy proti napodobenině Google |
| Živé hlášení z rozšíření: po prahu uložení do knihovny a historie; bez automatické analýzy hláška „analýzu vybereš večer na stránce Dnes“ | Playwright s rozšířením (4. 12.) + integrační testy |
| Hledání podle významu: hybrid fulltext + embeddingy, práh 0,66, podobná videa, záloha na fulltext | integrační testy + kalibrace na skutečném modelu |
| Zámek databáze: druhý proces se odmítne, opuštěný zámek se převezme | test + ruční kontrola |
| Zápisek k videu (shrnutí, myšlenky, vyzkoušej, fakta, pojmy, časy); dopočet ke starším analýzám | integrační + HTTP testy; 20 skutečných zápisků (konkrétní, s čísly) |
| Zeptej se knihovny: max. 12 číslovaných zdrojů, odpověď s [n], vymyšlené citace pryč | integrační testy |
| Feed „Pro tebe“, Najdi mi video, Objevuj | integrační + HTTP testy (napodobenina YouTube API a Gemini) + Playwright |
| Přehled: témata z celé historie, vývoj, podtémata, mapa, znalostní karta s citacemi; ruční učení/zábava přežije přepočet | integrační + HTTP testy; skutečná historie (~7 200 videí) |
| **Novost segmentů** (nové / rozšiřuje / už znáš + odkaz, odkud to znáš) jen proti dřív viděným videím; embeddingy samotných poznatků | integrační testy; měření na 20 skutečných videích (viz níže) |
| **Dnes:** zhlédnutá videa za 24 h / 3 dny / týden, téma a počet rozborů, souhrn novosti, výběr k plné analýze; bez hudby (YouTube Music, kategorie Music, koncerty/covery/remixy podle názvu) | HTTP testy; skutečná data (týden: 69 videí, 22 hudebních vyřazeno, žádné omylem); Playwright (desktop, mobil) |
| **Připomeň si:** 0–4 otázky na zápisek od modelu (záloha z pojmů), Leitner 1/3/7/16/35 dní, max. 5 za 12 h, odkaz na čas ve videu | integrační + HTTP testy; 6 skutečných zápisků (otázky na principy, cover písně bez otázek); po restartu 71 otázek z 20 zápisků |
| **Vyzkoušej:** body ze zápisků (max. 2 z videa), zkusím → po 7 dnech „Zkusil jsi to?“ → výsledek | integrační + HTTP testy; Playwright |
| **Cíle:** seznam videí k cíli s 👍/👎 (učení podle hodnocení, 👍 i do feedu), „Najít další videa“, váha (zajímá mě / chci víc / priorita), přidání z videa s návrhem názvu, krok k cíli na Dnes (3–15 min, pustit / jiné / dnes ne), pokrok za týden, dohledání videí k cíli | integrační testy; skutečný feed (3 cíle → správné kroky k AI novinkám, AI nástrojům i tréninku prstů); Playwright |
| **Náhled před puštěním** (shrnutí, body s časy, pojmy z řeči videa; na kliknutí, uloží se; dlouhá videa po potvrzení) | integrační + HTTP testy; skutečné video (9 min, 11 s); Playwright |
| **Věta z popisu** (dávka 15 videí, nevymýšlí se) a **věta z řeči** (témata učení s prázdným popisem, 3–45 min, max. 10 za 24 h) | integrační testy; skutečná data po restartu (týden: 16 z popisu, 6 z řeči) |

## Měření na skutečných datech (10. 12. 2026)

- **Novost:** embedding celého segmentu (název videa + obraz) dával i nesouvisejícím segmentům podobnost ≥ 0,69, nepoužitelné. Embedding samotného poznatku: stejné tvrzení jinými slovy 0,90–0,93 (4 ručně psané páry), stejné téma s jinými fakty 0,73–0,81, jiné téma 0,60–0,73. Prahy: už znáš ≥ 0,86, rozšiřuje ≥ 0,74.
- **Věta z popisu:** 47 videí ≈ 13,9 tis. tokenů (~300 na video), 27 s. Popis vzdělávacích videí bývá prázdný (odkazy, kurzy).
- **Věta z řeči** (snímek za 50 s, nízké rozlišení): ~2 tis. tokenů za minutu videa, skoro celé zvuk; asi třetina úsporné analýzy (0,2 fps). U návodů blízko plné analýzy, u výkladových videí obecnější.
- **Otázky na opakování:** 2–3 tis. tokenů na zápisek.

## Zbývá ověřit

1. **Používání po dobu týdne** (hlavní otázka teď): otevírá uživatel Dnes večer, jsou otázky užitečné, sedí štítky novosti, kolik reálně stojí přínos z řeči (`video_takeaways.usage_metadata`, `analysis_runs.usage_metadata`).
2. **Práh „už znáš“ (0,86)** na skutečném opakování znalosti: v knihovně zatím žádné není (nejvyšší pár 0,81).
3. **Návrat „Zkusil jsi to?“ a propsání výsledku do znalostní karty** se skutečným během (testy pokrývají stav akce, ne sestavení karty se zkušenostmi).
4. **Kvalita malých témat Přehledu:** videa se přilepí k nesouvisejícím tématům (opice → „Svět zvířat“ jako učení, Duna v IMAX → „Kutilství a 3D tisk“). Na druhu tématu závisí, co se shrnuje z řeči; „Svět zvířat“ uživatel přepnul na zábavu.
5. **Fakturované částky** vs. přepočet z ceníku (u všech úrovní: popis, řeč, otázky, analýza).
6. **Rozšíření na skutečném YouTube** dlouhodobě: selektory (`ytd-watch-metadata`, `ad-showing`) se mohou měnit; Safari (převod přes Xcode).
7. **Data Portability API se skutečným účtem** (předpoklad pro mobil): dostupnost v ČR, doba exportu, obsah ZIPu, `accessType` po volbě 30/180 dní, chování po 7 dnech v režimu Testing.
8. **Konce segmentů a věrnost popisů obrazu** přehráním; přesnost časů (1 video: začátky o 1–11 s později).
9. **Batch API:** pilot na více videích, než se zapne (jeden pokus vrátil prázdné `segments`).
10. **Přístup zvenku přes Tailscale Funnel** se skutečnou adresou (přihlášení, cookie `Secure`, rozšíření 0.10 s HTTPS serverem); ověřeno jen lokálně s heslem.
11. Původní přílohy `gemini-api-vysledek.json` / `gemini-batch-vysledek.json` a `work/gemini-request.json` nebyly k dispozici; fixtures jsou syntetické a prompt napsaný znovu podle popisu.

## Mimo rozsah (vědomě)

- **Mobil:** zachycení sledování z mobilní aplikace YouTube (jen Data Portability API se zpožděním ~24 h), doručení přínosu do telefonu (notifikace). Plánováno jako v2.
- **Onboarding pro cizí uživatele:** více uživatelů (přihlášení heslem pro jednoho uživatele zvenku už je, viz README), Supabase s RLS, nasazení mimo localhost, ověření aplikace u Google (dnes ruční nastavení Google Cloud Console). Schéma odděluje sdílená a osobní data (`user_id`).
- Přepočet tokenů na cenu v aplikaci (ceník nemá být natvrdo v kódu; ukládá se `usageMetadata`).
- Mazání videí z knihovny, export dat, retence.
- Testy Angular komponent (UI ověřené Playwrightem mimo repozitář).
- Research z úvodního zadání (konkurence, podmínky YouTube/Gemini pro komerční provoz) – Phase 0 před verzí pro cizí uživatele.
