import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { safeNext } from '../core/auth';

/**
 * Přihlášení na server dostupný zvenku. Skryté pole se jménem a `autocomplete` umožní
 * správci hesel Chromu heslo uložit a na dalších počítačích se stejným profilem ho vyplnit.
 */
@Component({
  selector: 'app-login-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="login">
      <h1>Přihlášení</h1>
      <p class="muted">Server je dostupný i z jiných počítačů, proto chce heslo (<code>APP_PASSWORD</code> v <code>server/.env</code>). Přihlášení vydrží 90 dní.</p>
      <form (submit)="$event.preventDefault(); login(password.value)">
        <input type="text" name="username" value="knowledge-engine" autocomplete="username" hidden />
        <label>
          Heslo
          <input #password type="password" name="password" autocomplete="current-password" required autofocus />
        </label>
        <button type="submit" class="btn btn-primary" [disabled]="busy()">Přihlásit</button>
      </form>
      @if (error(); as e) { <p class="notice error" role="alert">{{ e }}</p> }
    </section>
  `,
  styles: `
    .login { max-width: 26rem; margin: 3rem auto; }
    form { display: grid; gap: 0.75rem; justify-items: start; margin-top: 1rem; }
    label { display: grid; gap: 0.25rem; width: 100%; font-weight: 600; }
    input[type='password'] { font: inherit; padding: 0.5rem 0.625rem; border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
  `,
})
export class LoginPage {
  readonly #api = inject(ApiService);
  readonly #router = inject(Router);
  readonly next = input<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async login(password: string): Promise<void> {
    if (!password) return;
    this.busy.set(true);
    try {
      await this.#api.login(password);
      await this.#router.navigateByUrl(safeNext(this.next()));
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
