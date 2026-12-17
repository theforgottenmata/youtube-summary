import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';

/**
 * Server s heslem (`APP_PASSWORD`) odpoví 401 AUTH_REQUIRED, když relace chybí nebo vypršela:
 * přesměrujeme na přihlášení a po něm zpět na stránku, kde byl uživatel.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const router = inject(Router);
  return next(req).pipe(
    catchError((error: unknown) => {
      const code = error instanceof HttpErrorResponse ? (error.error as { error?: { code?: string } } | null)?.error?.code : null;
      if (code === 'AUTH_REQUIRED' && !router.url.startsWith('/login')) {
        void router.navigate(['/login'], { queryParams: { next: router.url } });
      }
      return throwError(() => error);
    }),
  );
};

/** Jen cesty v rámci aplikace (ne `//cizi.web`), aby se přihlášení nedalo zneužít k přesměrování ven. */
export function safeNext(value: string | null): string {
  return value && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/login') ? value : '/';
}
