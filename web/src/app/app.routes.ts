import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./library/library-page').then((m) => m.LibraryPage), title: 'Knihovna' },
  { path: 'videos/:id', loadComponent: () => import('./video/video-page').then((m) => m.VideoPage), title: 'Video' },
  { path: 'search', loadComponent: () => import('./search/search-page').then((m) => m.SearchPage), title: 'Hledat' },
  { path: '**', redirectTo: '' },
];
