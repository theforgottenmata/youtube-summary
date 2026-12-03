/**
 * Ověří uložený výsledek Gemini (přímé volání, dávku nebo vytažený záznam) stejnou validací,
 * jakou používá import. Nic neukládá.
 *
 *   npm run validate-result -- gemini-api-vysledek.json gemini-batch-vysledek.json
 *
 * Exit code 0 = všechny soubory prošly, 1 = aspoň jeden neprošel.
 */
import { readFile } from 'node:fs/promises';
import { validateSegmentsPayload } from '../domain/segments.ts';
import { extractModelOutput, ResponseFormatError, videoTokenCount } from '../gemini/response.ts';

export interface FileReport {
  file: string;
  ok: boolean;
  lines: string[];
}

export async function validateResultFile(file: string): Promise<FileReport> {
  const lines: string[] = [];
  let json: unknown;
  try {
    json = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    return { file, ok: false, lines: [`CHYBA čtení: ${(error as Error).message}`] };
  }

  try {
    const out = extractModelOutput(json);
    lines.push(`tvar: ${out.shape}`);
    if (out.providerState) lines.push(`stav poskytovatele: ${out.providerState}`);
    if (out.modelVersion) lines.push(`modelVersion: ${out.modelVersion}`);
    const u = out.usageMetadata;
    lines.push(
      u
        ? `tokeny: celkem ${u.totalTokenCount ?? '?'}, vstup ${u.promptTokenCount ?? '?'}, výstup ${u.candidatesTokenCount ?? '?'}, video ${videoTokenCount(u) ?? '?'}`
        : 'usageMetadata: chybí',
    );
    const result = validateSegmentsPayload(out.payload);
    if (result.ok) {
      lines.push(`VALIDNÍ: ${result.segments.length} segmentů`);
      for (const s of result.segments) lines.push(`  ${s.start_s}–${s.end_s} s  ${s.topic}`);
      return { file, ok: true, lines };
    }
    lines.push(`NEVALIDNÍ (${result.issues.length} problémů):`);
    for (const issue of result.issues) lines.push(`  [${issue.code}] ${issue.path}: ${issue.message}`);
    return { file, ok: false, lines };
  } catch (error) {
    const code = error instanceof ResponseFormatError ? error.code : 'ERROR';
    lines.push(`NEVALIDNÍ [${code}]: ${(error as Error).message}`);
    return { file, ok: false, lines };
  }
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('Použití: npm run validate-result -- <soubor.json> [další.json ...]');
    process.exit(2);
  }
  let allOk = true;
  for (const file of files) {
    const report = await validateResultFile(file);
    allOk &&= report.ok;
    console.log(`\n${file}`);
    for (const line of report.lines) console.log(`  ${line}`);
  }
  process.exit(allOk ? 0 : 1);
}
