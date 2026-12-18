/**
 * icons.js — original, dependency-free inline SVG icons.
 * Keeping icons in one module means new views can reuse them without an icon font.
 */

const P = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.2M12 19.8V22M4.93 4.93l1.56 1.56M17.51 17.51l1.56 1.56M2 12h2.2M19.8 12H22M4.93 19.07l1.56-1.56M17.51 6.49l1.56-1.56"/>',
  moon: '<path d="M20.8 13.2A8.7 8.7 0 1 1 10.8 3.2a7 7 0 0 0 10 10z"/>',
  home: '<path d="M3 10.7 12 3.2l9 7.5"/><path d="M5.5 9.4V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9.4"/><path d="M9.5 21v-6h5v6"/>',
  layers: '<path d="m12 2.5 9.5 4.7L12 12 2.5 7.2 12 2.5z"/><path d="m2.5 12 9.5 4.7 9.5-4.7"/><path d="m2.5 16.8 9.5 4.7 9.5-4.7"/>',
  calendar: '<rect x="3" y="4.5" width="18" height="17" rx="3"/><path d="M16 2.5v4M8 2.5v4M3 10h18"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01"/>',
  sliders: '<path d="M4 21v-6.5M4 10.5V3M12 21v-8.5M12 8.5V3M20 21v-4.5M20 12.5V3"/><path d="M1.5 14.5h5M9.5 8.5h5M17.5 16.5h5"/>',
  play: '<path d="M7.5 4.6v14.8a.8.8 0 0 0 1.2.7l12-7.4a.8.8 0 0 0 0-1.4l-12-7.4a.8.8 0 0 0-1.2.7z" fill="currentColor" stroke="none"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  upload: '<path d="M12 16V3.5M7.5 8 12 3.5 16.5 8"/><path d="M4 15.5v3A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5v-3"/>',
  download: '<path d="M12 3.5V16M7.5 11.5 12 16l4.5-4.5"/><path d="M4 15.5v3A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5v-3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m4.5 12.5 4.8 4.8L19.5 7"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20.5 20.5-4-4"/>',
  trash: '<path d="M3.5 6.5h17M9 6.5v-2a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M18.5 6.5l-.9 13a2 2 0 0 1-2 1.8H8.4a2 2 0 0 1-2-1.8l-.9-13"/><path d="M10 11v5.5M14 11v5.5"/>',
  fileText: '<path d="M14 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z"/><path d="M14 2.5V8h5.5M8.5 13h7M8.5 17h4.5"/>',
  clipboard: '<rect x="8" y="2.5" width="8" height="4.2" rx="1.3"/><path d="M16 4.6h2a2 2 0 0 1 2 2V19.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6.6a2 2 0 0 1 2-2h2"/><path d="M8 11.5h8M8 15.5h5.5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4.2l2 2.2H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  sparkles: '<path d="m12 3 1.9 5.4L19.3 10l-5.4 1.6L12 17l-1.9-5.4L4.7 10l5.4-1.6L12 3z"/><path d="m19 15.5.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8.8-1.9z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.2V12l3.2 2"/>',
  flame: '<path d="M12 22c3.9 0 7-2.8 7-7 0-2.7-1.4-5.2-4.1-7.5-.3 1.4-1 2.6-2.1 3.4.2-2.6-.8-5.4-3.8-8-1 3.2-4 5.6-4 10.4C5 18.8 8 22 12 22z"/>',
  circleCheck: '<circle cx="12" cy="12" r="9"/><path d="m8.2 12.2 2.6 2.6 5-5.3"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4.5M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5h.01"/>',
  eye: '<path d="M2.2 12S5.8 5.3 12 5.3 21.8 12 21.8 12 18.2 18.7 12 18.7 2.2 12 2.2 12z"/><circle cx="12" cy="12" r="3"/>',
  arrowLeft: '<path d="M20 12H4M10 6l-6 6 6 6"/>',
  arrowRight: '<path d="M4 12h16M14 6l6 6-6 6"/>',
  arrowUp: '<path d="M12 20V4M6 10l6-6 6 6"/>',
  arrowDown: '<path d="M12 4v16M6 14l6 6 6-6"/>',
  rotateCcw: '<path d="M3.5 12a8.5 8.5 0 1 0 2.8-6.3L3 8.5"/><path d="M3 3.5v5h5"/>',
  bookOpen: '<path d="M2.5 4.5h6.7a2.8 2.8 0 0 1 2.8 2.8v13a2.4 2.4 0 0 0-2.4-2.4H2.5z"/><path d="M21.5 4.5h-6.7a2.8 2.8 0 0 0-2.8 2.8v13a2.4 2.4 0 0 1 2.4-2.4h7.1z"/>',
  hardDrive: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"/>',
  shield: '<path d="M12 22s8-3.8 8-9.8V5.2L12 2.3 4 5.2v7c0 6 8 9.8 8 9.8z"/><path d="m8.8 12 2.2 2.2 4.2-4.4"/>',
  share: '<path d="M12 15.5V3.5M8 7.5l4-4 4 4"/><path d="M5 12.5v6.5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6.5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m3.5 17 5-4.5 3.5 3 3-2.5 5.5 4.5"/>',
  list: '<path d="M8.5 6.5h12M8.5 12h12M8.5 17.5h12"/><path d="M3.8 6.5h.01M3.8 12h.01M3.8 17.5h.01"/>',
  wifiOff: '<path d="M3 3l18 18M8.6 15.6a5 5 0 0 1 6.8 0M5.2 12.2a10 10 0 0 1 4-2.3M12 5.3a13 13 0 0 1 6.8 2.1M18.8 9.6a13 13 0 0 1 1.6 1.3M12 19h.01"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.2a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.2a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.2a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.2a1.7 1.7 0 0 0-1.4 1z"/>',
  cloud: '<path d="M17.5 19H7a5 5 0 0 1-.8-9.94 7 7 0 0 1 13.4 1.9A4 4 0 0 1 17.5 19z"/>',
  cloudUpload: '<path d="M17.5 16.5H7a4.5 4.5 0 0 1-.7-8.95 6.5 6.5 0 0 1 12.45 1.7 3.7 3.7 0 0 1 1.4 7.1"/><path d="M12 20v-7M9 15.5l3-3 3 3"/>',
  shuffle: '<path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/>',
  barChart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1.2"/><rect x="14" y="4" width="4" height="16" rx="1.2"/>',
  bell: '<path d="M18 8.5a6 6 0 0 0-12 0c0 7-3 7.5-3 9.5h18c0-2-3-2.5-3-9.5z"/><path d="M9.8 21h4.4"/>',
  externalLink: '<path d="M14 3h7v7M21 3l-9 9"/><path d="M10 6H5.5A2.5 2.5 0 0 0 3 8.5v10A2.5 2.5 0 0 0 5.5 21h10a2.5 2.5 0 0 0 2.5-2.5V14"/>',
};

/** Return an inline SVG icon. Icons inherit currentColor. */
export function icon(name, className = '', size = 24) {
  const body = P[name] || P.info;
  return `<svg class="icon${className ? ` ${className}` : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** Brand mark: a small stack of cards with an amber spark. */
export function brandMark(className = '') {
  return `<svg class="brand-mark${className ? ` ${className}` : ''}" width="34" height="34" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="lm-brand" x1="4" y1="2" x2="36" y2="38" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#6D5DF7"/><stop offset="1" stop-color="#3A2FB0"/>
      </linearGradient>
    </defs>
    <rect width="40" height="40" rx="12" fill="url(#lm-brand)"/>
    <rect x="9.5" y="13.2" width="16.5" height="20" rx="4" transform="rotate(-10 9.5 13.2)" fill="#fff" opacity=".42"/>
    <rect x="14" y="10.5" width="16.5" height="20" rx="4" fill="#fff"/>
    <rect x="17.6" y="15" width="9.3" height="2.1" rx="1.05" fill="#5B4FE9"/>
    <rect x="17.6" y="19.2" width="6.2" height="2.1" rx="1.05" fill="#B9B3F7"/>
    <circle cx="29.8" cy="10.2" r="5.4" fill="#FFC14D"/>
    <circle cx="29.8" cy="10.2" r="8" fill="#FFC14D" opacity=".2"/>
  </svg>`;
}
