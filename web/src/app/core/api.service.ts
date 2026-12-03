import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  ApiConfig,
  ImportResponse,
  LibraryItem,
  SearchResponse,
  Segment,
  SegmentCorrection,
  VideoDetail,
} from './api.types';

@Injectable({ providedIn: 'root' })
export class ApiService {
  readonly #http = inject(HttpClient);

  config(): Promise<ApiConfig> {
    return firstValueFrom(this.#http.get<ApiConfig>('/api/config'));
  }

  library(): Promise<LibraryItem[]> {
    return firstValueFrom(this.#http.get<{ items: LibraryItem[] }>('/api/library')).then((r) => r.items);
  }

  importVideo(url: string): Promise<ImportResponse> {
    return firstValueFrom(this.#http.post<ImportResponse>('/api/imports', { url }));
  }

  video(id: string): Promise<VideoDetail> {
    return firstValueFrom(this.#http.get<VideoDetail>(`/api/videos/${encodeURIComponent(id)}`));
  }

  retry(id: string): Promise<ImportResponse> {
    return firstValueFrom(this.#http.post<ImportResponse>(`/api/videos/${encodeURIComponent(id)}/retry`, {}));
  }

  correctSegment(id: string, correction: SegmentCorrection): Promise<Segment> {
    return firstValueFrom(
      this.#http.put<{ segment: Segment }>(`/api/segments/${encodeURIComponent(id)}/correction`, correction),
    ).then((r) => r.segment);
  }

  revertSegment(id: string): Promise<Segment> {
    return firstValueFrom(
      this.#http.delete<{ segment: Segment }>(`/api/segments/${encodeURIComponent(id)}/correction`),
    ).then((r) => r.segment);
  }

  search(q: string): Promise<SearchResponse> {
    return firstValueFrom(this.#http.get<SearchResponse>('/api/search', { params: new HttpParams().set('q', q) }));
  }
}

/** Čitelná hláška z chyby API (server vrací `{ error: { code, message } }`). */
export function errorMessage(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    const message = (error.error as { error?: { message?: string } } | null)?.error?.message;
    if (message) return message;
    if (error.status === 0) return 'Server není dostupný.';
    return `Chyba ${error.status}.`;
  }
  return error instanceof Error ? error.message : 'Neznámá chyba.';
}
