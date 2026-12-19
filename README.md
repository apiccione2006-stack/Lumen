# Lumen — Obsidian Flashcards PWA

A calm, offline-ready flashcard app for studying **Obsidian Markdown notes** on iPhone, iPad and desktop. Import `.md` files (or paste Markdown), review in **Morning** and **Evening** sessions, see your daily history and plan extra reviews ahead in **Calendar**, and let a custom **four-color adaptive scheduler** decide what comes next.

No build step, no Lumen backend, no account. Everything is plain HTML, CSS and ES modules. By default all data stays on your device (IndexedDB with a `localStorage` fallback); an optional **Cloud sync** feature can keep a PC and phone aligned through your own private GitHub repository (`lumen-sync.json`).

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
- **Files:** tap to pick one or many `.md` / `.markdown` / `.txt` notes, `.csv` / `.tsv` / Anki text exports, and image/audio attachments; drag and drop on desktop; a separate **Choose a folder** picker imports notes plus nearby attachments in one go.
- **CSV / TSV / Anki text:** first column = Front, second = Back, optional third = Folder when it looks like a path (`Geography::Europe`, `Analysis / Limits`, `#flashcards/...`); other third columns (Anki tags) are ignored. Anki `#separator` headers, HTML tags, `<br>` and entities are cleaned before Markdown rendering.
- **Paste text:** paste Markdown from Obsidian and optionally provide a deck name (use `/` to create sub-decks).
- **Deck hierarchy:**
  1. a `flashcards/...` tag in frontmatter (`tags: [flashcards/Course/Topic]`) or on its own line (`#flashcards/Course/Topic`),
  2. otherwise the pasted deck name field,
  3. otherwise the folder path + note name (`Imported/<note name>` for a plain file pick).
- **Card syntax:**
  - Q/A style — question line(s), a line containing only `?`, then answer line(s); cards are separated by blank lines.
  - Inline style — `Front :: Back`, one card per line. SR comments can sit on the card line (`Front :: Back <!--SR:!2026-12-19,3,250-->`) or after a single card block; comments are stripped.
  - Cloze style — any card block with `==answer==` highlights becomes cloze cards, one card per cloze: the front shows `[…]` in place of that answer (other highlights stay visible), the back shows the full text with the answers highlighted. Code spans/fences are ignored.
  - `<!--SR:!2026-12-19,3,250-->` comments are stripped. If **Use existing SR schedule comments** is on, *new* cards inherit that due date, interval and ease from Obsidian. Cards already in Lumen always keep their in-app progress.
- **Re-importing is safe:** card IDs are stable hashes of source + content, so unchanged cards keep their scheduling; edited/new cards are added and removed cards disappear from sessions and sync propagate the deletion.
- **Rendering:** Markdown formatting (including `==highlights==`), lists (nested too), tables, blockquotes, fenced code, `[[wikilinks]]` (non-clickable), local images/audio (`![[diagram.png]]`, `![[clip.mp3]]`, `![alt](local.png)` resolved from device attachments), `$…$`, `$$…$$`, `\(...\)`, `\[...\]` via a **local KaTeX bundle**, and sanitized inline `<svg>` diagrams. Missing attachments stay as chips. Raw HTML is escaped and KaTeX runs with `trust:false`.
- **Bundle size:** KaTeX is vendored under `vendor/katex/` (MIT licence included) with WOFF2 fonts only, so formulas render offline with zero third-party requests.

### Smart single-deck sessions (v1.2+)
- **One shared library:** Morning and Evening both read the same cards. There is no manual “assign this deck to Morning, that deck to Evening” step; every card lives in the unified single deck.
- **Algorithmic routing by knowledge state:**
  - **Morning Session** → **Red retries** (cards rated Red, plus seeded learning cards with interval 0) once due, **always included**, **plus new cards only from the subjects / sub-folders you pick in the Morning chooser**. No folder with new cards is selected automatically, and the choice is not remembered for the next morning.
  - **Evening Session** → **only known cards** (history of Orange, Yellow or Green; `interval > 0`) once due. No new cards and no Red cards ever enter Evening.
  - A card rated Orange/Yellow/Green for the first time in Morning becomes known and moves to future Evening reviews when due. A card rated Red — in Morning, Evening or a deck review — becomes unknown again, leaves the session, and is scheduled for the **next Morning Session**.
  - Morning and Evening pools are disjoint, so a card is never counted or reviewed in both on the same day.
- **Home:** two large quick-launch cards — **Morning Session** (warm amber) and **Evening Session** (calm indigo). The Morning card shows the Red retries that are always included and how many new cards are available to choose from; tapping it opens the Morning subject chooser (or starts Red retries directly when there are no new cards). Evening launches its known due cards immediately.
- **Plan tab:** daily overview of the unified deck: Morning Red retries and the new-card subjects available to choose, Evening known cards due, per-subject quick buttons (sun = all Red retries + that subject’s new cards; moon = that subject’s known due cards), and the default **Shuffle inside each subject** switch.
- **Decks tab:** expandable/collapsible tree with **Due / New / Total** counts per deck and sub-deck. Tap a play button to review one deck, or use **Select** to combine several. A deck/custom review includes all currently available/new cards of the selection and follows the same rules (Red → next Morning, grouped by subject).
- **Session screen:** minimal top progress bar with a **folder button** (top right, `F` on keyboard), 3D card flip, four thumb-friendly color buttons with live previews, swipe gestures, keyboard support, summary screen.
  - Tap = flip. Tap again = back to question.
  - Swipe **left = Red**, **right = Yellow**, **down = Orange**, **up = Green**. Vertical swipes are automatically disabled on long answers so reading/scrolling wins; sideways swipes and buttons still work.
  - Keyboard: `Space` / `Enter` flip, `F` opens Folders & shuffle, `1–4` or arrow keys rate, `Esc` exits.
- **Morning chooser (subjects + sub-folders):** tapping **Morning Session** opens the **Morning subjects & folders** sheet whenever new cards exist. Red retries are shown as always included; every subject/folder starts **unchecked**. The tree shows only folders with new cards: tap a subject to add all its new cards, or use the chevron to expand it and check a specific **sub-folder** (nested folders work too). Checking a partially selected parent selects the whole parent; a parent selection covers its sub-folders (shown checked/locked). The footer live-updates the total cards. Inside a Morning session, the folder button reopens the same tree (with Red fixed and folders editable) plus the shuffle switch.
- **Empty/caught-up states:** if nothing is currently due for that session, the screen says why (e.g., “No known cards due tonight”) and offers **Study N cards ahead** when future cards exist for that stage.

### Folders, sub-folders and shuffle inside a session
- **Subjects are never mixed.** Every session (Morning, Evening, deck or combined review) is split into contiguous subject blocks: all available cards of subject A, then all of subject B, and so on. Two subjects are never interleaved.
- **Folder button (top right of every card session):**
  - In **Morning**, it opens **Morning subjects & shuffle**: Red retries are fixed and always included, while you can add or remove the subjects whose new cards join the session (only this session’s choices are shown, starting from what you picked at launch, and they are not saved for tomorrow). The shuffle switch is there too.
  - In **Evening**, deck and combined reviews it opens **Folders & shuffle** with the full course → sub-folder tree and remaining counts for the current session.
  - Choose **All subjects** (default: subject blocks one after another) or select one **subject** or **sub-folder** to study only that part. Empty folders for this session are disabled.
  - **Shuffle within each subject:** randomises card order *inside* each subject block only; subject order and subject boundaries stay intact. The switch can be changed from the sheet, and Plan has the same default toggle. The shuffle choice is saved per device in `localStorage` (`lumen-session-prefs-v1`).
  - Applying a subject/folder scope or shuffle change restarts the current session with the remaining eligible cards (already-rated cards keep their new schedule).
  - In Evening, if you finish a scoped session, **Other folders · N cards** continues with the remaining subjects of the same Evening session. In Morning, **More subjects · N new cards** reopens the chooser for the subjects you have not added yet.
- The header subtitle always shows the current subject · sub-folder while reviewing, and each card keeps its folder pill.

### Calendar — history & planned extra reviews (v1.3+)
The **Calendar** tab has two jobs: it is the daily history of what you actually reviewed, and a planner for extra reviews you decide in advance.

- **Month calendar:** Monday-first grid with previous/next month arrows and **Today**. Each day shows the number of reviews done that day (e.g. `12`) and an amber `+N` when extra reviews are planned. Today has its own ring; the selected day is highlighted. A monthly summary shows total reviews, active days and planned extras.
- **Day details (history):** tapping any day shows:
  - total reviews and unique cards reviewed that day;
  - rating breakdown for Red / Orange / Yellow / Green;
  - the list of flashcards reviewed that day with their latest rating, folder path, repeat count and time. History is rebuilt from `state.reviewLog` (the same log already merged across cloud-sync devices, capped at 5,000 entries); future days show no history yet.
- **Plan an extra review ahead:** on today or any future day tap **Add extra review** and choose:
  - **Type of review:**
    - **Full folder** — every card in the folder: new, Red/learning and known, even if not due yet;
    - **Known cards only** — only cards already known (Orange/Yellow/Green history), even if not due yet (Evening-style extra);
    - **New & Red only** — only new cards and Red/learning cards, even if their retry is scheduled later (Morning-style extra).
  - **Folder:** **All subjects**, a whole subject, or a specific sub-folder from the full course tree.
  - A live preview shows how many cards match before you save. Multiple different extra reviews can be planned on the same day; identical duplicates are ignored. Future plans can be deleted before the day.
- **On the planned day:** unfinished plans appear in **Home**, **Plan** and the Calendar day panel as a separate **Extra review** task with a **Start** button. Once completed, the plan is marked **Done** and stays visible as a record; missed plans can still be started from their past day in Calendar.
- **Added on top of the algorithm:** an extra review never replaces or changes Morning/Evening. Algorithmic due counts stay exactly as computed; the extra session runs the chosen folder/type in the normal study screen (subject blocks, folder button, shuffle, swipes, previews). Card schedules change only when you actually rate cards in that extra session, using the same four-color rules (Red → tomorrow morning; Orange/Yellow/Green → known for future Evening).
- **Synced and backed up:** `state.extraPlans` stores plans as individual records (with `examId` when generated by an exam plan). Cloud sync merges them by id (newest edit wins, completion is kept, deletions stay as tombstones), and backups include them. History from `reviewLog` merges as before. **Export .ics** downloads all unfinished plans from today onward as all-day calendar events; **Exam plan** creates a template in `state.examPlans` that automatically generates/rebalances full-folder extra reviews before an exam (Light every 3 days, Medium every 2, Intense daily, always including the day before) with a live workload assessment. Missed days are rebased when Lumen refreshes on a new day; completed sessions stay Done.

### Study tools & card management (v1.4)
- **Resume session:** after at least one rating, the unfinished queue and session stats are saved on the device (`lumen-active-session-v1`). Closing the tab/app leaves a **Resume** card on Home; choosing another session or pressing **Discard** clears it. Resume restores the same queue, progress count, title and stats (including unfinished extra reviews; extra plans complete only at the end).
- **Undo last rating:** after rating a card in a session, the header shows an Undo button (also `Ctrl/⌘+Z`). It removes the rating from the log, restores the card's previous SRS state and brings back that card with the answer shown so you can pick another color. Works within the active session.
- **Session time limit:** optional minutes in Settings; when reached (and no sheet is open) the session pauses, saves itself for Resume, and does not mark an extra plan done.
- **Daily new-card limit & Pause new cards:** device-local Morning controls. `Daily new-card limit` caps how many brand-new cards are introduced per day (Red retries/learning cards are never limited); Morning chooser, Home and Plan show how many remain. `Pause new cards` excludes all new cards until turned off; Red retries still run. Both are saved in `lumen-session-prefs-v1` next to shuffle.
- **Study reminders:** optional local notifications at your Morning, Evening and Extra-plan times via the Web Notifications API, scheduled only while something is actually ready/planned; test button included. No push server: they fire while Lumen is open or an installed PWA is alive in the background, not if the OS fully closed it. Saved device-locally in `lumen-reminder-prefs-v1`.
- **Cards browser:** open from **Stats**, **Settings → Library** or the **Cards** page (Decks tab stays highlighted). Search front/back/folder and filter by status (New, Learning/Red, Known, Due now, Difficult ≥4 Red, Suspended, In paused folders) and folder/sub-folder. Per card:
  - **Move to deck / sub-folder:** pick any existing deck or sub-folder from the tree in the Move modal. The card leaves the old folder's counts immediately and keeps its SRS progress, review history and source link. The move is stored per card (`deckId`, `deckUpdatedAt`), merges across sync by newest move, and survives re-importing the original note; untouched cards still follow their note's deck.
  - **Delete flashcard:** removes only that card after a confirmation (card front + current folder). Sync propagates the deletion via the card tombstone; its source's `cardCount` is updated, and if it was the source's last card the empty source metadata is removed too. Past reviews remain in history as a removed card. Re-importing the original note can add the card back.
  - **Suspend/Resume** (`srs.suspended`, synced with the card's `updatedAt`): excluded from all sessions and due/new counts.
  - **Reset this card**: returns only that card to New (its suspended flag stays); confirms first.
  - **Open in Obsidian**: deep link `obsidian://open?file=…&vault=…` for imported file cards; set the optional vault name in Settings.
  - **Pause folder**: pauses all cards in a selected subject/sub-folder (`deckSettings[deckId].paused`, tuning domain, synced) without deleting anything; again excluded from sessions and counts.
  - Leech banner (≥4 Red lapses) suggests simplifying/suspending difficult cards.
- **Stats tab:** 30-day recall, streak, scheduled reviews in 30 days, known/new/learning counts; 7-day workload forecast bars (today includes overdue cards, new cards excluded) plus 30-day peak/average; mastery bar (new/learning/known/suspended/paused); rating distribution and recall rate; retention by subject. All derived locally from state and `reviewLog`.
- **Selective backup & ICS:** Settings → **Export subject…** downloads a normal Lumen backup JSON restricted to one subject/sub-folder (cards, sources, labels, relevant tuning, review log, related extra/exam plans and tombstones); **Export .ics** in Calendar exports unfinished plans from today on. Attachments (below) are device-local blobs and are not inside JSON backups.

### Images, audio & offline attachments
- **Import:** the Import modal accepts images/audio together with notes and CSV/TSV; folder import registers image/audio files alongside notes; Settings → **Attachments & Obsidian links** has **Add images / audio**, size/count summary, list and **Remove all attachments**.
- **Storage:** blobs live in a separate IndexedDB database (`lumen-assets`, store `assets`) on this device, never in the synced text state JSON. On boot, blob URLs are prepared so cards render offline. Add attachments on each device if you sync cards.
- **Rendering:** `![[image.png]]`, `![alt](image.png)`, `![[clip.mp3]]` resolve by relative path then filename (case-insensitive) to `<img>` / `<audio controls>`; unsupported/missing files remain attachment chips.
- **Cloze:** imported `==answer==` blocks become cloze cards as described under Import; cards render answer blanks on the front and `<mark>` highlights on the back.

### Custom four-color scheduler (v2)
| Button | Meaning | Seed interval on a new/reset card | Preview examples |
|---|---|---|---|
| 🔴 **Red — Forgot** (Complete blank) | Remembered nothing | **No interval** — retried in the next Morning Session, never Evening | `Tomorrow morning` |
| 🟠 **Orange — Hard** (Barely knew it) | Only a tiny part / struggled | **+1 day** → card becomes known | `1 day` |
| 🟡 **Yellow — Almost** (Minor error) | Missed a detail, formula or phrasing | **+2 days** → card becomes known | `2 days` |
| 🟢 **Green — Perfect** | Recalled completely and accurately | **+4 days** → card becomes known | `4 days` |

After the first successful review, intervals evolve from each card's ease and consecutive Greens, and from per-deck tuning. See [Scheduler details](#scheduler-details) below.

**Red rules (strict, v1.2):**
- Red in **any** session (Morning, Evening, deck or combined review) → `pendingQueue = 'morning'`, `due = tomorrow`, `interval = 0`, `lastRating = 'red'`. Preview: **`Tomorrow morning`**.
- The card leaves the current session immediately and never re-enters it; it never goes to Evening.
- The next Morning Session retries it when due. Rating it Orange/Yellow/Green then clears the retry, restarts from `1 / 2 / 4` days and makes the card known for future Evening reviews.
- Red cards are retried even if the user did not touch any manual plan; no assignment step exists.
- Data from older versions (`pendingQueue = 'evening'`) is migrated on load: Red cards with a due date today or earlier move to **tomorrow morning**.

### Difficulty by subject & fine tuning
**Settings → Difficulty by subject** shows a card for each subject/sub-folder with five large interactive difficulty pills, live descriptions and expandable fine-tuning:
- **Very easy:** ease `1.5×`, max interval `18 months`.
- **Easy:** ease `1.25×`, max interval `1 year`.
- **Standard:** clears the folder's overrides → built-in default on a root, or inherits the nearest tuned parent on a sub-folder.
- **Hard:** ease `0.75×`, max interval `3 months`.
- **Very hard:** ease `0.5×`, max interval `2 months`.

Each card shows the **effective** values and where they come from (built-in, custom, or “Inherited from …”). **Fine tune** reveals two live sliders — Ease growth `0.5×–1.5×` and Max interval `30 days–3 years` — with instant value labels; moving a slider creates an override only for that folder. A `Custom` badge appears for mixed/custom values, and **Reset** clears the folder's overrides (a paused flag, if any, is preserved). Tuning changes affect the next ratings immediately; existing due dates are untouched. Seed intervals (`1 / 2 / 4`) are fixed and are not multiplied by tuning.

Example sequences for repeated Green ratings:

| Tuning | Green sequence (days) |
|---|---|
| Default (`1.0×`, max 365) | `4 → 12 → 41 → 157 → 365 → 365…` |
| Slower (`0.75×`, max 90) | `4 → 9 → 23 → 66 → 90 → 90…` |
| Faster (`1.25×`, max 365) | `4 → 15 → 64 → 307 → 365 → 365…` |

### Cloud sync — optional PC ↔ phone loop (v1.1)
**Settings → Cloud sync** connects two or more Lumen installations through one JSON file (`lumen-sync.json`) inside a **private GitHub repository you own** (not the public app repository). There is no Lumen server and no data broker: the browser talks directly to `api.github.com` with a fine-grained token limited to that private repository.

#### One-time setup (about 5 minutes)
1. On GitHub create a **private** repository named `lumen-sync` and tick **Add a README** so a branch exists.
2. Open [Fine-grained personal access tokens → Generate new token](https://github.com/settings/personal-access-tokens/new).
   - **Repository access:** Only select repositories → `lumen-sync`.
   - **Permissions:** Contents → **Read and write** (Metadata read-only is added automatically).
   - Generate and copy the token (`github_pat_…`).
3. In **Lumen → Settings → Cloud sync** paste the token and `your-username/lumen-sync` (branch `main`), then tap **Connect & sync**. The first device uploads its cards, progress, stage membership (new/Red vs known) and deck tuning.
4. On the other device install/open the same Lumen URL, open **Settings → Cloud sync**, and enter the **same token and repository**. It downloads everything on connect automatically. The same token can be used on both devices.
5. From then on, sync is automatic: shortly after every change (about 2 seconds debounce), at app launch, when returning to the app, and when the device comes back online. **Sync now** forces an immediate pass; **Disconnect** removes the token/config from that device only and leaves the private repository untouched.

#### How merging works (`js/merge.js`)
Sync is not “newest file overwrites everything”. Every pass fetches GitHub, normalizes and merges both sides, pushes only if the merged result differs from remote, then applies the result locally:

- **Per-card progress:** each rating, suspension toggle, undo or single-card reset stamps `card.srs.updatedAt`; when both devices changed the same card offline, the newer state wins (including `srs.suspended`). Legacy cards without a stamp fall back to the one with more reviews.
- **New/deleted cards:** cards are unioned by stable id. Re-importing a changed note records **tombstones** for removed cards/sources, so deletions propagate instead of being resurrected by the other device. Importing a card again after a delete gets a newer `createdAt` and survives old tombstones.
- **Global reset:** **Delete all data** records `meta.libraryResetAt` and tombstones, so older remote cards are dropped while cards imported afterwards survive; **Reset progress** stamps every card's SRS and `meta.progressResetAt`, so old remote progress/log entries do not undo the reset.
- **Deck tuning, theme, library (and legacy schedule data):** each domain has its own timestamp (`meta.tuning`, `meta.theme`, `meta.library`, `meta.schedule`). A burst of phone ratings does **not** overwrite a PC tuning/library change, and vice versa. Schedule/deck ids from the merged result are normalized by the store. The session shuffle preference is per-device (`localStorage`) and is not synced.
- **Review log:** union of entries newer than the latest reset, sorted by time and capped at 5,000. Each entry also carries `n: 1` for the first-ever review of a card (used by the daily new-card limit); merging keeps the flag. This drives Calendar history and Stats.
- **Extra & exam plans:** `extraPlans` are unioned by id (preserving `examId`); each plan carries `updatedAt` so the newest completion/edit wins, and deleted plans stay as `deletedAt` tombstones. `examPlans` are merged the same way by id. Calendar plans, exam templates and generated sessions therefore sync between phone and PC; the calendar selection, study limits, reminders, vault name, saved session and attachment blobs are device-local.
- **Conflict handling:** uploads send the known file `sha`; if another device saved first GitHub returns `409`, and Lumen refetches, re-merges and retries (up to 3 attempts).
- **Local safety:** if the user rates/edits while a network request is in flight, the merged state is not applied over the newer local state; a follow-up pass is queued instead.
- **Failures:** 401/403/404/422 errors show what to fix in Settings; offline, rate-limit and GitHub 5xx errors retry automatically (15–65 s) and on the `online` event.
- **Large files:** the Contents API returns `content:""` for files over 1 MB; Lumen then re-fetches the same file with `Accept: application/vnd.github.raw+json`, so the sync file keeps working past 1 MB.

**Secrets:** the token is saved only in `localStorage` (`lumen-sync-config-v1`) on each device. It is **never** part of the app state, the remote sync file, `Export backup`, exports or logs. Revoke it on GitHub and reconnect with a new token if a device is lost. The private repository contains your card text and progress, so keep it private.

**What stays manual on the PC:** when you edit/add notes in Obsidian, re-import the changed `.md` files in Lumen on the PC. Unchanged cards keep their ids and progress; tombstones/new cards then propagate to the phone on the next sync automatically.

---

## Scheduler details

The scheduler lives in **`js/scheduler.js`** and is pure and easy to test (`simulateReview(srs, rating, context)`).

### State on each card
`card.srs` stores: `due` (local `YYYY-MM-DD`), `interval` (days, `0` = new/not known/reset), `ease` (stability/growth multiplier, starts at `2.5`), `reps` (consecutive non-Red reviews), `reviews` (lifetime ratings; `0` = new), `lapses` (Red count), `greenStreak` (consecutive Greens), `pendingQueue` (`'morning'` while a Red waits for its next-morning retry, else `null`), `lastReview`, `lastRating`, `suspended` (excluded from sessions/counts), `updatedAt` (sync stamp).

**Known vs not known** (`store.isKnownCard`): known = `reviews > 0`, `interval > 0`, `lastRating !== 'red'`, `pendingQueue !== 'morning'`. Everything else is Morning-stage.

**Card location:** `card.deckId` is the current deck/sub-folder and `card.deckUpdatedAt` (`0` = never manually moved) records a manual move. Re-importing the source preserves a moved card's chosen deck and progress; syncing merges the move per card by the newer `deckUpdatedAt`. Deleting a card records `tombstones.cards[id]` so other devices drop it; old review-log entries remain as historical removed-card rows.

### Ease updates
Ease is clamped to **1.30–3.00**:

| Rating | Ease change | Green streak | Pending queue |
|---|---|---|---|
| Red | `−0.20` | reset to 0 | set to `'morning'` (due tomorrow) |
| Orange | `−0.12` | reset to 0 | cleared → card known |
| Yellow | `0` | reset to 0 | cleared → card known |
| Green | `+0.08` | `+1` | cleared → card known |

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
- **Leitner-like reset:** Red resets the box (`interval = 0`, streak = 0) and schedules a **next-morning** retry; it never enters Evening.

### Morning / Evening routing semantics (v1.2+)
`getQueueSession(queue, {includeAll, scopeDeckId, morningSubjects})` and `getDecksSession(deckIds, {includeAll, scopeDeckId})` in `js/store.js` read the unified library directly (the legacy `schedule` state is no longer used for sessions):

- **Morning members:** every card where `isKnownCard(card)` is false — Red retries (`lastRating === 'red'` / `pendingQueue === 'morning'`), seeded interval-0 learning cards, and new cards (`reviews === 0`) **from the top-level subjects listed in `morningSubjects` only**. Red retries and interval-0 learning cards are always included regardless of `morningSubjects` (an empty array still runs all due Red retries). New cards are available immediately; non-new members become available when `due <= today`. Omitting `morningSubjects` (used only for overview counts) counts all new cards as potential.
- **Evening members:** every card where `isKnownCard(card)` is true (`reviews > 0`, `interval > 0`, not Red / not pending morning). Available when `due <= today`.
- **Red:** `simulateReview(..., 'red')` always sets `due = tomorrow`, `pendingQueue = 'morning'`, `interval = 0`, `reps = 0`, `greenStreak = 0`, lowers ease by 0.20. It leaves the current session. It becomes available in the next Morning when tomorrow arrives; `includeAll` (Study ahead) can show it sooner.
- **Becoming known:** Orange/Yellow/Green on a new, Red, or interval-0 card applies the seed `1 / 2 / 4` days and clears `pendingQueue`; later reviews happen in Evening once due.
- **Custom deck review:** union of selected decks, available = new + any non-new due today (Red retries/learning + known due). With `includeAll` it includes future cards. Red still goes to next Morning.
- **Folder scope:** `scopeDeckId` narrows any of the above to a subject or sub-folder; SessionController then orders the result as contiguous subject blocks and optionally shuffles inside each block.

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
│   ├── main.js                 Boot, tabs (Home/Decks/Plan/Calendar/Stats/Settings + Cards), global actions, assets/sync/reminders startup
│   ├── store.js                State, derived decks, known/unknown routing, suspension/pause, extra/exam plans, tuning, backups
│   ├── scheduler.js            Pure four-color scheduler, dates, previews
│   ├── parser.js               Obsidian Markdown parser (inline SR seeds, ==cloze==), sample deck, legacy schedule helper
│   ├── importers.js            CSV / TSV / Anki text parser + HTML cleanup, grouped into deck sources
│   ├── assets.js               Device-local IndexedDB image/audio blobs + resolver for Markdown
│   ├── obsidian.js             Optional vault name + obsidian:// open links for imported file cards
│   ├── calendarModel.js        Pure month grid and daily history aggregation helpers
│   ├── calendarExport.js       Pure .ics export of planned extra reviews
│   ├── cardMoveModal.js        Move a flashcard to another deck/sub-folder modal
│   ├── examModel.js            Pure exam date schedule + workload assessment
│   ├── examPlanModal.js        Create/edit exam plan modal with live schedule preview
│   ├── morningChooser.js       Morning start chooser with subject/sub-folder tree
│   ├── morningPicker.js        Shared subject/sub-folder tree picker widget
│   ├── tuningPresets.js        Difficulty presets + matching helpers
│   ├── extraPlans.js           Extra-review mode metadata (full / known / learning)
│   ├── extraPlanUi.js          Shared extra-plan row renderer for Home, Plan and Calendar
│   ├── extraPlanModal.js       "Plan an extra review" modal (mode, folder, live count)
│   ├── sessionPrefs.js         Device-local shuffle, daily new limit, pause-new, time limit + Fisher–Yates helper
│   ├── studyLimits.js          Daily new-card allowance helpers
│   ├── sessionResume.js        localStorage snapshot of an unfinished session
│   ├── statsModel.js           Pure forecast, mastery, retention and new-introduction helpers
│   ├── reminders.js            Local Web Notifications reminder prefs + scheduler/manager
│   ├── backupUi.js             Selective subject backup modal/export
│   ├── markdown.js             Safe Markdown + KaTeX + SVG + local image/audio resolver
│   ├── storage.js              IndexedDB + localStorage fallback with timestamped envelopes
│   ├── sync.js                 SyncController: GitHub config, debounce, retries, conflict loop
│   ├── github.js               Contents API client, UTF-8 base64, error mapping, payload envelope
│   ├── merge.js                Pure per-card/domain/tombstone/extra-plan/exam-plan merge for two devices
│   ├── ui.js                   Toasts, accessible modal, confirm/alert dialogs
│   ├── modals.js               Import controller (Markdown, CSV/TSV/Anki, images/audio) + legacy schedule modal code
│   ├── icons.js                Inline SVG icon set and brand mark
│   ├── utils.js                Formatting, hashing, slug helpers
│   └── views/
│       ├── home.js             Dashboard, resume banner, Morning/Evening quick launch, extra plans today
│       ├── decks.js            Expandable deck tree and multi-select review
│       ├── plan.js             Smart session overview + limits + extras today + shuffle
│       ├── calendar.js         Month history grid, selected-day history, exam plans, extra plans
│       ├── stats.js            KPI cards, 7/30-day workload forecast, mastery, retention by subject
│       ├── cards.js            Searchable card browser: move, delete, suspend, reset, pause folder, difficult, Obsidian link
│       ├── settings.js         Appearance, limits/reminders, cloud sync, tuning, attachments/vault, backup, reset
│       └── session.js          Study overlay: undo, resume, time limit, Morning chooser, extra reviews, subject blocks, folder/shuffle sheet, flip, previews, swipes, summary
├── vendor/katex/               Local KaTeX 0.16.22 (JS, CSS, WOFF2 fonts, MIT licence)
├── icons/                      App icons, maskable icon, Apple touch icon, shortcut icons, SVG
└── tests/
    ├── test.html               Open over HTTP to run the browser test runner
    └── tests.js                78 pure-module tests (incl. cloze/importers, calendar, stats, exam model, media resolver, Morning picker scopes, difficulty presets, manual card-move merge, extra/exam sync merge; optional live fixtures skipped if absent)
```

### Where state lives
- **IndexedDB** (`lumen-flashcards` → `kv` → `state`) is primary for app state; **localStorage** (`lumen-state-v1`) is a fallback. Both store `{ savedAt, data }` and the newest copy wins on load.
- **IndexedDB** (`lumen-assets` → `assets`) stores device-local image/audio blobs with relative path, filename, type, size and blob URL cache (not in state/backups/sync).
- `lumen-theme` in localStorage mirrors the theme for a flash-free first paint.
- `lumen-session-prefs-v1` in localStorage stores device-local study preferences: `shuffle`, `dailyNewLimit`, `pauseNew`, `sessionTimeLimit`. Morning subject choices are session-only and are never stored or pre-selected.
- `lumen-reminder-prefs-v1` stores enabled flag + morning/evening/extras times; `lumen-obsidian-vault` stores the optional vault name; both are local-only.
- `lumen-active-session-v1` stores the unfinished session snapshot (queue, stats, opts, title) used by Home Resume; cleared on completion/discard.
- `state.schedule` is retained only for reading old backups/remote states and merge domains; v1.2 sessions ignore it.
- State version is **2**; older v1 data and backups are migrated (`again/hard/good/easy` → `red/orange/yellow/green`) on load.
- Card timestamps/sync metadata: each `srs.updatedAt` (last rating), `state.updatedAt` (last local mutation), `state.meta` (`library`, `schedule`, `tuning`, `theme`, `progressResetAt`, `libraryResetAt`) and `state.tombstones` (`cards`, `sources`) are used only by cloud merging; old data defaults them to zero/empty.
- `reviewLog` stores 5,000 recent reviews for the “Reviewed today” count, streak, Calendar history and Stats; entries marked `n:1` count first-time new-card introductions for the daily limit.
- `extraPlans` stores Calendar-planned and exam-generated extra reviews plus deletion tombstones (`examId` links generated ones); `examPlans` stores exam templates. Both are included in state, cloud sync and backups.
- **Settings → Backup → Export backup** saves the entire state (cards, progress, tuning, review history, extra plans, exam plans, suspended/paused flags) as JSON; **Export subject…** saves the same format restricted to one subject/sub-folder. Restore asks for confirmation before replacing everything; the JSON backup has the same format. On phones it uses the native share sheet when available. **The sync token is never included; attachment blobs are device-local and not in JSON backups.**
- **Cloud sync config** (token + repository/branch + last sync info) lives separately in `localStorage` under `lumen-sync-config-v1`; it is per device and not exported. The remote file is `lumen-sync.json` in your private repository with envelope `{app:"lumen-sync", schema:1, updatedAt, deviceId, savedAt, state}`.
- Data is per origin/device. Clearing Safari website data or deleting the home-screen app's data removes local data and the token unless you exported a backup/reconnected. A sync-enabled device re-downloads cards/progress from the private repository on the next connection.

---

## Legacy schedule import
v1.2+ no longer needs a Morning/Evening deck schedule: both sessions read the **same unified deck**. Morning always includes Red retries and lets you pick which subjects add new cards; Evening contains known due reviews. The **Plan** tab shows the Morning retry/new-card-subject overview, Evening due known cards, per-subject quick starts and the shuffle preference. The old JSON/text schedule parser (`parseScheduleInput` in `js/parser.js`) and its tests remain in the codebase only for backward compatibility; `state.schedule` is ignored by sessions.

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

To update later, push the changed files. The service worker is **network-first**, so online launches get fresh files automatically; if you added or removed files in `sw.js`'s precache list, bump `CACHE_NAME` (the v1.4.2 release uses `lumen-shell-v1.4.2` and precaches all new v1.4/v1.4.1/v1.4.2 modules — assets, importers, stats, cards, card move, exam planner, reminders, backups, Morning picker, tuning presets — plus the v1.3/v1.2 modules). After updating, reload the online app once or twice so the new service worker takes over; existing local data and sync settings are preserved.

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
6. Do one full launch while online so the service worker can cache the app shell. After that, the Home, Decks, Cards, Plan, Calendar, Stats, Settings and study screens work offline; import/plan/review without a connection. On iOS you can also long-press the Lumen icon to use the **Morning** and **Evening** quick actions (PWA shortcuts).

**First run tip:** open the installed app → **Import flashcards** → choose the notes from Files (iCloud Drive/Obsidian folder) or paste Markdown → back to **Home** and tap **Morning Session**: no queue assignment is needed. Morning always retries Red cards and lets you choose which subjects add their new cards; Evening reviews only known cards (Orange/Yellow/Green) when due. Use the folder button in any session (or **Plan**) to choose a subject/sub-folder or enable **Shuffle within each subject**. Open **Calendar** to see what you reviewed each day, plan extra reviews (full folder, known only, or new & Red only) or create an **Exam plan**; open **Stats** for forecast/retention and **Browse cards** for search, suspension, folder pause and Obsidian links. In **Settings** you can add images/audio, set daily new-card limits, pause new cards, limit session time and enable local reminders. For PC ↔ phone sync, set up **Settings → Cloud sync** (private repository + fine-grained token). Export a backup from **Settings** before clearing Safari data (attachment blobs are device-local, not in the JSON).

---

## Run the module tests

Serve the app folder and open `/tests/test.html`:

```powershell
python -m http.server 8080
# open http://localhost:8080/tests/test.html
```

Expected shipped result: **78 passed · 1 skipped** (scheduler math, Red/Morning/Evening transitions, tuning sequences, previews, parser incl. inline SR seeds and cloze, schedule importer, Markdown/KaTeX/XSS/SVG safety + local media resolver, CSV/TSV/Anki importers, calendar month/history, stats forecast/mastery, exam model, reminders, `.ics` export, Morning picker scopes, difficulty presets, manual move merge, extra/exam plan and cloud merge/tombstone/domain/review-log/config helpers). The skipped test is the optional live-fixture check; if you temporarily add real notes to `tests/fixtures/` (`a04.md`, `fsm05.md`, `p02.md`, `stm00.md`, `tmm05.md`), it runs those too. Cloud transport and the two-device flow were additionally exercised against an in-memory GitHub Contents API mock (connect, bad-token error, phone rating → auto push → PC pull, PC card import → phone pull, reload startup sync, offline error → recovery, extra plan create/complete/delete sync). Headless-Chrome end-to-end flows covered the Morning subject/sub-folder chooser and in-session sheet, folder/shuffle sheet, Calendar history, extra/exam plans and rebalancing, .ics and subject backup, Cards browser (search, leech, suspend, reset, pause folder, Obsidian links, move to sub-folder, delete single/last card), Stats, local image/audio + cloze import/rendering, resume + undo + time limit, daily new-card limit + pause-new, reminder UI with a stubbed Notification API, and the interactive Difficulty-by-subject cards (presets, inheritance, Reset, fine-tune sliders).

---

## Ideas for the next iterations
The code is split so these can be added without touching the scheduler core:
- **Advanced charts / trends:** retention over time, per-subject history graphs and exam readiness scores built on `state.reviewLog`.
- **Tag filters / custom filters:** extend `getQueueSession()` in `store.js` before sorting (e.g., filter by Obsidian tag or card metadata).
- **More media:** video embeds, image zoom/lightbox in cards and syncing attachments as optional binary blobs (currently device-local in IndexedDB).
- **Alternative scheduler modes:** keep `simulateReview()` pure and add presets around the constants at the top of `scheduler.js`.
- **New tab:** add the view module under `views/`, register it in `TABS` and `renderCurrentView()` in `main.js`, and an `[data-action]` button where needed.

---

## Licences and privacy
- App code in this folder is yours to use and modify.
- KaTeX 0.16.22 is bundled under `vendor/katex/` under the MIT License (`vendor/katex/LICENSE`).
- Lumen makes **no network requests** for your notes, fonts, analytics or tracking. Without Cloud sync the app never contacts a server for your data; with Cloud sync it talks only to `api.github.com` using the token you provide. Imported content is processed in your browser and stored locally (and in your own private sync repository if enabled).
- Cloud sync uses the GitHub Contents API with a user-supplied fine-grained token limited to one repository. There is no Lumen account and no third-party sync service; GitHub's own terms and privacy policy apply to the private repository.
