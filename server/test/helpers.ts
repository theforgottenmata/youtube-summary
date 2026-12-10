import { readFileSync } from 'node:fs';
import type { VideoAnalyzer } from '../src/gemini/client.ts';
import { normalize, type TextEmbedder } from '../src/gemini/embeddings.ts';

export function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

/** Testovací analyzátor: vrací předem danou odpověď a počítá volání. */
export class StubAnalyzer implements VideoAnalyzer {
  readonly provider = 'stub';
  readonly model = 'stub-model';
  readonly promptVersion = 'test-v1';
  calls: string[] = [];
  depths: Array<string | undefined> = [];
  #respond: (url: string) => Promise<unknown>;

  constructor(respond: unknown | ((url: string) => Promise<unknown>)) {
    this.#respond = typeof respond === 'function' ? (respond as (url: string) => Promise<unknown>) : async () => respond;
  }

  analyze(url: string, options?: { depth?: string }): Promise<unknown> {
    this.calls.push(url);
    this.depths.push(options?.depth);
    return this.#respond(url);
  }
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Falešný embedder: slova ze stejné „významové skupiny“ míří do stejného rozměru, takže
 * „odpočinek“ najde „Regenerace“, i když nesdílí slovo. Ostatní slova slabě (hash).
 */
export const DEFAULT_CONCEPTS: Array<[number, RegExp]> = [
  [0, /^(prst|hangboard|úchop|lišt|vis|lezen|climb|boulder)/],
  [1, /^(regener|odpoč|spánek|zotav|pauz)/],
  [2, /^(vař|recept|těsto|pečen|kuchyn|chleb|bread|cook)/],
  [3, /^(invest|etf|akci|peněz|portfol|stock)/],
];
export class ConceptEmbedder implements TextEmbedder {
  readonly model = 'fake-embedding';
  readonly dimensions = 768;
  documents = 0;
  readonly concepts: Array<[number, RegExp]>;
  constructor(concepts: Array<[number, RegExp]> = DEFAULT_CONCEPTS) {
    this.concepts = concepts;
  }
  vector(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      const concept = this.concepts.find(([, re]) => re.test(word));
      const i = concept ? concept[0] : 10 + ([...word].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 100003, 7) % (this.dimensions - 10));
      v[i] = v[i]! + (concept ? 1 : 0.15);
    }
    v[this.dimensions - 1] = v[this.dimensions - 1]! + 0.01;
    return normalize(v, this.dimensions);
  }
  async embedDocuments(texts: string[]) {
    this.documents += texts.length;
    return texts.map((t) => this.vector(t));
  }
  async embedQuery(text: string) {
    return this.vector(text);
  }
}
