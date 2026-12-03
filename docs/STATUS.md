# Stav prototypu

Stav k 3. 12. 2026.

## Funguje (ověřeno)

Server: 36 automatických testů (`npm test`) a typová kontrola (`npm run typecheck`).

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
| UI: vložení odkazu → „Analyzuje se“ → „Hotovo“ → detail → oprava → hledání → odkaz `&t=Ns`; chybový běh s `SEGMENTS_EMPTY`; mobil + tmavý režim, bez chyb v konzoli | Playwright proti lokální napodobenině Gemini API |

## Zbývá ověřit

1. **Skutečné přílohy** `gemini-api-vysledek.json` a `gemini-batch-vysledek.json` nebyly v pracovním prostředí. Fixtures jsou syntetické a jejich tvar je odvozený z popisu. Ověření:
   ```bash
   cd server && npm run validate-result -- gemini-api-vysledek.json gemini-batch-vysledek.json
   ```
   Očekávání: první `VALIDNÍ: 8 segmentů`, druhý `SEGMENTS_EMPTY`, exit code 1. Pokud vyjde `UNKNOWN_SHAPE`, je potřeba doplnit tvar do `server/src/gemini/response.ts`.
2. **Skutečné volání Gemini z aplikace.** V prostředí nebyl `GEMINI_API_KEY`. Klient je ověřený jen proti napodobenině API. Zkontroluj zejména, že model `gemini-4-hydrogen` přijme `generationConfig.responseJsonSchema` ve tvaru ze `server/src/gemini/request.ts`.
3. **Zadání (prompt) vs. ověřený `work/gemini-request.json`.** Soubor nebyl k dispozici, prompt a schéma jsou napsané znovu podle popisu. Porovnej je a při změně zvyš `PROMPT_VERSION`.
4. **oEmbed** (název, autor): youtube.com byl z prostředí nedostupný. Selhání import nezastaví.
5. **Konce segmentů a věrnost popisů obrazu** jsme nezávisle neověřili přehráním. UI to uvádí pod segmenty.
6. **Fakturované částky** vs. přepočet z ceníku.
7. **Batch API:** pilot na více videích, než se zapne.

## Mimo rozsah tohoto kroku (vědomě)

- Přihlášení a více uživatelů. Schéma je na to připravené (`library_items.user_id`), RLS přijde se Supabase.
- Embeddingy, sémantické a hybridní vyhledávání, grounded odpovědi (AI Memory). Teď je jen fulltext.
- Import historie (Takeout / Data Portability API), klasifikace, adaptivní hloubka, graf, dashboard, doporučování.
- Přepočet tokenů na cenu. Ukládá se `usageMetadata`; ceník nemá být natvrdo v kódu.
- Mazání videí z knihovny, export dat, retence.
- Testy Angular komponent. UI je ověřené jen e2e skriptem mimo repozitář.
- Research z úvodního zadání (konkurence, Google Data Portability API, Takeout, podmínky YouTube/Gemini pro komerční provoz). V tomto kroku se neprováděl; patří do Phase 0 před dalším rozšiřováním.
