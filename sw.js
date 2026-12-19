/*
 * sw.js — Lumen's offline app shell.
 *
 * Strategy: network-first, offline-fallback.
 *   - Online: always fetch the latest app files and refresh their cache copy,
 *     so updates appear on the next launch without bumping CACHE_NAME.
 *   - Offline: navigations fall back to the cached index.html (also covering
 *     PWA shortcut URLs such as ./?session=morning); assets come from the
 *     precached offline shell.
 *
 * Bump CACHE_NAME (for example v1.0.1) when you add or remove precached files
 * so installed PWAs replace the old offline shell on their next launch.
 */

const CACHE_NAME = 'lumen-shell-v1.4.2';
const PRECACHE = [
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './js/assets.js',
  './js/backupUi.js',
  './js/calendarExport.js',
  './js/calendarModel.js',
  './js/cardMoveModal.js',
  './js/examModel.js',
  './js/examPlanModal.js',
  './js/extraPlanModal.js',
  './js/extraPlanUi.js',
  './js/extraPlans.js',
  './js/github.js',
  './js/icons.js',
  './js/importers.js',
  './js/main.js',
  './js/markdown.js',
  './js/merge.js',
  './js/modals.js',
  './js/morningChooser.js',
  './js/morningPicker.js',
  './js/obsidian.js',
  './js/parser.js',
  './js/reminders.js',
  './js/scheduler.js',
  './js/sessionPrefs.js',
  './js/sessionResume.js',
  './js/statsModel.js',
  './js/storage.js',
  './js/store.js',
  './js/studyLimits.js',
  './js/sync.js',
  './js/tuningPresets.js',
  './js/ui.js',
  './js/utils.js',
  './js/views/calendar.js',
  './js/views/cards.js',
  './js/views/decks.js',
  './js/views/home.js',
  './js/views/plan.js',
  './js/views/session.js',
  './js/views/settings.js',
  './js/views/stats.js',
  './vendor/katex/katex.min.js',
  './vendor/katex/katex.min.css',
  './vendor/katex/fonts/KaTeX_AMS-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Caligraphic-Bold.woff2',
  './vendor/katex/fonts/KaTeX_Caligraphic-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Fraktur-Bold.woff2',
  './vendor/katex/fonts/KaTeX_Fraktur-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Main-Bold.woff2',
  './vendor/katex/fonts/KaTeX_Main-BoldItalic.woff2',
  './vendor/katex/fonts/KaTeX_Main-Italic.woff2',
  './vendor/katex/fonts/KaTeX_Main-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Math-BoldItalic.woff2',
  './vendor/katex/fonts/KaTeX_Math-Italic.woff2',
  './vendor/katex/fonts/KaTeX_SansSerif-Bold.woff2',
  './vendor/katex/fonts/KaTeX_SansSerif-Italic.woff2',
  './vendor/katex/fonts/KaTeX_SansSerif-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Script-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Size1-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Size2-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Size3-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Size4-Regular.woff2',
  './vendor/katex/fonts/KaTeX_Typewriter-Regular.woff2',
  './icons/apple-touch-icon.png',
  './icons/favicon-16.png',
  './icons/favicon-32.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/shortcut-evening.png',
  './icons/shortcut-morning.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // App pages / navigation requests: prefer the network, fall back to the shell.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match('./index.html').then((cached) => cached || Response.error()))
    );
    return;
  }

  // Static assets: network-first, falling back to the precached copy offline.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || Response.error()))
  );
});
