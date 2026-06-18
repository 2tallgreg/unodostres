# 🃏 Uno Dos Tres

**Perpetual game-night glory.** An Uno score tracker for people and groups — a
much nicer replacement for keeping a running tally in the Notes app.

Retro game-night styling, a three-fanned-cards logo (uno · dos · tres), and a
warm dark theme.

Built as a tiny, dependency-free web app that works great on a phone, can be
added to your home screen, and works offline. Scores are stored locally in your
browser, with one-tap JSON backup/export.

## Features

- **Groups** — a named set of players (e.g. *Greg & Jill*). Each group keeps its
  own perpetual tally, so different crews never mix scores.
- **Perpetual leaderboard** — cumulative totals per person, with games-won
  counts and a 👑 for whoever's ahead. **Lowest score wins** (Uno scoring).
- **Add a game in seconds** — the round winner goes out with **0**; everyone
  else adds up the cards left in their hand. Totals update automatically (like
  the running sums in Notes).
- **Optional game-over score** — set a threshold per group (e.g. 500); when
  anyone reaches it the game ends and the lowest total wins. Leave it blank for
  an endless tally. Progress bar shows who's closest to ending it.
- **Game history** — tap any game to edit or delete it; totals recompute.
- **Backup & restore** — export/import JSON to keep a backup or move to another
  device.
- **Installable PWA** — "Add to Home Screen" on iOS/Android for an app-like,
  offline experience.

Comes pre-seeded with the **Greg & Jill** group carried over from Notes
(Jill 1,519 · Greg 1,305 — so Greg is currently winning) so you can pick up
right where you left off.

## Run it

It's a static site — no build step.

- **Locally:** open `index.html`, or serve the folder:
  ```sh
  python3 -m http.server 8000
  # then visit http://localhost:8000
  ```
- **Hosted (Vercel):** it's a static site with no build step, so Vercel serves
  it as-is. Two ways:
  - **Dashboard (recommended):** at [vercel.com/new](https://vercel.com/new),
    import this GitHub repo. Framework preset: **Other**; leave Build Command
    empty and Output Directory as the root. Vercel auto-deploys on every push
    and gives each branch/PR a preview URL.
  - **CLI:** `npm i -g vercel`, then run `vercel` (preview) or `vercel --prod`
    from the repo root.

  `vercel.json` is already included — it sets a no-cache header on `sw.js` so
  app updates roll out promptly, serves the manifest with the right content
  type, and enables clean URLs.

## On your phone

1. Open the hosted URL in Safari (iOS) or Chrome (Android).
2. Share → **Add to Home Screen**.
3. Launch it like an app. Data stays on that device — use **⋯ → Export** to back
   up or transfer.

## Data & privacy

Everything lives in your browser's `localStorage` on the device you use. Nothing
is sent anywhere. Clearing site data (or switching browsers/devices) starts
fresh — export a backup first if you want to keep your history.

## Project layout

| File | Purpose |
| --- | --- |
| `index.html` | App shell |
| `styles.css` | Dark, mobile-first styling |
| `app.js` | All app logic (state, routing, rendering, sheets) |
| `manifest.webmanifest` | PWA metadata |
| `sw.js` | Service worker for offline use |
| `icon.svg` | App icon |
