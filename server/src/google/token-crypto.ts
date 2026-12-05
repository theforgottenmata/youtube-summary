import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Šifrování OAuth tokenů v databázi (AES-256-GCM). Klíč je mimo databázi:
 * z proměnné TOKEN_ENCRYPTION_KEY (base64, 32 bajtů), jinak ze souboru, který se
 * při prvním spuštění vytvoří s právy jen pro vlastníka. Kopie databáze bez klíče
 * tedy tokeny neprozradí.
 */
export class TokenCipher {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('Klíč pro šifrování tokenů musí mít 32 bajtů.');
    this.#key = key;
  }

  static async load(options: { envKey: string | null; keyFile: string }): Promise<TokenCipher> {
    if (options.envKey) return new TokenCipher(Buffer.from(options.envKey, 'base64'));
    try {
      return new TokenCipher(Buffer.from((await readFile(options.keyFile, 'utf8')).trim(), 'base64'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const key = randomBytes(32);
    await mkdir(dirname(options.keyFile), { recursive: true });
    await writeFile(options.keyFile, key.toString('base64'), { mode: 0o600, flag: 'wx' });
    await chmod(options.keyFile, 0o600);
    return new TokenCipher(key);
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
  }

  decrypt(value: string): string {
    const [version, iv, tag, data] = value.split('.');
    if (version !== 'v1' || !iv || !tag || !data) throw new Error('Neznámý formát zašifrovaného tokenu.');
    const decipher = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }
}
