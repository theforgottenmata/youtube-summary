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

Z příkazové řádky (server přitom nesmí běžet; pokud běží, příkaz se odmítne spustit):

```bash
cd server && npm run import-history -- "/cesta/historie-sledování.html"
```

Opakovaný import stejného souboru nic nezdvojí.

## Hledání podle významu a podobná videa

Hledání kombinuje přesná slova (fulltext) s významem (embeddingy segmentů přes Gemini, model `EMBEDDING_MODEL`, výchozí `gemini-embedding-001`, stejný `GEMINI_API_KEY`). Dá se tedy ptát vlastními slovy („jak si odpočinout mezi tréninky“) a najde se i segment, který ta slova neobsahuje. Výsledky jen podle významu mají štítek „podobný význam“. Detail videa ukazuje **Podobná videa z knihovny**.

Embeddingy se počítají samy po startu serveru (stávající analýzy), po každé nové analýze a po opravě segmentu. Cena je zanedbatelná (řádově setiny centu za video). Ověření modelu a ruční doplnění (server nesmí běžet):

```bash
cd server && npm run embeddings -- --check
```

```bash
cd server && npm run embeddings
```

Když embeddingy nejsou k dispozici, hledání tiše použije jen fulltext.

## Pro tebe: doporučený feed a „Najdi mi video“

Stránka **Pro tebe** je jeden feed videí, která jsi ještě neviděl. Kandidáti:
- nová videa (do 45 dní) od až 40 kanálů, které nejvíc sleduješ (podle historie s větší vahou nedávných zhlédnutí); kontrola každých 6 h za 1 jednotku kvóty na kanál,
- doporučení k tématům z **Objevuj**.

Bez Shorts, přenosů a už viděných videí. Pořadí určuje shoda s tvými tématy (dlouhodobými z Přehledu i aktuálními), oblíbenost kanálu, **dokoukávání** (rozšíření hlásí, kolik z videa opravdu vidíš), čerstvost a kvalita (zhlédnutí, poměr lajků). U každého videa je důvod („Název kanálu: dokoukáváš 86 %“, „Téma: …“). Témata z Přehledu se jednou levným voláním rozdělí na vzdělávací a zábavná a **poměr učení a zábavy si nastavíš** přímo ve feedu (jen zábava, ⅓ učení – výchozí, 50/50, 70 % učení, jen učení; štítek „učení“). V „Co je pro mě učení“ přepneš u každého tématu učení/zábava (volba přežije i přepočet Přehledu) a přidáš vlastní cíle, které zatím nesleduješ – počítají se jako vzdělávací témata. Pro vzdělávací témata feed hledá videa i mimo kanály, které sleduješ: dotazy navrhne model jednou na téma, pak se střídají (téma nejvýš jednou denně, 2–4 hledání po 100 jednotkách kvóty na obnovu podle poměru, 0 při „jen zábava“). 👍 posílí podobná videa, 👎 video skryje a podobná sníží, „Skrýt kanál“ ho vyřadí natrvalo. Nejvýš 2 videa od jednoho kanálu.

**Najdi mi video:** napiš přání vlastními slovy (např. „něco, co mě inspiruje začít natáčet, mám 20 minut“). Model z něj udělá 1–3 hledání na YouTube a délku, server kandidáty seřadí podle shody s přáním a s tebou a model vybere 3–5 videí s větou, proč právě pro tebe. Jedno hledání stojí ~100–300 jednotek kvóty YouTube (z 10 000 denně) a dvě krátká volání Gemini.

Feed potřebuje `YOUTUBE_API_KEY` (zdarma): v Google Cloud Console zapni „YouTube Data API v3“, vytvoř API key omezený na toto API a dej ho do `server/.env`. Po aktualizaci rozšíření (verze 0.2.0) ho v `chrome://extensions` obnov, aby začalo hlásit dokoukávání.

## Zápisky a otázky nad knihovnou

Každá analýza teď vrací i **zápisek**: shrnutí jednou větou, 3–5 hlavních myšlenek, co si vyzkoušet (konkrétně, s čísly), fakta a pojmy, vždy s odkazem na čas ve videu. Je na stránce videa nad segmenty a zůstává jen v aplikaci. Ke starším analýzám se zápisek po startu serveru jednou dopočítá z uložených segmentů (levné textové volání, video se znovu neposílá).

Na stránce **Hledat a ptát se** napiš otázku a dej **Zeptat se**: server najde nejbližší pasáže ze všech analyzovaných videí a model z nich složí odpověď s odkazy [n] na konkrétní místa ve videích. Ukáže i, kde se videa neshodnou, a řekne, když knihovna na otázku neodpovídá. Odpověď vychází jen z tvých videí; poslední otázky zůstávají uložené.

## Můj přehled: dlouhodobá témata a znalostní karty

Stránka **Přehled** ukazuje, čemu se dlouhodobě věnuješ podle celé historie sledování (bez YouTube Music): témata, jejich podíl na sledování, od kdy je sleduješ, hlavní kanály a sloupcový graf zhlédnutí po měsících. U každého tématu je štítek vývoje (nové, roste, stálé, slábne, spí). Témata vycházejí z embeddingů videí: název, kanál a s `YOUTUBE_API_KEY` i kategorie, štítky a začátek popisu (bez odkazů, sítí, sponzorů a kapitol), takže video s nic neříkajícím názvem padne do správného tématu. Popisy se stahují samy na pozadí (1 jednotka kvóty za 50 videí, u ~7 000 videí asi 150 jednotek jednorázově). Pojmenování stojí jen jedno levné volání. Přepočítávají se samy jednou týdně, když přibyla zhlédnutí, nebo ručně tlačítkem „Přepočítat teď“. Téma, které obsahuje převážně stejná videa jako minule, si při přepočtu nechá název i nastavení učení/zábava; „Pojmenovat znovu“ nechá model pojmenovat všechna témata od začátku. Ojedinělá videa, která se k tématu jen přilepila (výrazně méně podobná než zbytek tématu), do něj nepočítají; Přehled ukáže, kolik videí nespadá nikam, a během stahování popisů průběh přípravy.

V detailu tématu je **znalostní karta**: co z videí plyne, hlavní principy, co vyzkoušet, kde se autoři rozcházejí a co v tématu sleduješ, ale ještě nemáš v zápiscích. Každý bod má odkazy [n] na místo ve videu. Karta vzniká ze zápisků analyzovaných videí tématu, nejméně ze dvou. Sama se aktualizuje nejvýš jednou denně, když přibyly zápisky, ručně kdykoli. Při přepočtu témat se karta přenese na nejpodobnější nové téma a znovu se nepočítá.

**Doplnit znalosti** analyzuje 1–5 zhlédnutých, ale neanalyzovaných videí tématu (nejdřív ta, ke kterým ses vracel). Spustí se jen kliknutím a předem ukáže odhad tokenů podle tvých dosavadních analýz.

## Dnes: večerní výběr

Stránka **Dnes** ukáže videa zhlédnutá za posledních 24 h (nebo 3 dny / týden), nejnovější první, bez hudby (YouTube Music, kategorie Music a podle názvu koncerty, covery a remixy; kolik se vynechalo, stránka uvede). U každého je téma z Přehledu a kolik rozborů k němu už máš, u analyzovaných souhrn, kolik z videa bylo pro tebe nové. Pod názvem je **věta z popisu**: nejkonkrétnější věc, kterou video podle názvu a popisu na YouTube přináší (jedno textové volání na 15 videí, ~300 tokenů na video; potřebuje `YOUTUBE_API_KEY` kvůli popisům). Když popis obsahuje jen odkazy, sponzory nebo upoutávku, stránka napíše, že nic konkrétního neříká – věta se nevymýšlí. U videí z **témat učení** s prázdným popisem si model video sám „poslechne“ (řeč celá, obraz skoro žádný): věta se štítkem **z řeči** a 3 hlavní myšlenky s časem. Stojí to ~2 tis. tokenů za minutu videa (asi třetina úsporné analýzy), jen u videí 3–45 min, která nejsou analyzovaná, a nejvýš `SPEECH_DAILY_LIMIT` videí za 24 h (výchozí 10, `0` vypne). Zaškrtneš videa, ze kterých si chceš něco odnést, a **Analyzovat do hloubky** je pošle do plné analýzy (snímek po vteřině). Videa sem přidává rozšíření prohlížeče (v1 jen počítač).

## Cíle: čemu se chceš věnovat víc

Stránka **Cíle** je pro témata, kterým se chceš věnovat, i když se k nim zatím nedostáváš (a proto nejsou v historii). Téma napíšeš sám, nebo u videa klikneš **Chci se tomu víc věnovat** (detail videa, řádek na Dnes): model navrhne název, ty ho upravíš. Každý cíl má váhu **Zajímá mě / Chci víc / Priorita**; řídí, jak silně cíl ovlivní feed a v jakém pořadí se k cílům hledají videa na YouTube.

U každého cíle je **seznam videí** (z feedu a z hledání na YouTube) s důvodem, proč k cíli patří. **👍 Zajímá mě** naučí cíl hledat víc takových – podobná videa půjdou nahoru i bez cíle v názvu a 👍 se propíše i do feedu Pro tebe; **👎 Nezajímá** podobná videa od cíle odsune. **Najít další videa** spustí hledání na YouTube (dotazy se po 2., 5. a 10. 👍 navrhnou znovu podle 👍 videí; nejvýš jednou za hodinu na cíl).

**Nejdřív si přečíst:** u videa k cíli (v seznamu i u kroku na Dnes) otevře stránku s přehledem – o čem video je, hlavní body s časy a pojmy. **Pustit od důležitého** spustí přehrávač přímo v aplikaci: začne tam, kde začíná podstata, a části bez obsahu (úvod, sponzor, odbočky, závěr s výzvami) **sám přeskočí**; které to jsou, stránka ukáže. Klik na bod pustí video od toho místa. Ke krokům se přehled **připraví dopředu** (nejvýš `PREVIEW_AUTO_DAILY` za 24 h, výchozí 6), jinak na kliknutí; ~2 tis. tokenů za minutu videa, uloží se. U videí nad 45 minut se nejdřív zeptá. Puštění se započítá jako krok k cíli; přehrávání v aplikaci rozšíření nevidí, do historie se tedy nezapíše.

Proti odkládání: nahoře na stránce **Dnes** je **jen jeden krok** – krátké video (3–15 min) k nejdůležitějšímu cíli, které jsi ještě neviděl. **Pustit** ho otevře na YouTube, **Jiné video** nabídne další, **Dnes ne** cíl do zítřka odloží. Na stránce Cíle vidíš, kolik kroků jsi za týden udělal a kolik dokoukal (podle rozšíření). Když k cíli ve feedu žádné krátké video není, server ho na pozadí dohledá (nejvýš jednou za hodinu na cíl, 100 jednotek kvóty YouTube).

## Připomeň si a vyzkoušej

Nahoře na stránce **Dnes** je učební smyčka nad zápisky:
- **Připomeň si:** z každého zápisku model jednou sestaví 0–3 krátké konkrétní otázky na principy a postupy (ne na ceny, příběh videa, výkony a podobné drobnosti; hudba a čistá zábava žádné otázky nedostanou). Napřed jdou otázky z oblíbených videí a z témat učení, zábavná až když nic jiného nečeká, a videa se v posezení střídají. U karty vidíš téma a video; **Tohle neopakovat** a **Nic z tohoto videa** zbytečné otázky vyřadí. Klávesy: mezerník ukáže odpověď, → věděl, ← nevěděl. Otázka se poprvé ukáže druhý den, nejdřív si odpověď vybavíš, pak ji odkryješ s odkazem na místo ve videu. „Věděl jsem“ ji posune na později (1, 3, 7, 16, 35 dní), „Nevěděl jsem“ vrátí na zítřek; nejvýš 5 otázek za posezení. Stojí to jedno textové volání na video (~2–3 tis. tokenů); bez `GEMINI_API_KEY` se otázky vezmou z pojmů zápisku.
- **Vyzkoušej:** body „Vyzkoušej“ ze zápisků posledních dvou týdnů (nejvýš 2 z jednoho videa). „Zkusím“ si je uloží a po týdnu se aplikace zeptá **Zkusil jsi to?** Co napíšeš, jak to dopadlo, se při dalším sestavení znalostní karty tématu propíše k jejím akcím.

## Co je pro tebe nové

Detail analyzovaného videa ukazuje u každého segmentu, jestli je pro tebe **nový**, **rozšiřuje** téma, které znáš, nebo ho **už znáš**, a odkud (odkaz na místo v dřív viděném videu). Nad segmenty je souhrn („Většina je pro tebe nová“ / „Část je nová“ / „Většinu už znáš“). Porovnává se jen s videi, která jsi viděl dřív, takže starší video „nezestárne“. Podklad jsou embeddingy samotných poznatků (bez názvu videa a popisu obrazu); počítají se samy spolu s ostatními embeddingy.

## Mapa témat

Pavučina tvých témat z Přehledu: velikost bubliny je podíl na sledování, barva učení/zábava, čáry spojují příbuzná témata (podobnost středů, každé téma ke 2 nejbližším). Klik na téma ukáže podíl, vývoj, podtémata a souvislosti; druhý klik otevře stránku tématu. Větší témata (od 30 videí) se při přepočtu Přehledu rozdělí na 2–6 podtémat (shlukování uvnitř tématu, názvy jedním voláním modelu). Stránka tématu má filtr podle podtématu, **všechna zhlédnutá videa** tématu a **doporučená videa** (z feedu podle shody s tématem; „Najít další na YouTube“ spustí jedno hledání, nejvýš jednou za hodinu na téma).

## Objevuj: témata a doporučení nových videí

Stránka **Objevuj** sestaví z toho, co sleduješ teď (posledních 30 dní, `DISCOVER_WINDOW_DAYS`; při málo videích 90 dní, pak celá historie), tvoje témata zájmu (embeddingy názvů všech zhlédnutých videí → shluky → pojmenování přes Gemini) a ukáže, kolik sledování které téma tvoří a jestli je teď aktuální. Ke každému tématu najde přes YouTube Data API nová videa, která jsi ještě neviděl, seřadí je podle shody s tématem a ukáže, kterému zhlédnutému videu se podobají. Analyzuje se jen to, na co klikneš (**Analyzovat**); **Nezajímá mě** video skryje natrvalo. Obnovuje se samo, když přibydou zhlédnutí (nejdřív po 6 hodinách, tedy max. ~4× denně), jinak jednou denně.

Bez `YOUTUBE_API_KEY` funguje jen profil zájmů. Klíč (zdarma):

1. V [console.cloud.google.com](https://console.cloud.google.com/) (stejný projekt jako pro připojení účtu, nebo nový) *APIs & Services → Library* → **YouTube Data API v3** → *Enable*.
2. *APIs & Services → Credentials → Create credentials → API key*. U klíče v *API restrictions* zvol **Restrict key** → jen *YouTube Data API v3*.
3. Do `server/.env`: `YOUTUBE_API_KEY=…` a restartuj server.

Kvóta: jedno obnovení stojí asi 100 jednotek za dotaz (10 témat × 2 dotazy ≈ 2 000 z denních 10 000). Embeddingy názvů celé historie (tisíce videí) se po prvním startu dopočítávají několik minut a stojí řádově centy.

## Jeden proces nad databází

PGlite smí data otevřít jen jeden proces. Server i příkazy (`import-history`, `import-result`, `embeddings`) proto drží zámek `data/pglite.lock`; druhý proces se odmítne spustit s vysvětlením. Zámek po spadlém procesu se převezme automaticky.

## Živá analýza při sledování (rozšíření prohlížeče)

Rozšíření ve složce `extension/` sleduje přehrávání na youtube.com. Jakmile video opravdu běží 30 s (bez reklam a pauz; u krátkých videí polovinu délky), uloží ho do knihovny a historie. Analýza stojí kredity, proto se ve výchozím stavu **nespouští sama**: videa, ze kterých si chceš něco odnést, vybereš večer na stránce **Dnes**. Automatiku zapneš `AUTO_ANALYZE_DAILY_LIMIT` (např. 3 za 24 h); pak se spustí jen když video patří k tématu **učení** (podle Přehledu), viděl jsi aspoň **polovinu nebo 10 minut**, video má **3 až 45 minut** (`AUTO_ANALYZE_MAX_MINUTES`) a nevyčerpal jsi limit. Ikonka rozšíření ukazuje `…` (analyzuje se), `✓` (hotovo), `max` (denní limit), `off` (server neběží). **Klik na ikonku otevře boční panel** (verze 0.6): u otevřeného videa ukáže, o čem je, a tlačítko **Analyzovat celé video** (plná analýza, obraz po vteřině; hotová analýza se znovu použije zdarma) s odkazem na výsledek v aplikaci; dole jsou naposledy sledovaná videa i s důvodem, proč se neanalyzovala, a nastavení.

**Přímo na YouTube** (verze 0.5): když má video připravený přehled, rozšíření v přehrávači YouTube samo **přeskočí úvod, sponzora a závěr** (žlutě vyznačené na časové ose; každou část jednou – když se k ní vrátíš nebo klikneš **Vrátit**, nechá ji hrát; reklamy nechává být). Vypneš to v nastavení rozšíření. **Boční panel** (klik na ikonku rozšíření) ukazuje vedle videa, o čem je: shrnutí, hlavní body a pojmy (klik na čas posune video), přínos, novost a stav analýzy; když přehled chybí, tlačítko **Připravit přehled** ho vytvoří (~2 tis. tokenů za minutu videa). V panelu je i **🎯 K cíli**: 👍/👎 u každého cíle (stejně jako na stránce Cíle – cíl se učí, jaká videa hledat; jde i u videa, které server ještě nezná) a **Nový cíl z tohoto videa** s navrženým názvem. Sekce **Už zaznělo** se při přehrávání průběžně doplňuje o to, co ve videu už proběhlo (z části analýzy, jinak z hlavních bodů náhledu nebo přínosu z řeči), a zvýrazní, kde právě jsi – nic to nestojí. U videa bez přehledu jde zapnout **Shrnovat průběžně (lokálně)**: titulky videa shrnuje každou 1,5 min vestavěná AI Chromu (Gemini Nano, Summarizer API; zdarma, nic se neposílá ven; Chrome 138+ na podporovaném počítači, model se při prvním použití stáhne). Vestavěná AI shrnuje anglicky a vestavěný překladač Chromu (Translator API, také lokálně a zdarma) shrnutí přeloží do češtiny; když překladač chybí, zůstane angličtina; titulky se čtou ze stránky YouTube, případně z panelu „Zobrazit přepis“, který se kvůli tomu otevře.

**Oblíbené a poznámky:** u videa (stránka videa i boční panel na YouTube) dáš ⭐ do oblíbených a píšeš vlastní poznámky; v panelu se poznámka uloží s časem, kde ve videu právě jsi (klik na čas tam video vrátí). Video se tím přidá do knihovny (bez analýzy). V knihovně jsou filtry **⭐ Oblíbené** a **📝 S poznámkou** a hledání prochází i text poznámek.

**Útrata** (stránka v menu): kolik tokenů za den, týden nebo 30 dní spotřebovaly analýzy, náhledy, přínos z řeči, otázky, zápisky, karty a dotazy, po druzích a po dnech. Cenu spočítá, když do `server/.env` dáš ceník modelu: `PRICE_INPUT_USD_PER_M`, `PRICE_OUTPUT_USD_PER_M` (USD za milion tokenů), volitelně `PRICE_AUDIO_USD_PER_M` a kurz `USD_CZK` (pak v korunách). Ceník v kódu není, protože se mění a liší podle modelu.

**Používání** (na stejné stránce): kolik dní jsi aplikaci otevřel, kolikrát Dnes, kolik videí jsi vybral k analýze, jak ti šlo opakování, kolik bodů „vyzkoušej“ jsi dotáhl a kolik dotazů položil, po dnech i s cenou. Ukládají se jen otevřené stránky (bez konkrétních videí), výběr na Dnes, odpovědi na otázky a stav bodů „vyzkoušej“, a to jen v databázi na tvém počítači.

**Denní rozpočet.** Každé placené volání modelu prochází stropem: `GEMINI_DAILY_BUDGET_TOKENS` (výchozí 2 000 000 tokenů za den, `off` = bez stropu) a volitelně `GEMINI_DAILY_BUDGET_USD` (jen s ceníkem). Po dosažení se analýzy, přínos z řeči, otázky a karty do půlnoci zastaví s vysvětlením; stránka Útrata ukazuje, kolik z dnešního rozpočtu je pryč. Embeddingy (vyhledávání, témata) se nepočítají, jsou levné.

**Zálohy.** Server jednou za 24 h uloží snímek databáze do `server/data/backups` a nechá 7 posledních (`BACKUP_DIR`, `BACKUP_KEEP`, `BACKUP_INTERVAL_HOURS`, `0` = vypnuto). Zálohuje i za běhu. Ručně (server zastavený): `npm run backup`, výpis `npm run backup -- --list`, obnova `npm run restore -- posledni` nebo `npm run restore -- <soubor>`. Obnova původní databázi nesmaže, jen ji přejmenuje na `…-pred-obnovou-<čas>`.

Instalace (Chrome, Edge, Brave, Arc): `chrome://extensions` → zapnout **Režim pro vývojáře** → **Načíst rozbalené** → vybrat složku `extension`. Server musí běžet (`npm start`).

- Platí stejný denní limit jako u automatické analýzy: `AUTO_ANALYZE_DAILY_LIMIT` (výchozí 0 = vypnuto). Bez analýzy se video jen uloží do knihovny a vybrat ho jde na stránce Dnes nebo tlačítkem.
- Shorts jsou ve výchozím stavu vypnuté; práh, Shorts a adresu serveru změníš v nastavení v bočním panelu.
- Bez hesla funguje jen v prohlížeči na počítači, kde běží server; z jiných počítačů viz **Přístup z jiných počítačů** níže. Videa z mobilu nebo TV doplní synchronizace účtu (níže).
- Rozšíření posílá jen ID, název a kanál sledovaného videa, a jen na adresu serveru z nastavení.

## Přístup z jiných počítačů (bez instalace)

Server zůstane na jednom počítači a ostatní k němu přistupují přes prohlížeč – nic na ně neinstaluješ (kromě rozšíření, které se jen načte ze složky). Zdarma přes **Tailscale Funnel**, který serveru dá pevnou HTTPS adresu bez otevírání portů na routeru.

1. **Heslo:** do `server/.env` dej `APP_PASSWORD=…` (aspoň 12 znaků; ulož si ho do správce hesel) a restartuj server. Pak každý požadavek na API potřebuje přihlášení: web ukáže stránku **Přihlášení** (relace 90 dní, cookie `HttpOnly`), rozšíření heslo jednou pošle a uloží si jen token. Změna hesla odhlásí všechna zařízení. Po 10 špatných pokusech za 15 min z jedné adresy se přihlášení na 15 min zablokuje.
2. **Tailscale** na počítači se serverem: nainstaluj z tailscale.com/download, přihlas se a spusť `tailscale funnel --bg 3000` (při prvním spuštění odkazem povolíš HTTPS a Funnel). Vypíše adresu `https://<počítač>.<síť>.ts.net`. Server dál naslouchá jen na `127.0.0.1`; Funnel k němu přistupuje zevnitř.
3. **Jiný počítač:** otevři adresu v prohlížeči a přihlas se. Rozšíření: na GitHubu *Code → Download ZIP*, rozbal, v `chrome://extensions` **Načíst rozbalené** → složka `extension`; v bočním panelu v **Nastavení** zadej adresu serveru a heslo (Chrome se zeptá na oprávnění k té adrese).

Bez `APP_PASSWORD` server požadavky, které přišly přes proxy (`X-Forwarded-For`, `Forwarded`, Tailscale Funnel) nebo s cizím `Host`, odmítne (403), a `HOST` mimo localhost se bez hesla nespustí. Počítač se serverem musí běžet (v Nastavení macOS → Baterie → Volby zakaž uspání při napájení). **Připojení účtu Google** (OAuth klient typu Desktop) jde dál jen z počítače se serverem přes `http://127.0.0.1:3000`.

## Připojení účtu YouTube (import nových zhlédnutí)

Po připojení si server každé 3 h (`SYNC_EXPORT_HOURS`, min. 1) vyžádá od Google novou aktivitu na YouTube od posledního exportu (Data Portability API) a uloží ji do historie, takže se objeví i videa z jiného počítače, mobilu nebo TV. Dokumentace Google limit četnosti exportů neuvádí; když Google častější export odmítne, server to zkusí znovu až za 24 h. S `AUTO_ANALYZE_DAILY_LIMIT` > 0 navíc **nově zhlédnutá videa** (od okamžiku připojení) z témat učení analyzuje sama; ve výchozím stavu ne. Stará historie se automaticky neanalyzuje.

**Cena analýzy.** Většinu ceny tvoří obraz videa. Video, které si vybereš sám (tlačítko Analyzovat, vložený odkaz, Doplnit znalosti), model vidí celé, snímek po vteřině. Automatická analýza (rozšíření, připojený účet) vidí jeden snímek za 5 sekund (`ANALYSIS_FPS=0.2`); řeč slyší celou, takže shrnutí, poznatky i časy zůstávají, jen popis obrazu je hrubší. Přemýšlení modelu je nastavené na `GEMINI_THINKING=low` (týká se i pojmenování témat a karet). `ANALYSIS_FPS=default` a `GEMINI_THINKING=default` vrátí plné nastavení. Skutečnou spotřebu tokenů ukazuje detail videa. Denní limit automatické analýzy je `AUTO_ANALYZE_DAILY_LIMIT` (výchozí `0` = vypnuto).

Jednorázové nastavení v Google Cloud Console (zhruba 10 minut):

1. Vytvoř projekt na [console.cloud.google.com](https://console.cloud.google.com/).
2. *APIs & Services → Library*: vyhledej **Data Portability API** a zapni ji.
3. *Google Auth Platform* (dříve *OAuth consent screen*): typ **External**, vyplň název aplikace a e-mail. V *Audience* nech stav **Testing** a přidej svůj Google účet jako **test user**. V *Data Access* přidej rozsah `https://www.googleapis.com/auth/dataportability.myactivity.youtube`.
4. *Clients → Create client*: typ **Desktop app**. Zkopíruj Client ID a Client secret.
5. Do `server/.env` (ne do chatu ani Gitu) doplň:
   ```
   GOOGLE_CLIENT_ID=…
   GOOGLE_CLIENT_SECRET=…
   ```
6. Restartuj server a v Knihovně klikni na **Připojit YouTube**. Na stránce souhlasu zvol přístup **na 30 nebo 180 dní** (jednorázový přístup načte historii jen jednou).

Omezení: aplikace v režimu Testing dostává od Google přístup jen na 7 dní, pak je potřeba kliknout na „Připojit znovu“ (aplikace to sama ukáže). Trvalý přístup vyžaduje ověření aplikace u Google. Export připravuje Google, obvykle minuty až hodiny; nová videa se proto objeví se zpožděním, ne okamžitě. Tokeny jsou v databázi zašifrované klíčem ze souboru `server/data/token.key` (vznikne sám) nebo z `TOKEN_ENCRYPTION_KEY`.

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
