import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./library/library-page').then((m) => m.LibraryPage), title: 'Knihovna' },
  { path: 'videos/:id', loadComponent: () => import('./video/video-page').then((m) => m.VideoPage), title: 'Video' },
  { path: 'search', loadComponent: () => import('./search/search-page').then((m) => m.SearchPage), title: 'Hledat' },
  { path: 'today', loadComponent: () => import('./today/today-page').then((m) => m.TodayPage), title: 'Dnes' },
  { path: 'preview/:youtubeId', loadComponent: () => import('./goals/preview-page').then((m) => m.PreviewPage), title: 'Náhled videa' },
  { path: 'goals', loadComponent: () => import('./goals/goals-page').then((m) => m.GoalsPage), title: 'Cíle' },
  { path: 'feed', loadComponent: () => import('./feed/feed-page').then((m) => m.FeedPage), title: 'Pro tebe' },
  { path: 'overview', loadComponent: () => import('./overview/overview-page').then((m) => m.OverviewPage), title: 'Můj přehled' },
  { path: 'map', loadComponent: () => import('./map/map-page').then((m) => m.MapPage), title: 'Mapa témat' },
  { path: 'overview/:id', loadComponent: () => import('./overview/topic-page').then((m) => m.TopicPage), title: 'Téma' },
  { path: 'discover', loadComponent: () => import('./discover/discover-page').then((m) => m.DiscoverPage), title: 'Objevuj' },
  { path: 'usage', loadComponent: () => import('./usage/usage-page').then((m) => m.UsagePage), title: 'Útrata' },
  { path: 'login', loadComponent: () => import('./login/login-page').then((m) => m.LoginPage), title: 'Přihlášení' },
  { path: '**', redirectTo: '' },
];
