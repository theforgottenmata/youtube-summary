import { readFileSync } from 'node:fs';
import type { VideoAnalyzer } from '../src/gemini/client.ts';

export function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

/** Testovací analyzátor: vrací předem danou odpověď a počítá volání. */
export class StubAnalyzer implements VideoAnalyzer {
  readonly provider = 'stub';
  readonly model = 'stub-model';
  readonly promptVersion = 'test-v1';
  calls: string[] = [];
  #respond: (url: string) => Promise<unknown>;

  constructor(respond: unknown | ((url: string) => Promise<unknown>)) {
    this.#respond = typeof respond === 'function' ? (respond as (url: string) => Promise<unknown>) : async () => respond;
  }

  analyze(url: string): Promise<unknown> {
    this.calls.push(url);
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
