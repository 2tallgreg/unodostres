# 🃏 Uno Dos Tres

**Perpetual game-night glory.** An Uno, Dos, and Tres score tracker for people
and groups — a much nicer replacement for keeping a running tally in the Notes
app.

Retro game-night styling, a three-fanned-cards logo (uno · dos · tres), and a
warm dark theme.

Works great on a phone, can be added to your home screen, and works offline.
It's **local-first**: your browser holds an offline cache, and an **account**
(email login) syncs your groups to the cloud so players share one tally across
devices.

This repository is self-hostable code. There is no shared public Uno Dos Tres
service behind it; if you deploy it, you operate your own app, database, and
user accounts.

## Features

- **Accounts & cloud sync** — log in with an email; your groups follow you to any
  device. Local-first, so it keeps working offline and syncs when you reconnect.
- **Sharing** — share a group with someone by their email; once they log in with
  it, they see and edit the same tally. The owner controls who's invited.
- **Groups** — a named set of players (e.g. *Greg & Jill*). Each group keeps its
  own perpetual tally, so different crews or game types never mix scores.
- **Uno, Dos, and Tres modes** — choose the default game type for a group. Older
  groups and rounds without a type are treated as Uno, so existing tallies keep
  their meaning.
- **Perpetual leaderboard** — cumulative totals per person, with games-won
  counts and a 👑 for whoever's ahead. **Lowest score wins** (Uno scoring).
- **Add a game in seconds** — the round winner goes out with **0**; everyone
  else who played adds up the cards left in their hand. Totals update automatically (like
  the running sums in Notes).
- **Optional game-over score** — set a threshold per group (e.g. 500); when
  anyone reaches it the lowest total wins the match, and the next game starts a
  new match from 0. The leaderboard shows the match in play, each player's
  matches won, and the history marks where each match ended. A player added
  partway through a match joins from the next one. Matches are worked out from
  the games, so editing an old game or changing the score redraws them.
  Leave it blank for an endless tally. Progress bar shows who's closest to
  ending the match.
- **Sitting out** — in the Add/Edit game sheet, tap **Sat out** for anyone who
  skipped that game. Anyone who sits out gets that game's highest score: the
  player is charged the highest score of anyone who played it, so skipping a
  hand never buys a lower total. The charge counts everywhere a total does (the
  tally, match totals and the game-over score), but a sat-out game is never a
  win and doesn't count toward games won. The history shows the charge next to
  the mark, and the board shows how many games each player sat out. A game
  needs at least 2 players who played. A removed player's scores stay with each
  game, so they still set the charge for anyone who sat that game out. Groups
  where nobody sat out score as before, with one fix: a match total no longer
  counts a game from before a player joined the group, just as the all-time
  tally never did.
- **Rivalries** — under the leaderboard, open **Rivalry** to see how two players
  stack up in the games they both played: who came out ahead more often, average
  points, biggest winning gap, longest run, and matches won. In a bigger group,
  pick any two players. A game either of them sat out isn't compared. Worked out
  from the saved games, like the leaderboard.
- **Game history** — tap any game to edit or delete it; totals recompute.
- **Backup & restore** — export/import JSON to keep a backup or move to another
  device.
- **Installable PWA** — "Add to Home Screen" on iOS/Android for an app-like,
  offline experience.

The first time you log in, any groups already saved on the device (such as the
**Greg & Jill** carry-over from Notes) are uploaded to your account so nothing
is lost.

## Run it

The frontend is plain static files; the sync API is Vercel Functions.

- **Locally (with sync):** use the Vercel CLI so the `api/` functions run:
  ```sh
  npm i -g vercel
  vercel dev
  ```
  You'll need `DATABASE_URL` and `AUTH_SECRET` set (a `.env` file or
  `vercel env pull`). Without them, login/sync are unavailable but the UI still
  loads from cache offline.
- **Static only (no login):** `python3 -m http.server 8000` serves the UI, but
  the API calls won't work, so you'll see the offline/login state.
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

## Environment variables

Copy `.env.example` to `.env` for local Vercel development:

```sh
cp .env.example .env
```

Set:

- `DATABASE_URL` — your Neon/Postgres connection string.
- `AUTH_SECRET` — a long random secret for signing session cookies. Generate one
  with `openssl rand -base64 32`.

Never commit real `.env` files or Vercel project settings.

## Cloud sync setup (Vercel)

Sync uses **Vercel Functions** (under `api/`) backed by a **Neon Postgres**
database. Two one-time steps in the Vercel dashboard:

1. **Add a database.** Project → **Storage** → **Create Database** → **Neon
   (Postgres)** → connect it to this project. Vercel injects a `DATABASE_URL`
   environment variable automatically. (Neon's free tier is plenty.)
2. **Add an auth secret.** Project → **Settings** → **Environment Variables** →
   add `AUTH_SECRET` set to a long random string (e.g. the output of
   `openssl rand -base64 32`). This signs login sessions.

Redeploy after adding them. Tables (`users`, `groups`) are created automatically
on first request. No build step or external services beyond Vercel + Neon.

## Before public deployment

The app is intentionally small and friendly for private game-night use. If you
host an instance for people you do not know, you are responsible for the public
traffic and account surface.

Recommended hardening before an internet-facing deployment:

- Add rate limiting for `/api/auth/signup`, `/api/auth/login`, and `/api/groups`.
- Add email verification, or switch sharing to invite links/tokens, before
  trusting email addresses as identity.
- Use a strong unique `AUTH_SECRET` and keep database credentials private.
- Monitor Vercel and Neon usage so abusive traffic cannot quietly create cost or
  quota problems.
- Consider security headers such as Content Security Policy,
  `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy`.

For trusted personal or family deployments, the current email/password flow is
usually enough.

## On your phone

1. Open the hosted URL in Safari (iOS) or Chrome (Android).
2. Share → **Add to Home Screen**.
3. Launch it like an app and log in. Your groups sync automatically; **⋯ →
   Export** still gives you a personal JSON backup anytime.

## Data & privacy

Group data is stored in your Neon database and cached in your browser for offline
use. Passwords are hashed (bcrypt); sessions are a signed, HttpOnly cookie.
Groups are visible only to their owner and the emails they're shared with.
Conflict handling is last-write-wins per group, which is fine for casual play.

Tabs share the sign-in cookie and the offline cache. If another tab changes
accounts, the old tab closes its score sheet and asks to reopen; its saved
unsynced edits remain reserved for the original account. A newer client also
sends an expected-account precondition on score sync and logout, checked
against the session cookie before the server reads or changes groups. This
prevents accidental stale-tab requests under the wrong account; it is not a
replacement for server authorization or stronger email verification. Older
cached clients continue to work without the new precondition.

Email-based sharing assumes the invited person controls the email address they
use to sign up. For public deployments, add email verification or invite tokens
before treating that as a strong identity check.

## Tests

Run `npm install` and `npm test` for the local fixture and API checks. The
account tests use an invented signed cookie and intentionally no database.
For full phone-sized browser coverage, install Playwright and its Chromium
browser locally, then run `REQUIRE_BROWSER=1 npm test` (set `BROWSER=webkit`
to use an installed WebKit engine). Browser tests use a local fake account
service only; nothing is sent to a deployed tracker.

## Project layout

| File | Purpose |
| --- | --- |
| `index.html` | App shell |
| `styles.css` | Dark, mobile-first styling |
| `app.js` | Client logic (state, routing, rendering, game modes, sheets, auth + sync) |
| `api/` | Vercel Functions: `auth/*` (signup/login/logout/me) and `groups.js` (pull/sync) |
| `api/_lib/` | Shared server helpers (DB, auth/JWT, HTTP, validation) |
| `package.json` | Server dependencies (Neon driver, bcryptjs, jose) |
| `manifest.webmanifest` | PWA metadata |
| `sw.js` | Service worker for offline use (bypasses `/api`) |
| `icon.svg` | App icon |

## License

MIT. See `LICENSE`.

## Security

See `SECURITY.md` for vulnerability reporting and deployment notes.
