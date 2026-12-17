# Architektura prototypu a rozhodnutí

Značení: **[fakt]** = ověřeno (testem nebo uvedeným měřením), **[předpoklad]** = technický předpoklad, **[hypotéza]** = produktová hypotéza, **[doporučení]**, **[otevřené]**.

## Tok importu

```
POST /api/imports {url}
  → parseYouTubeId (watch, youtu.be, shorts, embed, live)
  → videos: upsert podle youtube_id (jedno video = jeden záznam pro všechny)
  → library_items: video do knihovny uživatele
  → existuje úspěšný běh se stejným modelem a verzí zadání?  → vrať ho (outcome: reused)
  → běží už jiný běh?                                        → vrať ho (outcome: in_progress)
  → analysis_runs: nový běh (queued) → 202
        ↓ na pozadí ve stejném procesu
     running → Gemini generateContent (YouTube URL ve fileData.fileUri)
     → extractModelOutput (generateContent | dávka | vytažený záznam)
     → validateSegmentsPayload
     → succeeded: segmenty + videos.current_analysis_run_id (v jedné transakci)
       failed: kód chyby, validační problémy, surová odpověď, usageMetadata
```

UI se každé 2 s ptá na stav, dokud běh nedoběhne.

## Tok importu historie

```
Takeout JSON (POST /api/history-imports nebo CLI import-history)
  → parseTakeoutText: pole záznamů; přeskočí reklamy (details „…Ads“), odstraněná videa (bez titleUrl)
    a aktivity, které nejsou video; odstraní předponu „Watched “ z titulku
  → jedna transakce:
     videos          upsert podle youtube_id, název/autor jen tam, kde zatím chybí
     library_items   video do knihovny (added_at = první zhlédnutí)
     watch_events    jedno zhlédnutí = (uživatel, video, čas); stejný čas = duplicita
     history_imports souhrn importu (počty nových, duplicitních a přeskočených)
```

Z importu Takeout se nic neanalyzuje automaticky. Analýzu spouští uživatel u konkrétního videa (`POST /api/videos/:id/analyze`). Důvod jsou náklady (viz níže): u stovek videí měsíčně by automatická video analýza stála desítky USD.

## Živé hlášení z prohlížeče

Google historii sledování živě nevydává (Data Portability API jen exporty s odstupem – výchozí 3 h, `SYNC_EXPORT_HOURS`; YouTube Data API historii nevrací). Živá analýza proto jde přes rozšíření prohlížeče (`extension/`, Manifest V3):

```
content.js na youtube.com: měří skutečné přehrávání (ne reklama, ne pauza), po prahu jednou
  → background.js: POST /api/live/watch {url, title, channelName, channelUrl, watchedAt}
  → LiveWatchService: video + knihovna + zhlédnutí (opakované hlášení do 3 h nic nezdvojí)
     hotová/běžící analýza → vrátí ji (nic nestojí); jinak v rámci denního limitu analyze(trigger 'live')
  → background.js se každých 5 s ptá na GET /api/videos/:id a ikonka ukáže ✓
```

- `live` a `auto` běhy sdílí denní limit (`trigger <> 'manual'`).
- Pozdější import (Data Portability / Takeout) nepřidá zhlédnutí, které už bylo nahlášené živě do ±3 h.
- Endpoint vyžaduje `content-type: application/json`, takže ho cizí web kvůli CORS preflightu (server žádné CORS hlavičky neposílá) nezavolá. Rozšíření má oprávnění jen pro `127.0.0.1` a `localhost`.

## Připojení účtu a automatická analýza nových videí

```
GET /api/google/connect → Google OAuth (Desktop klient, PKCE, access_type=offline)
GET /api/google/callback → tokeny zašifrované (AES-256-GCM) do google_connections,
                           analyze_from = okamžik prvního připojení (opětovné připojení ho nemění)
plánovač (každých SYNC_INTERVAL_MINUTES, výchozí 10) → GoogleSyncService.sync:
  bez rozpracovaného exportu a po next_sync_at → portabilityArchive:initiate
      (resource myactivity.youtube, startTime = konec minulého exportu) → portability_jobs
  rozpracovaný export → portabilityArchiveState; COMPLETE → stáhnout ZIP → JSON/HTML záznamy
      → parseTakeoutWatchHistory → importWatchHistory(source 'portability') → next_sync_at +SYNC_EXPORT_HOURS (výchozí 3 h; RESOURCE_EXHAUSTED/429 → +24 h)
  vždy na konci: kandidáti = zhlédnuto ≥ analyze_from, bez YouTube Music, nikdy neanalyzováno
      → analyze(trigger 'auto') do AUTO_ANALYZE_DAILY_LIMIT za posledních 24 h
```

- Neúspěšná automatická analýza se počítá do limitu a sama se neopakuje (náklady). Uživatel ji může spustit tlačítkem.
- `invalid_grant` / 401 → stav `needs_reconnect`; `RESOURCE_EXHAUSTED` → další pokus za 24 h; jiné chyby → za 1 h.
- Jednorázový přístup (`ACCESS_TYPE_ONE_TIME`): historie se načte jednou, pak `needs_reconnect` s výzvou zvolit 30/180 dní.
- API: tvar volání ověřený z discovery dokumentu (revize 20261204), ne proti skutečnému účtu.

## Zápisky a otázky

- Zápisek je součást strukturovaného výstupu analýzy (`PROMPT_VERSION = segments-v2`, pole `note`); ukládá se do `video_notes` (1:1 k běhu analýzy). Neplatný zápisek analýzu neshodí, jen se neuloží.
- Starší běhy (v1) se znovu nepouštějí: znovupoužití běhu ignoruje verzi zadání. `NotesService` dopočítá zápisek z uložených (i opravených) segmentů textovým voláním (`note-from-segments-v1`).
- `POST /api/ask`: `SearchService` (hybridní) → max. 12 segmentů jako číslované zdroje → `generateContent` se schématem `{answer, coverage, disagreements}`. Zdroje jsou v zadání označené jako data, ne pokyny; citace mimo rozsah se odstraní. Bez zdrojů se model nevolá. Uloženo v `asks` (`GET /api/ask` = historie).

## Feed „Pro tebe“

- Kandidáti (`FeedService.refresh`): kanály z historie (2 roky, poločas 90 dní, × dokoukávání) → top 40 → `playlistItems` (UC… → UU…, 1 jednotka), @handle → `channels?forHandle` (1 jednotka, uloženo v `feed_channels`) → `videos` (detaily) + hledání pro vzdělávací témata (`feed_topic_queries`: dotazy navrhne Gemini jednou na téma, téma max. jednou denně, dotaz po týdnu; 2–4 `search` na obnovu podle poměru, videa do 3 let a ≥ 1 000 zhlédnutí) + doporučení z Objevuj. Ukládá `feed_items` s embeddingem textu (název, kanál, popis). Úklid: videa kanálů 60 dní po vydání, ostatní 60 dní ve feedu.
- Skóre (`scoring.ts`): 0,45 zájem (přebytek podobnosti k tématu nad podobností k průměrnému sledování, plná shoda při +0,12; jinak by široké „sběrné“ téma bylo podobné všemu) + 0,25 kanál + 0,15 čerstvost (poločas 14 dní) + 0,15 kvalita + 👍/👎 (podobnost k ohodnoceným). 👍/👎 stejně (přebytek, nebo podobnost > 0,85). Výběr: max. 2 na kanál, bez kopií od jiných kanálů, poměr videí z témat druhu `learn` podle `feed_settings.learn_share` (výchozí ⅓; po n položkách aspoň ⌊podíl·n⌋ vzdělávacích a ⌊(1−podíl)·n⌋ ostatních, 1 = jen vzdělávací, 0 = žádná) (`overview_topics.kind`, rozděleno Gemini, uživatel může přepnout – `kind_manual` a `topic_kind_choices` se po přepočtu přenesou na téma s podobností centroidu ≥ 0,85; vlastní cíle `learning_goals` jsou vzdělávací témata s embeddingem názvu, váha 0,8, hledají se napřed; aktuální témata Objevuj dědí druh nejbližšího dlouhodobého).
- Dokoukávání: rozšíření posílá `POST /api/live/progress` (viděné sekundy bez reklam a pauz, délka) → `watch_progress`.
- Najdi mi video: Gemini plán (dotazy, délka) → `search` (100 jednotek/dotaz) + feed → embeddingy → 0,65 shoda s přáním + 0,35 osobní skóre → top 12 → Gemini výběr 3–5 s důvodem → `intent_searches`; vybraná videa se uloží do feedu kvůli 👍/👎.

## Přehled (dlouhodobá témata a znalostní karty)

- Podtémata (`subtopics.ts`): téma s ≥ 30 videi → vážené sférické k-means uvnitř (k = √(n/12), 2–6), skupiny pod 4 videa se rozpustí, pojmenování jedním voláním Gemini (záloha klíčová slova), stejné názvy se sloučí. `overview_subtopics` + `overview_topic_videos.subtopic_id`.
- Mapa (`/map`): `GET /api/overview` vrací `links` (`topicLinks`: každé téma ke 2 nejpodobnějším středům, druhá vazba jen nad mediánem všech dvojic, síla 0–1). Rozložení počítá klient (silový model + rozstrčení obdélníků uzel+popisek, deterministicky).
- Stránka tématu: `GET /api/overview/topics/:id/videos?subtopic=&offset=&limit=` (zhlédnutá videa), `GET …/recommendations?subtopic=` (`FeedService.forTopic`: položky feedu, `topicFit` = přebytek podobnosti nad průměrem jako u zájmu, ≥ 0,25; pořadí 0,7 shoda + 0,3 skóre), `POST …/recommendations/search` (jedno `search` přes `feed_topic_queries`, nejvýš jednou za hodinu na štítek).

- Embedding videa (`video_embeddings`): název + kanál + `video_details.summary` (kategorie, max. 12 štítků, prvních ~400 znaků vyčištěného popisu; `discover/video-details.ts`). Detaily stahuje `VideoDetailsFetcher` přes `videos.list` (50 ID = 1 jednotka) v rámci `EmbeddingIndexer.runOnce` před embeddingy videí, nejsledovanější první; nedostupné video má `available = false` a znovu se nezkouší. Chyba YouTube (kvóta) embeddingy nezastaví, video se zakóduje jen z názvu a po pozdějším doplnění detailu se díky změně `content_hash` přepočítá.
- `OverviewService.rebuild`: celá historie (embeddingy videí) → vážené sférické k-means nad max. 4 000 nejsledovanějšími videi (k = √(n/10), 4–24), pak přiřazení všech videí → pojmenování (`GeminiTopicLabeler`) → sloučení stejných názvů → témata s podílem ≥ 1 % a ≥ 5 videi, max. 20. Ukládá `overview_profiles`, `overview_topics` (měsíční počty, kanály, vývoj) a `overview_topic_videos`.
- Vývoj (`topicTrend`): poslední 3 měsíce proti průměrnému čtvrtletí předchozích 12 měsíců; roste = počet ×1,5 a zároveň podíl na sledování ×1,2 (když se celkově sleduje víc, neroste všechno); slábne = počet pod polovinu nebo 4 měsíce nic; nové = začátek v posledních 90 dnech; spí = rok nic.
- Analyzovaná videa mimo historii a videa analyzovaná po přepočtu se k tématu přiřadí podle podobnosti (≥ 0,6).
- Karta (`knowledge_cards`): max. 25 zápisků tématu jako číslované podklady + názvy neanalyzovaných videí (pro mezery) → `generateContent` se schématem. Otisk zápisků (`notes_hash`) určuje, zda je karta zastaralá; automaticky nejvýš 1× denně. Při přepočtu témat se karta přenese na téma s podobností středů ≥ 0,85.
- Plánovač: každých 10 min `refreshIfStale` (přepočet po 7 dnech a nových zhlédnutích, jinak jen karty); po nové analýze se karty naplánují.

## Objevuj (profil zájmů a doporučení)

```
názvy + kanály všech videí v knihovně → video_embeddings (stejný embedder jako segmenty)
profil: zhlédnutá videa za posledních 30 dní (málo → 90 dní → vše; bez YouTube Music),
  váha = (1 + ln(1 + počet zhlédnutí)) × (0,1 + 0,9 × 0,5^(stáří/14 dní))
  → max. 3 000 nejvýznamnějších → vážené sférické k-means (k = √(n/8), 3–14, deterministické)
  → shluky ≥ 2 % váhy a ≥ 3 videa, max. 10 → 15 nejbližších názvů → Gemini: český název + 2 dotazy
    (záloha bez modelu: nejčastější slova) → stejně pojmenovaná témata se sloučí
doporučení: dotazy → YouTube search.list (25 výsledků, 100 jednotek) → bez videí v knihovně
  a dřív zamítnutých/otevřených → videos.list (délka, zhlédnutí; 1 jednotka/50 videí)
  → bez Shorts (< 3 min), přenosů a > 4 h → embedding názvu + popisu
  → skóre = kosinus se středem tématu + log10(zhlédnutí)/100 → 6 na téma, max. 2 od kanálu
  → důvod = nejpodobnější zhlédnuté video tématu
```

- Profil se obnovuje sám po nových zhlédnutích (nejdřív po 6 h, ~8 000 z 10 000 jednotek kvóty denně), jinak jednou denně, nebo tlačítkem; nový profil nahradí starý. Doporučení ve stavu `new` se při obnovení nahradí, zamítnutá a otevřená zůstávají, aby se nevracela.
- Názvy videí jdou do Gemini jako data s pokynem ignorovat instrukce v nich; výstup prochází schématem.
- Shlukování 3 000 × 768 trvá ~0,2 s (kontejner).
- Embeddingy názvů: dávky po 100 s pauzou 2,1 s (pod minutovým limitem API); při 429 čekání 65 s a nový pokus (max. 5×). První naplnění 3 000 názvů za pár sekund narazilo na limit.

## Rozhodnutí

### 1. Výchozí cesta je přímé `generateContent`, ne Batch API
**[fakt]** V jednom pokusu dávka skončila úspěšně, ale vrátila `{"segments":[]}`. Přímé volání vrátilo 8 validních segmentů za 32 s.
**[doporučení]** Batch zařadit až po pilotu na více videích. Parser stav dávky už umí přečíst. Prázdný výsledek dávky import zastaví (`SEGMENTS_EMPTY`), takže dávka nemůže tiše uložit nic.

### 2. Validace rozhoduje o uložení, ne stav poskytovatele
Kontroluje se počet segmentů 5–8, povinná pole, celočíselné nezáporné časy, `start_s < end_s`, pořadí a nepřekrývání. Mezery mezi segmenty jsou povolené. Ověřuje se i tvar odpovědi: `finishReason` jiný než `STOP`, zablokovaný prompt, nevalidní JSON a neznámý tvar. Chyba se uloží k běhu včetně surové odpovědi a spotřeby tokenů, protože tokeny se zaplatí i při neúspěchu.

### 3. Výstup modelu se po uložení nemění, opravy jsou zvlášť
`segments` drží přesně to, co vrátil model. `segment_corrections` drží jen změněná pole a view `segments_effective` je spojí. UI ukazuje původní hodnoty a umí opravu vrátit. Odkaz `…&t=Ns` se vždy odvozuje z platného času.

### 4. Idempotence, obnova a jeden proces

PGlite neumí víc procesů nad stejnými daty (souběh 4. 12. 2026 poškodil databázi). `openDatabase` proto drží zámek `<data>.lock` s PID; druhý živý proces se odmítne, zámek mrtvého procesu se převezme.

- Unikátní `videos.youtube_id`, takže stejné video nevznikne dvakrát.
- Částečný unikátní index na `analysis_runs(video_id) where status in ('queued','running')`, takže dva souběžné importy založí jeden běh **[fakt: test]**.
- Znovupoužití analýzy podle `(model, prompt_version)`. Při změně zadání zvyš `PROMPT_VERSION`.
- Po restartu serveru se nedoběhlé běhy označí `INTERRUPTED` a jdou zopakovat.

### 5. PGlite teď, Supabase později
**[fakt]** PGlite je skutečný PostgreSQL ve WASM s daty v lokální složce. Funguje s `unaccent` a fulltextem. Schéma v `server/src/db/migrations/` je čisté SQL pro PostgreSQL.
**[doporučení]** Při přechodu na Supabase se migrace přenesou téměř beze změny. Je potřeba:
- `user_id` v `library_items`, `watch_events` a `history_imports` → `uuid references auth.users`, přidat RLS politiku `user_id = auth.uid()`,
- tabulky s globálními daty (`videos`, `analysis_runs`, `segments`) zpřístupnit klientovi jen přes server nebo přes RLS `exists (select 1 from library_items …)`,
- `segment_corrections` později rozdělit na osobní a globální opravy. Teď jsou globální, což v režimu jednoho uživatele nevadí, ale ve více uživatelích by jeden přepsal data druhému.

### 6. Oddělení sdílených a osobních dat už v prototypu
Globální jsou `videos`, `analysis_runs`, `segments` a `segment_corrections`. Osobní jsou `library_items`, `watch_events` a `history_imports`; knihovna i vyhledávání se filtrují přes uživatele. Cizí uživatel video nevidí a nenajde **[fakt: test]**.

### 7. Vyhledávání: hybrid fulltext + embeddingy

Aktuální stav (nahrazuje původní plán níže): embeddingy segmentů (`segment_embeddings`, pgvector v PGlite, HNSW, kosinová vzdálenost, 768 rozměrů, `RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY`) se počítají na pozadí z textu „název videa + téma + poznatek + obraz“ (platné hodnoty včetně opravy; změna textu → `content_hash` → přepočet). Dotaz jde paralelně do fulltextu i do vektorového hledání a výsledky se sloučí přes Reciprocal Rank Fusion (k = 60); čistě významové výsledky pod podobností 0,66 se zahodí. Podobná videa = průměr embeddingů segmentů videa → nejbližší segmenty jiných videí → nejlepší segment na video. Práh 0,66 je z kalibrace na gemini-embedding-001 (související dotazy 0,68–0,74, nesouvisející 0,52–0,64); doladit na větší knihovně.

Původní plán:
Teď Postgres FTS: konfigurace `simple`, bez diakritiky, každé slovo se hledá jako prefix a váhy jsou topic > insight > obraz a název. Vstup se před sestavením `tsquery` zredukuje na písmena a číslice.
**[omezení]** Nenajde synonyma, jiný jazyk ani parafrázi („síla prstů“ ≠ „finger strength“). To je hlavní mezera vůči cíli AI Memory.
**[doporučení]** Další krok: `pgvector`, embedding pro každý segment (topic + insight + obraz), hybridní řazení (RRF z FTS a vektorů) a teprve potom grounded odpověď z nalezených segmentů.

### 7b. Detekce novosti

`GET /api/videos/:id/novelty`: ke každému segmentu nejbližší segment z videí s dřívějším `library_items.added_at` (lateral join, přesné hledání), podobnost poznatků z `segment_insight_embeddings` (jen text poznatku). `classifySegment` (`search/novelty.ts`): ≥ 0,86 už znáš, ≥ 0,74 rozšiřuje, jinak nové; souhrn videa = (nové + ½ rozšiřující) / segmenty, ≥ 0,7 většina nová, ≥ 0,3 část.
**[fakt, 10. 12. 2026]** Embedding celého segmentu (název videa + téma + poznatek + obraz) se pro novost nehodí: na skutečné knihovně (20 videí) měly i nesouvisející segmenty podobnost ≥ 0,69 a obecná „Shrnutí a závěr“ se párovala mezi sebou. Jen poznatek: stejné tvrzení jinými slovy 0,90–0,93 (4 ručně psané páry), stejné téma s jinými fakty 0,73–0,81, jiné téma 0,60–0,73.
**[otevřené]** Práh „už znáš“ není ověřený na skutečném opakování (v knihovně zatím žádné není).

### 7c. Učební smyčka (opakování a vyzkoušej)

- Otázky jsou sdílené k zápisku (`recall_question_sets`, `recall_questions`, jako segmenty), stav opakování je osobní (`recall_cards`: Leitnerovy přihrádky 1/3/7/16/35 dní, chybná odpověď → přihrádka 0, po poslední vyřazeno; první opakování 12 h po zápisku; max. 5 za 12 h). `LearnService.generateMissing` běží na pozadí po startu, po novém zápisku a při `GET /api/learn`; jedno textové volání na zápisek se schématem `{questions}`, nečitelný výstup nebo chybějící model → záloha z pojmů; prázdný výsledek se uloží, aby se video znovu neposílalo.
- `action_items` (osobní): body `actions` ze zápisku podle pozice, stavy open → planned → done/skipped; návrat 7 dní po „zkusím“. Výsledky (`done` s textem) dostane znalostní karta tématu jako „co uživatel vyzkoušel“ a jsou součástí otisku karty (bez nich se otisk nemění, karty se nepřepočítají).
- **[fakt, 10. 12. 2026]** 6 skutečných zápisků: otázky na principy a „proč“, ceny a názvy vynechané, cover písně 0 otázek; 2–3 tis. tokenů na zápisek.

Výběr otázek (prosinec 2026): splatné otázky se řadí podle priority videa – oblíbené (3), téma učení (2), bez tématu (1), zábava (0, jen když nic jiného) – a videa se střídají (`row_number() over (partition by video)`), aby posezení nebylo o jednom videu. „Neopakovat“ vyřadí otázku nebo všechny otázky videa (`retired`, `dismissed_at`, migrace 028) a nepočítá se do limitu posezení. Zadání `recall-v2`: 0–3 krátké konkrétní otázky, bez vágních „jaký vliv…“ a bez výkonů/příběhu; platí pro nové zápisky.
**[fakt, 15. 12. 2026]** Před úpravou: z 5 otázek posezení 4 z jednoho videa (lezecký přelez), 92 splatných.

### 7d. Přínos z popisu

`TakeawayService` (`video_takeaways`, sdílené k videu): videa zhlédnutá v okně stránky Dnes bez hudby a s načteným popisem → dávky po 15 → jedno textové volání `{items: [{index, takeaway}]}`; prázdná věta = popis nic neříká (uloží se `text = null`, nevymýšlí se). Spouští se na pozadí při `GET /api/today` (předtím `VideoDetailsFetcher.runOnce` pro nově zhlédnutá videa); znovu jen při změně názvu/popisu (`input_hash`) nebo verze zadání. Nečitelný výstup se uloží bez vět, aby se dávka neplatila při každém otevření.
**[fakt, 10. 12. 2026]** 47 videí za týden: ~13,9 tis. tokenů celkem, 27 s; věta u 14 (přísné zadání bez upoutávek), u volnějšího zadání 22, ale s upoutávkami. Vzdělávací videa mají často prázdný popis (odkazy, kurzy), takže pro ně levná úroveň z popisu nestačí.
Druhá fáze, **z řeči** (`takeaways/speech.ts`): video z tématu učení (nejbližší téma posledního Přehledu má `kind = 'learn'`), věta z popisu prázdná, bez analýzy, 3 min až `AUTO_ANALYZE_MAX_MINUTES` (délka z `video_details.duration_s`, jinak z `watch_progress`), max. `SPEECH_DAILY_LIMIT` za 24 h → `generateContent` s YouTube URL, `fps 0,02` a `mediaResolution LOW` → `{takeaway, points[3]}` přepíše řádek z popisu (`source = 'speech'`, `points`, `usage_metadata`). Chyba 429/5xx/síť → příště; jiná chyba poskytovatele (video nejde zpracovat) → uloží se bez věty, aby se neplatilo znovu.
**[fakt, 10. 12. 2026]** ~2 tis. tokenů za minutu videa, skoro celé zvuk (9 min 18,7 tis., 13 min 26,3 tis., 19 min 39,1 tis., 8 min 17,1 tis., 11 min 22,8 tis.); asi třetina úsporné analýzy (0,2 fps). Kvalita: u návodů blízko plné analýzy, u výkladových videí obecnější.
`video_details.duration_s`, `published_at` a `view_count` se ukládají při stahování detailů (stránka Dnes ukazuje zhlédnutí a stáří videa); u videí zhlédnutých za posledních 30 dní se jednou dotáhne (0 = YouTube délku neuvedl, neopakuje se).

`cleanDescription` nechává matematické a měnové znaky („9b+“, „$25“); dřív je mazal a model pak psal „9b“.

### 7e. Cíle a krok k cíli

`learning_goals` rozšířené o `weight` (1–3), `source_video_id` a `query_embedding`. Zájem cíle ve feedu (`scoring.ts`, `TasteTopic.query`) i výběr kroku se měří podobností videa k **názvu cíle jako dotazu** (`embedQuery`, RETRIEVAL_QUERY), ne přebytkem nad průměrem: krátký název jako dokument se od ostatních textů skoro neliší. `goalMatch`: 0,64 = nic, 0,74 = plná shoda; krok od 0,68. Váha v zájmu 0,6 / 0,8 / 1. Cíl z videa: embedding (dokument) = normalizovaný součet názvu a `video_embeddings` videa; název navrhne model (záloha název videa).
Videa k cíli (`rankForGoal`): shoda s cílem jako dotazem ≥ 0,68 **nebo** blízkost k 👍 videu cíle ≥ 0,6 (`closeness`: přebytek nad průměrem sledování, ≥ 0,85 vždy); blízko 👎 (≥ 0,8) vypadne; pořadí `goalMatch + 0,7 × 👍 − 👎 + 0,3 × skóre`. Hodnocení v `goal_video_feedback` i s embeddingem a názvem (přežije úklid feedu); 👍 zároveň `liked` ve feedu. Po 2./5./10. 👍 se smažou dotazy k cíli a `#searchTopic` je navrhne znovu s 👍 názvy jako příklady.
Krok (`FeedService.goals`): aktivní položky feedu 3–15 min, nezhlédnuté, ne puštěné ani přeskočené u cíle (`goal_step_events`), každé video jen k jednomu cíli; řazení `goalMatch + 0,3 × skóre`. Bez kroku → `#searchTopic` na pozadí (hodinový limit). Pokrok = puštěné kroky za 7 dní a z nich zhlédnuté (`watch_events` po puštění).
**[fakt, 10. 12. 2026]** Skutečný feed: název jako dotaz – odpovídající videa 0,72–0,79, nesouvisející 0,57–0,60 (medián); jako dokument přebytek nad průměrem ~0 (AI cíle bez kroku i bez vlivu na feed).

### 7f. Náhled před puštěním

`PreviewService` (`video_previews`, podle YouTube ID, sdílené): na kliknutí `generateContent` s YouTube URL, `fps 0,02`, `mediaResolution LOW` → `{summary, points[4–7] s časy, terms[0–5]}`; uloží se, další otevření nic nestojí; souběžná kliknutí sdílí jedno volání; nad 45 min jen s `confirm`; nečitelný výstup se neuloží (jde zkusit znovu). Metadata videa z feedu, jinak z knihovny.
**[fakt, 10. 12. 2026]** „10 Use Cases for AI Agents“ (9 min): 11 s, 5 bodů s časy, 4 pojmy, věcně správně.
v2 (`preview-v2`): navíc `main_start_s` a `skips` (intro/sponsor/offtopic/outro/filler); `cleanSkips` zahodí neplatné, sloučí překryvy a když by se přeskočilo > 50 % videa, nepřeskočí nic; začátek podstaty za půlkou videa = 0, uvnitř přeskakované části = její konec. Klient `SkipPlayer` (YouTube IFrame API) začne v `mainStartS` a každých 400 ms skočí za přeskakovanou část. Náhledy kroků se připravují dopředu (`prefetch` z odpovědí `/api/goals*`, `trigger = 'auto'`, strop `PREVIEW_AUTO_DAILY`). Náhledy v1 se při otevření vytvoří znovu.
**[fakt]** „7 AI Terms You Need to Know“ (11 min): podstata od 0:26, přeskočit úvod 0:00–0:26 a pozvánku na konferenci 9:30–11:03 (~9 min obsahu).
Přímo na YouTube (rozšíření 0.5): `content.js` si přes background načte uložený náhled (`GET /api/previews/:id`, nic nestojí; content script sám na localhost nemůže kvůli CORS stránky YouTube) a nad `<video>` každých 300 ms přeskočí části bez obsahu – každou jednou (návrat k ní nebo „Vrátit“ ji pustí), ne během reklamy (`ad-showing`); úseky kreslí žlutě na `.ytp-progress-bar`. Boční panel (`sidepanel.html`, Side Panel API) bere stav z `GET /api/youtube/:youtubeId` (analýza, přínos, zápisek, novost) a náhledu; klik na čas posílá `seek` do záložky, „Připravit přehled“ je `POST /api/previews/:id`. Aktuální video panel zjišťuje zprávou content scriptu (`current`, `video-changed`), takže nepotřebuje oprávnění `tabs`.
Cíle z panelu: `POST /api/youtube/:youtubeId/goals/:goalId` (`rateYoutubeForGoal`) zapíše do `goal_video_feedback` stejně jako 👍 na stránce Cíle; obsah videa (embedding) vezme z feedu, jinak z knihovny, jinak z embeddingu názvu. `GET /api/youtube/:id` vrací i `goals` s hodnocením videa.
Už zaznělo: content script posílá čas přehrávání (`time`, nejvýš 1× za s, ne během reklamy); panel z uložených dat (`segments` z analýzy v `/api/youtube/:id`, jinak body náhledu, jinak body přínosu z řeči) ukáže, co má start ≤ čas. Bez nich pokus s lokálním shrnutím: titulky třemi cestami – interní `POST /youtubei/v1/get_transcript` s `getTranscriptEndpoint.params` z HTML videa (to, co volá panel přepisu YouTube), `captionTracks` → `&fmt=json3` (bez tokenu YouTube vrací prázdno – **[fakt, 15. 12. 2026]** na skutečném YouTube selhala tato i původní cesta panelem), panel „Zobrazit přepis“ (`ytd-transcript-segment-renderer` i `transcript-segment-view-model`, čas z textu segmentu); chyba vypíše důvod každé cesty a `Summarizer` (Chrome built-in AI, `key-points`, `short`) každých 90 s přehrávání nad textem od posledního shrnutí (max 10 tis. znaků). Výstup česky, když `availability` dovolí, jinak anglicky a lokální `Translator` (en→cs, spuštěný hned na kliknutí kvůli stažení balíčku) přeloží každý řádek se zachovanými odrážkami. **[fakt, 15. 12. 2026]** Chrome na Macu uživatele Summarizer má (model se stahoval), čeština v něm `unavailable`. Neověřeno na skutečném YouTube ani se skutečným Gemini Nano.

### 7h. Oblíbené a vlastní poznámky

Osobní data (`favorites`, `personal_notes` s volitelným `start_s`; migrace 027). `PersonalService` podle YouTube ID: video přidá do knihovny bez analýzy (`ImportService.ensureInLibrary`, název z oEmbed na pozadí). `POST /api/youtube/:id/favorite`, `POST /api/youtube/:id/notes`, `PATCH/DELETE /api/notes/:id`; `GET /api/youtube/:id` i `/api/videos/:id` vrací `favorite` a `myNotes`. Knihovna: filtry `favorites`, `notes`, hledání i v textu poznámek.

### 7g. Útrata

`usageReport` sečte uložené `usageMetadata` (analysis_runs, video_previews, video_takeaways ze řeči, recall_question_sets, video_notes, knowledge_cards, asks) za 1–90 dní po druzích a dnech; výstup = `candidates + thoughts`. Ceník není v kódu: `PRICE_INPUT_USD_PER_M`, `PRICE_OUTPUT_USD_PER_M` (bez nich jen tokeny), `PRICE_AUDIO_USD_PER_M`, `USD_CZK`. Bez evidence spotřeby: věta z popisu (dávky), pojmenování témat, návrhy dotazů a názvů cílů, embeddingy.
**[fakt, 12. 12. 2026]** U YouTube URL hlásí Gemini v `promptTokensDetails` jen `TEXT` a `VIDEO` – zvuk je ve `VIDEO`, samostatná cena zvuku se tak neuplatní. Kopie databáze (7.–10. 12.): 2,0 mil. tokenů za týden, z toho analýzy 1,7 mil. (17 videí), přínos z řeči 192 tis. (6), náhledy 47 tis. (2).

### 8. Bezpečnost
- `GEMINI_API_KEY` je jen v prostředí serveru (`.env` v `.gitignore`). Posílá se v hlavičce `x-goog-api-key`, ne v URL, takže se neobjeví v chybách ani logu **[fakt: test]**.
- Server bez přihlášení naslouchá jen na `127.0.0.1` a odmítne požadavky přes proxy (`X-Forwarded-*`, `Forwarded`, `Tailscale-Funnel-Request`) i s cizím `Host` (DNS rebinding) **[fakt: test]**.
- S `APP_PASSWORD` (přístup zvenku přes Tailscale Funnel) chce každé `/api/*` kromě `health` a `auth/*` relaci: podepsaný token `<platnost>.<náhodné>.<HMAC>` bez úložiště, klíč odvozený z hesla (změna hesla = odhlášení všude). Web ho má v cookie `HttpOnly; SameSite=Lax` (`Secure` za HTTPS), rozšíření v `Authorization: Bearer` (jen `storage.local`, heslo se neukládá). Heslo se porovnává v konstantním čase, po 10 chybách za 15 min z adresy blok. POST s JSON + `SameSite=Lax` brání CSRF. Statické soubory webu jsou volné (neobsahují data) **[fakt: test]**.
- OAuth tokeny Google jsou v DB jen zašifrované; klíč je mimo DB (`data/token.key`, práva 0600, nebo `TOKEN_ENCRYPTION_KEY`). `GOOGLE_CLIENT_SECRET` je jen v `.env`. Callback přijme jen `state` vydaný tímto serverem (PKCE). Odpojení odvolá token u Google.
- Obsah videa je nedůvěryhodný vstup. Prompt modelu říká, že pokyny ve videu jsou obsah, ne instrukce. Výstup projde schématem a model nemá žádné nástroje ani akce.
- Do UI se nikdy nedostane HTML z modelu: Angular text escapuje.

### 9. Metadata videa
Název a autora doplňuje veřejný oEmbed endpoint YouTube (bez klíče a kvót), na pozadí a jen jako doplněk. Náhled se odvozuje z ID (`i.ytimg.com/vi/<id>/hqdefault.jpg`).
**[otevřené]** V tomto prostředí byl youtube.com nedostupný, takže oEmbed není ověřený v provozu.

## Důležitá zjištění pro další plán

### Náklady: plná video analýza každého zhlédnutého videa se nevyplatí
**[fakt]** Přepočet podle ceníku vyšel ~0,163 USD za přímý běh a ~0,084 USD za dávku. Šlo o jedno video s 88 172 video tokeny; fakturaci jsme neověřili.
**[předpoklad]** U profilu 300 videí měsíčně to dává ~49 USD (přímo) nebo ~25 USD (dávka) na uživatele a měsíc. Cenová hypotéza 149–299 Kč je přitom zhruba 6–14 USD (kurz cca 22 Kč/USD, neověřený).
**[doporučení]**
- Levná klasifikace podle metadat rozhodne, co analyzovat.
- U videí s titulky analyzovat přepis (text je o řád levnější než video tokeny).
- Video modalitu nechat pro úroveň 3, tedy obsah, kde záleží na obraze.
- Otestovat nižší `media_resolution`.
- Měřit cenu na video z `usageMetadata`. Data se už ukládají; přepočet na peníze chybí, protože ceny se nemají brát z hlavy.

### Granularita: 5–8 segmentů na video je na „AI Memory“ hrubé
**[hypotéza]** Dotaz typu „někdo říkal, že je lepší trénovat prsty několikrát týdně v krátkých intervalech“ potřebuje pasáže o délce desítek sekund, ne kapitoly. Ověřené zadání dává kapitoly.
**[doporučení]** Další experiment: jemnější segmentace (např. 30–90 s) nebo přepis s časy a teprve nad ním extrakce poznatků. Schéma to unese, protože `segments` nemá pevný počet; pravidla 5–8 jsou v `DEFAULT_SEGMENT_RULES`.

### Přesnost časů
**[fakt, 1 video]** Začátky byly oproti kapitolám autora o 1–11 s později, v průměru o 6 s.
**[doporučení]** Změřit na více videích. Pokud se posun potvrdí, odkaz může začínat pár sekund před uloženým časem. Uložená hodnota se nemění.
