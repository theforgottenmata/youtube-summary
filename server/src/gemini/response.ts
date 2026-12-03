/**
 * Vytažení výstupu modelu z různých tvarů JSON, které můžeme dostat:
 *  - odpověď `generateContent` (candidates[].content.parts[].text + usageMetadata),
 *  - stav dávky Batch API s inline odpověďmi (několik známých variant zanoření),
 *  - už vytažený záznam `{ segments, usageMetadata }` (např. uložený výsledek testu).
 *
 * Neznámý tvar je chyba: raději import odmítnout, než uložit něco, čemu nerozumíme.
 */

export type ResponseShape = 'generateContent' | 'batch' | 'extracted';

export interface UsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  totalTokenCount?: number;
  thoughtsTokenCount?: number;
  promptTokensDetails?: Array<{ modality?: string; tokenCount?: number }>;
  [key: string]: unknown;
}

export interface ExtractedOutput {
  shape: ResponseShape;
  /** Rozparsovaný JSON, který model vrátil jako text (u `extracted` celý vstup). */
  payload: unknown;
  usageMetadata: UsageMetadata | null;
  modelVersion: string | null;
  finishReason: string | null;
  /** Stav na straně poskytovatele, např. `JOB_STATE_SUCCEEDED` u dávky. */
  providerState: string | null;
}

export class ResponseFormatError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ResponseFormatError';
    this.code = code;
  }
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function get(value: unknown, ...path: string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (!isObject(current)) return undefined;
    current = current[key];
  }
  return current;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asUsage(value: unknown): UsageMetadata | null {
  return isObject(value) ? (value as UsageMetadata) : null;
}

/** Video tokeny z `usageMetadata.promptTokensDetails`, pokud je poskytovatel uvádí. */
export function videoTokenCount(usage: UsageMetadata | null): number | null {
  const detail = usage?.promptTokensDetails?.find((d) => d.modality === 'VIDEO');
  return typeof detail?.tokenCount === 'number' ? detail.tokenCount : null;
}

function fromGenerateContent(response: Json, shape: ResponseShape, providerState: string | null): ExtractedOutput {
  const blockReason = asString(get(response, 'promptFeedback', 'blockReason'));
  if (blockReason) {
    throw new ResponseFormatError('PROMPT_BLOCKED', `Poskytovatel zablokoval požadavek: ${blockReason}.`);
  }

  const candidates = response['candidates'];
  const candidate = Array.isArray(candidates) ? candidates[0] : undefined;
  if (!isObject(candidate)) {
    throw new ResponseFormatError('NO_CANDIDATES', 'Odpověď neobsahuje žádného kandidáta.');
  }

  const finishReason = asString(candidate['finishReason']);
  const parts = get(candidate, 'content', 'parts');
  const text = Array.isArray(parts)
    ? parts
        .filter((part): part is Json => isObject(part) && part['thought'] !== true && typeof part['text'] === 'string')
        .map((part) => part['text'] as string)
        .join('')
    : '';

  if (finishReason && finishReason !== 'STOP') {
    throw new ResponseFormatError(
      'UNEXPECTED_FINISH_REASON',
      `Generování skončilo s důvodem ${finishReason}; výstup může být neúplný.`,
    );
  }
  if (!text.trim()) {
    throw new ResponseFormatError('EMPTY_TEXT', 'Kandidát neobsahuje žádný text.');
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new ResponseFormatError('INVALID_JSON', 'Text odpovědi modelu není platný JSON.');
  }

  return {
    shape,
    payload,
    usageMetadata: asUsage(response['usageMetadata']),
    modelVersion: asString(response['modelVersion']),
    finishReason,
    providerState,
  };
}

/** Najde pole inline odpovědí v několika známých variantách odpovědi Batch API. */
function findBatchInlinedResponses(root: Json): unknown[] | null {
  const candidates = [
    get(root, 'dest', 'inlinedResponses'),
    get(root, 'dest', 'inlinedResponses', 'inlinedResponses'),
    get(root, 'response', 'inlinedResponses', 'inlinedResponses'),
    get(root, 'response', 'inlinedResponses'),
    get(root, 'metadata', 'output', 'inlinedResponses', 'inlinedResponses'),
    get(root, 'output', 'inlinedResponses', 'inlinedResponses'),
    get(root, 'inlinedResponses'),
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
  }
  return null;
}

function batchState(root: Json): string | null {
  return (
    asString(root['state']) ??
    asString(get(root, 'metadata', 'state')) ??
    asString(get(root, 'batch', 'state')) ??
    null
  );
}

export function extractModelOutput(json: unknown): ExtractedOutput {
  if (!isObject(json)) {
    throw new ResponseFormatError('NOT_AN_OBJECT', 'Vstup není JSON objekt.');
  }

  if (Array.isArray(json['candidates']) || isObject(json['promptFeedback'])) {
    return fromGenerateContent(json, 'generateContent', null);
  }

  const inlined = findBatchInlinedResponses(json);
  if (inlined) {
    const state = batchState(json);
    if (inlined.length !== 1) {
      throw new ResponseFormatError(
        'UNEXPECTED_BATCH_SIZE',
        `Dávka obsahuje ${inlined.length} odpovědí, očekávána přesně 1.`,
      );
    }
    const item = inlined[0];
    const itemError = get(item, 'error');
    if (itemError !== undefined) {
      throw new ResponseFormatError('BATCH_ITEM_ERROR', `Položka dávky skončila chybou: ${JSON.stringify(itemError)}`);
    }
    const response = get(item, 'response');
    if (!isObject(response)) {
      throw new ResponseFormatError('BATCH_ITEM_NO_RESPONSE', 'Položka dávky neobsahuje odpověď modelu.');
    }
    return fromGenerateContent(response, 'batch', state);
  }

  if ('segments' in json) {
    return {
      shape: 'extracted',
      payload: json,
      usageMetadata: asUsage(json['usageMetadata']),
      modelVersion: asString(json['modelVersion']),
      finishReason: null,
      providerState: asString(json['state']) ?? asString(json['status']) ?? batchState(json),
    };
  }

  throw new ResponseFormatError('UNKNOWN_SHAPE', 'Neznámý tvar odpovědi: chybí candidates, inline odpovědi dávky i segments.');
}
