# Lumen — Obsidian Flashcards PWA

A calm, offline-ready flashcard app for studying **Obsidian Markdown notes** on iPhone and iPad. Import `.md` files (or paste Markdown), review in **Morning** and **Evening** sessions, and let a custom **four-color adaptive scheduler** decide what comes next.

No build step, no backend, no account. Everything is plain HTML, CSS and ES modules, and all data stays on your device (IndexedDB with a `localStorage` fallback).

---

## Quick start

```powershell
# from the folder that contains index.html
python -m http.server 8080
# open http://localhost:8080
```

> Do not open `index.html` directly as a `file://` URL: ES modules, KaTeX font loading and the service worker need `http://` or `https://`.

To try it immediately, tap **Try a sample deck** on the Home screen, or choose **Import flashcards** and drop in a few `.md` notes from your vault.

---

## What is in this MVP

### Import and parsing
- **Files:** tap to pick one or many `.md` / `.markdown` / `.txt` files; drag and drop on desktop; a separate **Choose a folder** picker for folder-based imports.
- **Paste text:** paste Markdown from Obsidian and optionally provide a deck name (use `/` to create sub-decks).
- **Deck hierarchy:**
  1. a `flashcards/...` tag in frontmatter (`tags: [flashcards/Course/Topic]`) or on its own line (`#flashcards/Course/Topic`),
  2. otherwise the pasted deck name field,
  3. otherwise the folder path + note name (`Imported/<note name>` for a plain file pick).
- **Card syntax:**
  - Q/A style — question line(s), a line containing only `?`, then answer line(s); cards are separated by blank lines.
  - Inline style — `Front :: Back`, one card per line.
  - `<!--SR:!2026-12-19,3,250-->` comments are stripped. If **Use existing SR schedule comments** is on, *new* cards inherit that due date, interval and ease from Obsidian. Cards already in Lumen always keep their in-app progress.
- **Re-importing is safe:** card IDs are stable hashes of source + content, so unchanged cards keep their scheduling; edited/new cards are added and removed cards disappear from queues.
- **Rendering:** Markdown formatting, lists (nested too), tables, blockquotes, fenced code, `[[wikilinks]]` (non-clickable), `![[attachments]]` (shown as chips — attachments are not imported), `$…$`, `$$…$$`, `\(...\)`, `\[...\]` via a **local KaTeX bundle**, and sanitized inline `<svg>` diagrams. Raw HTML is escaped and KaTeX runs with `trust:false`.
- **Bundle size:** KaTeX is vendored under `vendor/katex/` (MIT licence included) with WOFF2 fonts only, so formulas render offline with zero third-party requests.

### Deck tree, queues and review sessions
- **Decks tab:** expandable/collapsible tree with **Due / New / Total** counts per deck and sub-deck. Tap a play button to review one deck, or use **Select** to combine any decks/sub-decks.
- **Home:** two large quick-launch cards — **Morning Session** (warm amber) and **Evening Session** (calm indigo). One tap launches exactly that queue; there are no extra setup screens.
- **Plan tab:** assign whole decks, sub-decks, or individual cards to Morning or Evening. Deck checkboxes are tri-state (checked / partial / unchecked). Individual cards are searchable. A quick JSON/text schedule importer replaces both queues at once.
- **Session screen:** minimal top progress bar, 3D card flip, tap anywhere to flip (real links stay clickable), four thumb-friendly color buttons with live previews, swipe gestures, keyboard support, summary screen.
  - Tap = flip. Tap again = back to question.
  - Swipe **left = Red**, **right = Yellow**, **down = Orange**, **up = Green**. Vertical swipes are automatically disabled on long answers so reading/scrolling wins; sideways swipes and buttons still work.
  - Keyboard: `Space` / `Enter` flip, `1–4` or arrow keys rate, `Esc` exits.
- **Empty/caught-up states:** sessions include due and new cards. If a queue exists but nothing is due, you can choose **Study N cards ahead**.

### Custom four-color scheduler (v2)
| Button | Meaning | Seed interval on a new/reset card | Preview examples |
|---|---|---|---|
| 🔴 **Red — Forgot** (Complete blank) | Remembered nothing | **No interval** — pushed to Evening (see rules below) | `Tonight`, `Tomorrow evening` |
| 🟠 **Orange — Hard** (Barely knew it) | Only a tiny part / struggled | **+1 day** | `1 day` |
| 🟡 **Yellow — Almost** (Minor error) | Missed a detail, formula or phrasing | **+2 days** | `2 days` |
| 🟢 **Green — Perfect** | Recalled completely and accurately | **+4 days** | `4 days` |

After the first successful review, intervals evolve from each card's ease and consecutive Greens, and from per-deck tuning. See [Scheduler details](#scheduler-details) below.

**Red rules (strict):**
- Red in a **Morning Session** → pushed to **today's Evening Session** (`Tonight`). The card is removed from Morning immediately and does not reappear in that session.
- Red in an **Evening Session** → pushed to **tomorrow's Evening Session** (`Tomorrow evening`).
- In a **deck/combined session**, Red behaves like Morning before **17:00 local time** (`Tonight`) and like Evening at/after 17:00 (`Tomorrow evening`). Change `EVENING_START_HOUR` in `js/scheduler.js` to taste.
- A Red push works **even if the card's deck is not assigned to Evening**: the card is reserved in `card.srs.pendingQueue = 'evening'` with `due = target day`. This layer is separate from your regular queue plan, so it lasts only until the card is reviewed again.
- Once you rate that card again (Orange/Yellow/Green), the Evening reservation is cleared and its schedule restarts from `1 / 2 / 4` days. Rating it Red again in Evening schedules it for the next Evening.

### Deck tuning
**Settings → Scheduling by deck** lets you adjust two things per subject or sub-deck:
- **Ease multiplier:** `0.5×`, `0.75×`, `1.0×`, `1.25×`, `1.5×` (default `1.0×`).
- **Max interval:** 30 days, 60 days, 90 days, 6 months, 1 year, 18 months, 2 years, or 3 years (default `1 year`).

Sub-decks inherit each field independently from the nearest tuned parent; expand a course to tune a specific sub-deck. **Reset** returns a deck to inherited defaults. Tuning changes affect the next ratings immediately; existing due dates are untouched. Seed intervals (`1 / 2 / 4`) are fixed and are not multiplied by tuning.

Example sequences for repeated Green ratings:

| Tuning | Green sequence (days) |
|---|---|
| Default (`1.0×`, max 365) | `4 → 12 → 41 → 157 → 365 → 365…` |
| Slower (`0.75×`, max 90) | `4 → 9 → 23 → 66 → 90 → 90…` |
| Faster (`1.25×`, max 365) | `4 → 15 → 64 → 307 → 365 → 365…` |

---

## Scheduler details

The scheduler lives in **`js/scheduler.js`** and is pure and easy to test (`simulateReview(srs, rating, context)`).

### State on each card
`card.srs` stores: `due` (local `YYYY-MM-DD`), `interval` (days, `0` = new/reset), `ease` (stability/growth multiplier, starts at `2.5`), `reps` (consecutive non-Red reviews), `reviews` (lifetime ratings; `0` = new), `lapses` (Red count), `greenStreak` (consecutive Greens), `pendingQueue` (`'evening'` for a Red push, else `null`), `lastReview`, `lastRating`.

### Ease updates
Ease is clamped to **1.30–3.00**:

| Rating | Ease change | Green streak | Pending queue |
|---|---|---|---|
| Red | `−0.20` | reset to 0 | set to `'evening'` |
| Orange | `−0.12` | reset to 0 | cleared |
| Yellow | `0` | reset to 0 | cleared |
| Green | `+0.08` | `+1` | cleared |

### Interval transition
For a brand-new card or a card reset by Red (`interval <= 0`):
`Orange = 1`, `Yellow = 2`, `Green = 4` days.

Otherwise, with previous interval `I`, card ease `E` after this rating's ease update, tuning multiplier `M`, and `maxInterval = X`:

```
Orange:  growth = max(1.15, E × 0.55) × M
Yellow:  growth = E × 0.85 × M
Green:   growth = E × (1 + 0.12 × min(previousGreenStreak, 4)) × M

nextInterval = min(X, max(I + 1, round(I × growth)))
```

The `I + 1` floor means even heavily slowed decks still advance at least one day, while the cap `X` keeps cards from disappearing for years. The consecutive-Green bonus rewards consistently perfect recall progressively: +0%, +12%, +24%, +36%, then +48% from the fifth straight Green onward.

This is deliberately a blend of familiar methods:
- **SM-2:** multiplicative interval growth and an ease factor adjusted by performance.
- **FSRS-style stability:** the interval acts as memory stability; ease rises on easy successes and falls on lapses, and ratings map to distinct growth speeds.
- **Leitner-like reset:** Red resets the box (`interval = 0`, streak = 0) and schedules a same-day-or-next-day Evening re-check.

### Morning / Evening push semantics
`getQueueSession(queue)` in `js/store.js` layers Red pushes over the regular plan:

- **Evening queue:** includes its regular decks/cards **plus** any card with `pendingQueue === 'evening'` once its target day has arrived (`due <= today`). If its deck is not assigned to Evening, the Plan view labels it **“Pushed by Red”** and the Home Evening card counts it under “pushed by Red”.
- **Morning queue:** excludes every card with `pendingQueue === 'evening'`. So a Red card reviewed in the Morning Session is never counted or launched again in the same morning queue.
- Pending cards for tomorrow are not pulled into tonight's Evening session early; they wait for their target day.
- A standalone deck/combined review still sees all due cards in the chosen decks (including a Red card due today, if you deliberately open that deck before Evening). Rating it with any color clears the reservation.

### Previews
`previewIntervals(srs, { today, now, sessionKind, tuning })` runs the same pure transition for all four colors and formats the result. The session screen labels Red by actual target (`Tonight` or `Tomorrow evening`) and the others by interval (`1 day`, `12 days`, `2.4 mo`, `1.2 yr`). Because previews use the live card state, session type, and deck tuning, they update automatically as cards evolve.

---

## Project structure

```
flashcards-pwa/
├── index.html                  App shell, iOS/PWA meta tags, local KaTeX + CSS hooks
├── manifest.webmanifest        Installable PWA manifest + Morning/Evening shortcuts
├── sw.js                       Offline app-shell service worker (network-first, cache fallback)
├── .nojekyll                   Tells GitHub Pages to serve files as-is
├── README.md
├── css/
│   └── styles.css              Design system, light/dark, Morning/Evening session themes
├── js/
│   ├── main.js                 Boot, tabs, global actions, theme & chrome colour, backups
│   ├── store.js                State, derived decks, queues, Red pushes, tuning, backup validation
│   ├── scheduler.js            Pure four-color scheduler, dates, previews
│   ├── parser.js               Obsidian Markdown parser, sample deck, schedule importer
│   ├── markdown.js             Safe Markdown + KaTeX + SVG renderer
│   ├── storage.js              IndexedDB + localStorage fallback with timestamped envelopes
│   ├── ui.js                   Toasts, accessible modal, confirm/alert dialogs
│   ├── modals.js               Import flashcards + Import schedule controllers
│   ├── icons.js                Inline SVG icon set and brand mark
│   ├── utils.js                Formatting, hashing, slug helpers
│   └── views/
│       ├── home.js             Dashboard and Morning/Evening quick launch
│       ├── decks.js            Expandable deck tree and multi-select review
│       ├── plan.js             Queue planner (decks + searchable individual cards)
│       ├── settings.js         Appearance, deck tuning, library, backup, reset
│       └── session.js          Study overlay: flip, previews, swipe/tap/keyboard, summary
├── vendor/katex/               Local KaTeX 0.16.22 (JS, CSS, WOFF2 fonts, MIT licence)
├── icons/                      App icons, maskable icon, Apple touch icon, shortcut icons, SVG
└── tests/
    ├── test.html               Open over HTTP to run the browser test runner
    └── tests.js                41 pure-module tests (optional live fixtures skipped if absent)
```

### Where state lives
- **IndexedDB** (`lumen-flashcards` → `kv` → `state`) is primary; **localStorage** (`lumen-state-v1`) is a fallback. Both store `{ savedAt, data }` and the newest copy wins on load.
- `lumen-theme` in localStorage mirrors the theme for a flash-free first paint.
- State version is **2**; older v1 data and backups are migrated (`again/hard/good/easy` → `red/orange/yellow/green`) on load.
- `reviewLog` stores 5,000 recent reviews for the “Reviewed today” count and streak.
- **Settings → Backup → Export backup** saves the entire state (cards, progress, queues, tuning) as JSON; Restore asks for confirmation before replacing everything. On phones it uses the native share sheet when available.
- Data is per origin/device. Clearing Safari website data or deleting the home-screen app's data removes it unless you exported a backup.

---

## Schedule import

**Plan → Import schedule** replaces both queues. It accepts JSON or plain text. Decks resolve by id, full display path, course, or a unique leaf name. Prefix a single card with `card:` (text) or put its id/front text in `cards` (JSON).

Plain text:

```
Morning:
- Analysis II / 04 Partial Derivatives and Differentiability
- STM / 00 Introduction
- card: What is entropy?

Evening:
- Physics II / 02 Gauss
```

JSON:

```json
{
  "morning": {
    "decks": [
      "Analysis II / 04 Partial Derivatives and Differentiability",
      "STM / 00 Introduction"
    ],
    "cards": ["What is entropy?"]
  },
  "evening": {
    "decks": ["Physics II / 02 Gauss"],
    "cards": []
  }
}
```

A queue may also be a plain array (`"evening": ["Physics II"]`). Unknown or ambiguous references are listed before anything is applied; fix them and apply again. The **Use example** buttons fill the box with a valid plan for your current decks.

---

## Hosting for free

Everything is static. Deploy **only the contents of this `flashcards-pwa` folder** — do not publish your whole Obsidian vault, because your vault contains your private notes and isn't needed by the app.

### GitHub Pages (recommended, step-by-step)
1. Create a new **public** repository on GitHub (for example `lumen-cards`). A public repo is required for free GitHub Pages; the app itself contains no user data.
2. On your computer, copy the **contents** of `flashcards-pwa/` (not the parent vault folder) into a clone of that repository, so `index.html` sits at the repo root.
3. Commit and push:
   ```powershell
   git add .
   git commit -m "Add Lumen flashcards PWA"
   git push -u origin main
   ```
4. In the repository: **Settings → Pages → Build and deployment**. Choose **Deploy from a branch**, branch **main**, folder **/(root)**, then **Save**.
5. Wait a minute or two for the Actions/Pages deployment to finish. Your app is at:
   `https://<your-username>.github.io/<repo-name>/`
   (or `https://<your-username>.github.io/` if you used the `<username>.github.io` repo).
6. Open that HTTPS URL on your iPhone/iPad and install it (below). All paths and the manifest use relative URLs, so sub-path hosting works, and `.nojekyll` keeps vendor files untouched.

To update later, push the changed files. The service worker is **network-first**, so online launches get fresh files automatically; if you added or removed files in `sw.js`'s precache list, bump `CACHE_NAME` (for example `lumen-shell-v1.0.1`).

### Netlify (drag-and-drop or Git)
- **Fastest:** go to [app.netlify.com/drop](https://app.netlify.com/drop) and drag the `flashcards-pwa` folder onto the page. Netlify gives you an HTTPS URL immediately.
- **Git-connected:** New site → import the repository → leave build command empty and set publish directory to `flashcards-pwa` (or `.` if the repo root is the app folder). Deploy.

### Vercel
1. Push the app folder to GitHub as above.
2. In Vercel: **Add New → Project**, import the repository.
3. Framework preset: **Other**. Root directory: `flashcards-pwa` if the repo also contains the vault (or `./` if the repo root is the app). Leave build command and output directory at their defaults (no build is needed). Deploy.

### Local network testing on a phone
`python -m http.server` on your computer works for desktop testing at `http://localhost:8080`. For a real iPhone/iPad test with service worker/offline support you need **HTTPS** (or `localhost` on that device, which isn't your computer), so use a free host above, or a tunnel such as Cloudflare Tunnel/ngrok pointing at your local server.

---

## Install on iPhone and iPad (Safari)

1. On iPhone or iPad, open your deployed **HTTPS** URL in **Safari** (not Chrome or Firefox — only Safari can add a web app to the Home Screen on iOS/iPadOS).
2. Tap the **Share** button (square with an up arrow) in the toolbar.
3. Scroll down and tap **Add to Home Screen**.
4. Keep the name **Lumen** (or rename it), then tap **Add**.
5. Launch Lumen from its new Home Screen icon. It opens full screen (standalone), uses the Lumen icon, and should show no Safari address bar.
6. Do one full launch while online so the service worker can cache the app shell. After that, the Home, Decks, Plan, Settings and study screens work offline; import/plan/review without a connection. On iOS you can also long-press the Lumen icon to use the **Morning** and **Evening** quick actions (PWA shortcuts).

**First run tip:** open the installed app → **Import flashcards** → choose the notes from Files (iCloud Drive/Obsidian folder) or paste Markdown → go to **Plan** to assign Morning/Evening decks → back to **Home** and tap a session. Export a backup from **Settings** before changing devices or clearing Safari data.

---

## Run the module tests

Serve the app folder and open `/tests/test.html`:

```powershell
python -m http.server 8080
# open http://localhost:8080/tests/test.html
```

Expected shipped result: **41 passed · 1 skipped** (scheduler math, Red/Morning/Evening transitions, tuning sequences, previews, parser, schedule importer, Markdown/KaTeX/XSS/SVG safety). The skipped test is the optional live-fixture check; if you temporarily add real notes to `tests/fixtures/` (`a04.md`, `fsm05.md`, `p02.md`, `stm00.md`, `tmm05.md`), it runs those too.

---

## Ideas for the next iterations
The code is split so these can be added without touching the scheduler core:
- **Statistics/heatmap:** read `state.reviewLog` (`d`, `r`, `c`) and build charts in a new view.
- **Custom filters/limits:** extend `getQueueSession()` in `store.js` (e.g., daily new-card cap, tag filters) before sorting.
- **Images/audio:** attachments currently become Markdown chips; store blobs in IndexedDB and render `![[file]]` embeds from a blob URL map in `markdown.js`.
- **Cloze deletions / more card syntaxes:** extend `extractCards()` in `parser.js`.
- **Alternative scheduler modes:** keep `simulateReview()` pure and add presets around the constants at the top of `scheduler.js`.
- **New tab:** add the view module under `views/`, register it in `TABS` and `renderCurrentView()` in `main.js`, and an `[data-action]` button where needed.

---

## Licences and privacy
- App code in this folder is yours to use and modify.
- KaTeX 0.16.22 is bundled under `vendor/katex/` under the MIT License (`vendor/katex/LICENSE`).
- Lumen makes **no network requests** for your notes, fonts, analytics or syncing; imported content is processed entirely in your browser and stored locally.
