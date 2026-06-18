# 🃏 Uno Tracker

A perpetual Uno score tracker for people and groups — a much nicer replacement
for keeping a running tally in the Notes app.

Built as a tiny, dependency-free web app that works great on a phone, can be
added to your home screen, and works offline. Scores are stored locally in your
browser, with one-tap JSON backup/export.

## Features

- **Groups** — a named set of players (e.g. *Greg & Jill*). Each group keeps its
  own perpetual tally, so different crews never mix scores.
- **Perpetual leaderboard** — cumulative totals per person, with games-won
  counts and a 👑 for whoever's ahead.
- **Add a game in seconds** — just enter each player's points for the round;
  totals update automatically (exactly like the `+43` running sums in Notes).
- **Optional win target** — set a finish line per group (e.g. 500) or leave it
  blank for an endless tally. Progress bar shows who's closing in.
- **Game history** — tap any game to edit or delete it; totals recompute.
- **Backup & restore** — export/import JSON to keep a backup or move to another
  device.
- **Installable PWA** — "Add to Home Screen" on iOS/Android for an app-like,
  offline experience.

Comes pre-seeded with the **Greg & Jill** group carried over from Notes
(Jill 1,519 · Greg 1,305) so you can pick up right where you left off.

## Run it

It's a static site — no build step.

- **Locally:** open `index.html`, or serve the folder:
  ```sh
  python3 -m http.server 8000
  # then visit http://localhost:8000
  ```
- **Hosted:** push to `main` and GitHub Pages publishes it automatically
  (see `.github/workflows/pages.yml`). Enable Pages → "GitHub Actions" in the
  repo settings once.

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
