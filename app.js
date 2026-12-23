/* Uno Dos Tres — perpetual score keeping for people & groups.
   Vanilla JS. Local-first: localStorage is the offline cache, and an account
   (email login) syncs groups to the cloud so players share one tally. */

(function () {
  "use strict";

  const STORE_KEY = "unotracker.v1";
  const STATE_VERSION = 2;
  const EMAIL_KEY = "unodostres.email";
  const DEL_KEY = "unodostres.deleted";
  // Sync bookkeeping: whether this device has edits the server hasn't confirmed, and which account
  // the local copy belongs to (so it is never pushed into a different account).
  const PENDING_KEY = "unodostres.pending";
  const OWNER_KEY = "unodostres.owner";
  const BACKUP_PREFIX = "unodostres.unsynced:";
  // The last copy of each group this device got from the server: the common starting point when
  // someone else's save lands on the same group before ours does.
  const BASE_KEY = "unodostres.base";
  // Set once this device's cache has been rebuilt from a server copy by an app that keeps sat-out
  // marks. An app from before sitting out stored each null score as 0, in the cache and the bases,
  // under these same keys. Until the cache is rebuilt, a push may still carry those 0s, so it goes
  // without `sitOut: true` and the server puts its nulls back (keepSitOuts in api/_lib/validate.js).
  const SITOUT_KEY = "unodostres.sitoutCache";
  const UNO_COLORS = ["#e1543f", "#e8b13a", "#6aa55a", "#3f93a6"];
  const GAME_TYPES = {
    uno: {
      id: "uno",
      label: "Uno",
      noun: "game",
      emptyIcon: "🎲",
      summary: "Lowest score wins",
      scoreLabel: "Points this game",
      hint:
        "The round winner goes out with 0; everyone else who played adds up the cards left in their hand. Lowest total wins.",
    },
    dos: {
      id: "dos",
      label: "Dos",
      noun: "game",
      emptyIcon: "✌️",
      summary: "Lowest score wins",
      scoreLabel: "Points this Dos game",
      hint:
        "Enter 0 for the player who went out; everyone else who played enters their remaining-card penalty points. Lowest total wins.",
    },
    tres: {
      id: "tres",
      label: "Tres",
      noun: "game",
      emptyIcon: "③",
      summary: "Lowest score wins",
      scoreLabel: "Points this Tres game",
      hint:
        "Enter 0 for the player who went out; everyone else who played enters their remaining-card penalty points. Lowest total wins.",
    },
  };
  const GAME_TYPE_IDS = Object.keys(GAME_TYPES);
  // The same limits the server keeps (api/_lib/validate.js). Past them, names were cut and extra
  // players dropped on the next sync, along with their scores.
  const MAX_PLAYERS = 20;
  const MAX_NAME = 80;
  const MAX_GROUP_NAME = 100;

  /* ---------------- State ---------------- */

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function gameType(id) {
    return GAME_TYPES[GAME_TYPES[id] ? id : "uno"];
  }

  function normalizeGameType(id) {
    return GAME_TYPES[id] ? id : "uno";
  }

  function cleanText(value, fallback, max = 80) {
    const text = String(value || "").trim().replace(/\s+/g, " ");
    return (text || fallback).slice(0, max);
  }

  function normalizeScore(value) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? Math.min(n, 999999) : 0;
  }

  // A null score is a player who sat that game out, and stays null. A missing score still reads
  // as 0, as it always has (older saves, and players added to the group after the game).
  function normalizeScores(rawScores, players) {
    const scores = {};
    if (rawScores && typeof rawScores === "object") {
      for (const [rawId, rawValue] of Object.entries(rawScores)) {
        const id = cleanText(rawId, "", 120);
        if (/^[a-z0-9_.:-]+$/i.test(id)) scores[id] = rawValue === null ? null : normalizeScore(rawValue);
      }
    }
    for (const p of players) {
      if (!Object.prototype.hasOwnProperty.call(scores, p.id)) scores[p.id] = 0;
    }
    return scores;
  }

  function normalizeGroup(group) {
    const id = cleanText(group && group.id, uid(), 120);
    const players = Array.isArray(group && group.players)
      ? group.players
          .map((p) => {
            const player = {
              id: cleanText(p && p.id, uid(), 120),
              name: cleanText(p && p.name, "Player", 80),
            };
            // A player added to an existing group only takes part in games from that day on.
            if (p && /^\d{4}-\d{2}-\d{2}$/.test(String(p.since || ""))) player.since = String(p.since);
            if (player.since && isStamp(p.sinceAt)) player.sinceAt = p.sinceAt;
            return player;
          })
          .filter((p, index, arr) => p.name && arr.findIndex((x) => x.id === p.id) === index)
          .slice(0, 20)
      : [];
    const type = normalizeGameType(group && group.gameType);
    const games = Array.isArray(group && group.games)
      ? group.games
          .map((game) => {
            const rawScores = game && game.scores && typeof game.scores === "object" ? game.scores : {};
            return {
              id: cleanText(game && game.id, uid(), 120),
              date: /^\d{4}-\d{2}-\d{2}$/.test(String(game && game.date || ""))
                ? String(game.date)
                : todayISO(),
              gameType: normalizeGameType((game && game.gameType) || type),
              scores: normalizeScores(rawScores, players),
              ...(game && isStamp(game.at) ? { at: game.at } : {}),
            };
          })
          .filter((game, index, arr) => arr.findIndex((x) => x.id === game.id) === index)
          // Oldest first, then keep the newest 2,000, so a long history drops its oldest game.
          .sort(byPlayed)
          .slice(-2000)
      : [];
    const target = normalizeScore(group && group.target) || null;
    const members = Array.isArray(group && group.members)
      ? [...new Set(group.members.map((m) => String(m || "").trim().toLowerCase()).filter(Boolean))].slice(0, 50)
      : [];
    return {
      ...group,
      id,
      name: cleanText(group && group.name, players.map((p) => p.name).join(" & ") || "Game group", 100),
      gameType: type,
      target,
      players,
      games: games.sort(byPlayed),
      members,
    };
  }

  function normalizeState(input) {
    const groups = Array.isArray(input && input.groups)
      ? input.groups.map(normalizeGroup).filter((g) => g.players.length >= 2).slice(0, 100)
      : [];
    return { ...(input || {}), version: STATE_VERSION, groups };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return { version: STATE_VERSION, groups: [] };
      const parsed = JSON.parse(raw);
      return normalizeState(parsed);
    } catch (e) {
      console.error("Failed to load state", e);
      return { version: STATE_VERSION, groups: [] };
    }
  }

  function cacheLocal() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  let state = loadState();
  let accountLocked = false;
  let session = localStorage.getItem(EMAIL_KEY) || null; // last-known account email
  let deletedIds = (() => {
    try {
      return JSON.parse(localStorage.getItem(DEL_KEY)) || [];
    } catch {
      return [];
    }
  })();
  // Starts as online so that a first failed request (say, opening the app in airplane mode) shows
  // the offline banner. Starting from navigator.onLine skipped it: the state never changed.
  let online = true;
  let pushTimer = null;
  let syncing = false;
  let pushAgain = false;
  let tooLargeShown = false;
  let editSeq = 0;
  let pending = localStorage.getItem(PENDING_KEY) === "1";
  let sitoutCache = localStorage.getItem(SITOUT_KEY) === "1";

  function setSitoutCache(v) {
    sitoutCache = v;
    try {
      if (v) localStorage.setItem(SITOUT_KEY, "1");
      else localStorage.removeItem(SITOUT_KEY);
    } catch {}
  }

  function setPending(v) {
    pending = v;
    try {
      if (v) localStorage.setItem(PENDING_KEY, "1");
      else localStorage.removeItem(PENDING_KEY);
    } catch {}
  }

  // A local change: cache immediately, then sync to the cloud (debounced).
  function save() {
    if (!checkAccount()) return;
    editSeq += 1;
    setPending(true);
    cacheLocal();
    schedulePush();
  }

  /* ---------------- Cloud sync ---------------- */

  async function api(path, opts = {}) {
    // On weak signal a request can hang for half a minute. Give up after 8 seconds and work from
    // this device's copy instead, the same as being offline.
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller && setTimeout(() => controller.abort(), 8000);
    let res;
    try {
      res = await fetch(path, {
        method: opts.method || "GET",
        headers: {
          ...(opts.body ? { "Content-Type": "application/json" } : {}),
          ...(opts.account ? { "X-Uno-Account": encodeURIComponent(opts.account) } : {}),
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        credentials: "same-origin",
        signal: controller ? controller.signal : undefined,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {}
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      err.fromServer = !!(data && data.error);
      err.code = data && data.code;
      throw err;
    }
    return data;
  }

  const Auth = {
    me: () => api("/api/auth/me"),
    login: (email, password) => api("/api/auth/login", { method: "POST", body: { email, password } }),
    signup: (email, password) => api("/api/auth/signup", { method: "POST", body: { email, password } }),
    logout: (email) => api("/api/auth/logout", { method: "POST", account: email }),
  };

  function setSession(email) {
    session = email || null;
    if (email) localStorage.setItem(EMAIL_KEY, email);
    else localStorage.removeItem(EMAIL_KEY);
  }

  // A cookie and the offline cache are shared by the browser's tabs. An old
  // tab must not rewrite a new account's cache or send its old score sheet.
  function lockAccount() {
    if (accountLocked) return;
    accountLocked = true;
    clearTimeout(pushTimer);
    pushAgain = false;
    closeSheet();
    state = { version: STATE_VERSION, groups: [] };
    bases = {};
    deletedIds = [];
    // Do not clear shared storage here: the other tab now owns it, and any
    // previous pending edits belong to the account-scoped backup.
    app.innerHTML = `<div class="auth"><div class="card auth-card">
      <h2>Account changed</h2>
      <p role="status">The account changed in another tab. Reopen this tab to continue.</p>
      <button type="button" class="btn primary block" data-reopen-account>Reopen tab</button>
    </div></div>`;
    document.querySelectorAll(".toast").forEach((toast) => toast.remove());
    app.querySelector("[data-reopen-account]")?.focus();
  }

  function checkAccount() {
    if (accountLocked) return false;
    if (!session) return true;
    const email = localStorage.getItem(EMAIL_KEY);
    const owner = localStorage.getItem(OWNER_KEY);
    if (email !== session || (owner && owner !== session)) {
      lockAccount();
      return false;
    }
    return true;
  }

  function accountError(err) {
    if (err && err.code === "account_changed") {
      lockAccount();
      return true;
    }
    return !checkAccount();
  }

  function accountSnapshot() {
    return JSON.stringify([localStorage.getItem(EMAIL_KEY), localStorage.getItem(OWNER_KEY)]);
  }

  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === EMAIL_KEY || event.key === OWNER_KEY) checkAccount();
  });

  // Storage events can be delayed while a tab sleeps. Check before any stale
  // score, export, keyboard or menu action gets to its handler as well.
  for (const type of ["click", "keydown", "change"]) {
    document.addEventListener(type, (event) => {
      if (accountLocked && event.target.closest?.("[data-reopen-account]")) {
        if (type === "click") window.location.reload();
        return;
      }
      if (!checkAccount()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }

  // Preserve the latest persisted edits, not a different tab's older memory.
  // This also retains a deletion-only queue when leaving the last group.
  function backupCachedEdits(email, legacyOwner = null) {
    if ((localStorage.getItem(OWNER_KEY) || legacyOwner) !== email ||
        localStorage.getItem(PENDING_KEY) !== "1") return;
    try {
      const cached = loadState();
      const deleted = JSON.parse(localStorage.getItem(DEL_KEY) || "[]");
      localStorage.setItem(BACKUP_PREFIX + email, JSON.stringify({ state: cached, deletedIds: deleted }));
    } catch {}
  }

  function persistDeleted() {
    try {
      localStorage.setItem(DEL_KEY, JSON.stringify(deletedIds));
    } catch {}
  }

  let bases = (() => {
    try {
      return JSON.parse(localStorage.getItem(BASE_KEY)) || {};
    } catch {
      return {};
    }
  })();

  function rememberBases(groups) {
    bases = {};
    // A deep copy: the app edits groups in place, and the base must stay as the server sent it.
    for (const g of groups) bases[g.id] = JSON.parse(JSON.stringify(g));
    try {
      localStorage.setItem(BASE_KEY, JSON.stringify(bases));
    } catch {}
  }

  function applyServerGroups(groups) {
    state = normalizeState({ ...state, groups: Array.isArray(groups) ? groups : [] });
    rememberBases(state.groups);
    cacheLocal();
    // The whole cache and every base are now the server's copy, nulls included.
    setSitoutCache(true);
  }

  // Three-way merge of one group: what this device started from (base), what it has now (mine) and
  // the newer server copy (theirs). Games and players merge by id, so both people's new games stay.
  // A side that changed something wins over a side that didn't; when both changed the same game,
  // this device's version wins. Something deleted on one side and untouched on the other stays
  // deleted. Without a base, nothing is treated as deleted, so no one's game is lost.
  function mergeGroup(base, mine, theirs) {
    const b = base || { players: [], games: [] };
    const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    const pick = (key) => (same(mine[key], b[key]) ? theirs[key] : mine[key]);
    const mergeList = (baseList, mineList, theirList) => {
      const byId = (list) => new Map((list || []).map((item) => [item.id, item]));
      const B = byId(baseList), M = byId(mineList), T = byId(theirList);
      const out = [];
      for (const id of new Set([...T.keys(), ...M.keys()])) {
        const m = M.get(id), t = T.get(id), old = B.get(id);
        if (m && t) out.push(same(m, old) ? t : m);
        else if (m) { if (!old || !same(m, old)) out.push(m); }
        else if (t) { if (!old || !same(t, old)) out.push(t); }
      }
      return out;
    };
    return normalizeGroup({
      ...theirs,
      name: pick("name"),
      gameType: pick("gameType"),
      target: pick("target"),
      members: pick("members"),
      players: mergeList(b.players, mine.players, theirs.players),
      games: mergeList(b.games, mine.games, theirs.games),
      version: theirs.version,
    });
  }

  function changedGroups() {
    return state.groups.filter((g) => !bases[g.id] || JSON.stringify(g) !== JSON.stringify(bases[g.id]));
  }

  // Some pushed groups were saved by someone else first. Fold this device's edits into their newer
  // copies, take the server copy of everything else, and push again from the new versions.
  function resolveConflicts(serverGroups, conflicts) {
    const mine = new Map(state.groups.map((g) => [g.id, g]));
    const onServer = new Set(serverGroups.map((g) => g.id));
    const merged = serverGroups.map((theirs) => {
      const local = mine.get(theirs.id);
      return local && conflicts.includes(theirs.id) ? mergeGroup(bases[theirs.id], local, theirs) : theirs;
    });
    // A group the server didn't take (none here yet) stays local rather than vanishing.
    for (const g of state.groups) if (!onServer.has(g.id)) merged.push(g);
    state = normalizeState({ ...state, groups: merged });
    rememberBases(normalizeState({ groups: serverGroups }).groups);
    cacheLocal();
    if (session) render({ scroll: false });
  }

  function modalOpen() {
    return !!(modalRoot && modalRoot.innerHTML.trim());
  }

  function schedulePush(delay = 800) {
    if (!checkAccount()) return;
    persistDeleted();
    if (!session) return; // signed out → local cache only
    clearTimeout(pushTimer);
    pushTimer = setTimeout(pushNow, delay);
  }

  // Adopt the server's copy and redraw, but only if it changed: a quiet poll shouldn't redraw the
  // screen or move the reader's place in a long history.
  function adoptServer(groups) {
    const before = JSON.stringify(state.groups);
    applyServerGroups(groups);
    if (JSON.stringify(state.groups) !== before && session) render({ scroll: false });
  }

  async function pushNow() {
    if (!session || !checkAccount()) return;
    const account = session;
    if (syncing) {
      // A change landed mid-push: send it once this push finishes instead of dropping it.
      pushAgain = true;
      return;
    }
    clearTimeout(pushTimer);
    syncing = true;
    const sentSeq = editSeq;
    const sentDeleted = deletedIds.slice();
    try {
      const resp = await api("/api/groups", {
        method: "POST",
        account,
        // Only groups this device changed (or has never synced) go up, so a long history isn't
        // resent on every save.
        body: { groups: changedGroups(), deletedIds: sentDeleted, merge: true, sitOut: sitoutCache },
      });
      if (session !== account || !checkAccount()) return;
      deletedIds = deletedIds.filter((id) => !sentDeleted.includes(id));
      persistDeleted();
      setOnline(true);
      const conflicts = (resp && Array.isArray(resp.conflicts) && resp.conflicts) || [];
      if (editSeq === sentSeq && conflicts.length && resp.groups) {
        // Merge now unless a sheet is open, in which case try again once it closes.
        if (modalOpen()) schedulePush(2000);
        else {
          resolveConflicts(resp.groups, conflicts);
          pushAgain = true;
        }
      } else if (editSeq === sentSeq) {
        setPending(false);
        // Adopt the server's view only when the user isn't mid-edit in a sheet.
        if (resp && resp.groups && !modalOpen()) adoptServer(resp.groups);
      } else {
        pushAgain = true; // newer edits than this push carried: keep them and send them next
      }
    } catch (err) {
      if (session !== account || accountError(err)) return;
      if (err.status === 401) handleSignedOut();
      else if (err.status === 413) {
        // Not a connection problem: retrying sends the same too-large save. Say so once; the
        // edits stay on this device.
        if (!tooLargeShown) toast("This group's history is too large to sync. Your games are saved on this device.");
        tooLargeShown = true;
      } else {
        setOnline(false);
        schedulePush(15000); // keep trying; the edit stays cached and marked unsynced meanwhile
      }
    } finally {
      syncing = false;
      if (pushAgain && session) {
        pushAgain = false;
        schedulePush();
      }
    }
  }

  async function pull() {
    if (!session || !checkAccount()) return;
    const account = session;
    // Unsynced edits go up first; the push brings the server's copy back down with them.
    if (pending || syncing) {
      if (!syncing) await pushNow();
      return;
    }
    try {
      const resp = await api("/api/groups", { account });
      if (session !== account || !checkAccount()) return;
      setOnline(true);
      if (pending || syncing) return; // an edit landed while this pull was in flight
      if (resp && resp.groups && !modalOpen()) adoptServer(resp.groups);
    } catch (err) {
      if (session !== account || accountError(err)) return;
      if (err.status === 401) handleSignedOut();
      else setOnline(false);
    }
  }

  // The local copy belongs to one account. If a different account signs in on this device, the
  // previous account's unsynced edits are set aside under its own key rather than pushed into the
  // new account, and come back when that account signs in again.
  function claimLocalFor(email, previousEmail = null) {
    const storedOwner = localStorage.getItem(OWNER_KEY);
    // A cache without owner metadata is truly unclaimed only if no account
    // was known. Legacy signed-in caches still belong to their previous email.
    const owner = storedOwner || previousEmail;
    try {
      if (owner && owner !== email) {
        backupCachedEdits(owner, previousEmail);
        state = { version: STATE_VERSION, groups: [] };
        deletedIds = [];
        setPending(false);
        setSitoutCache(false);
        rememberBases([]);
        cacheLocal();
        persistDeleted();
      }
      const saved = localStorage.getItem(BACKUP_PREFIX + email);
      if (saved && (!storedOwner || owner !== email)) {
        const parsed = JSON.parse(saved);
        state = normalizeState(parsed.state);
        deletedIds = Array.isArray(parsed.deletedIds) ? parsed.deletedIds : [];
        setPending(true);
        // A copy set aside earlier may have been saved by the old app, with 0 for each sitter.
        setSitoutCache(false);
        cacheLocal();
        persistDeleted();
        localStorage.removeItem(BACKUP_PREFIX + email);
      }
      localStorage.setItem(OWNER_KEY, email);
    } catch {}
  }

  function setOnline(v) {
    if (online === v) return;
    online = v;
    renderBanner();
  }

  function renderBanner() {
    let b = document.getElementById("net-banner");
    if (online) {
      if (b) b.remove();
      return;
    }
    if (!b) {
      b = document.createElement("div");
      b.id = "net-banner";
      b.className = "net-banner";
      b.setAttribute("role", "status");
      document.body.appendChild(b);
    }
    b.textContent = "● Offline — changes are saved here and sync when you reconnect.";
  }

  function handleSignedOut() {
    // Keep their email in the box, so logging back in is just the password.
    if (session && !authDraftEmail) authDraftEmail = session;
    setSession(null);
    renderAuth("Your session expired — please log in again.");
  }

  // What the sign-in screen says when a request fails. A dropped connection or a timeout has no
  // status, and the browser's own wording ("Failed to fetch", "Load failed", "signal is aborted")
  // means nothing to someone at the table.
  function authErrorMessage(err, mode) {
    if (!err || !err.status) return "Can't reach the server. Check your connection and try again.";
    if (err.status === 401 && mode === "login") return "Wrong email or password. New here? Tap Sign up above.";
    if (err.fromServer) return err.message;
    if (err.status >= 500) return `The server had a problem (${err.status}). Try again in a moment.`;
    return err.message || "Could not sign in. Please try again.";
  }

  // Owner check that also works for groups created locally before first sync.
  function isOwner(g) {
    return !g.ownerEmail || g.ownerEmail === session || g.isOwner === true;
  }

  /* ---------------- Helpers ---------------- */

  function todayISO() {
    const d = new Date();
    const off = d.getTimezoneOffset();
    return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
  }

  function fmtDate(iso) {
    const d = new Date(iso + "T00:00:00");
    if (isNaN(d)) return "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  // Games from another year carry it (Uno ’25), so last December's games don't read like this one's.
  function yearMark(iso) {
    const year = String(iso || "").slice(0, 4);
    return /^\d{4}$/.test(year) && year !== todayISO().slice(0, 4) ? ` ’${year.slice(2)}` : "";
  }

  function fmtNum(n) {
    return (n || 0).toLocaleString();
  }

  function getGroup(id) {
    return state.groups.find((g) => g.id === id) || null;
  }

  function colorFor(id) {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return UNO_COLORS[h % UNO_COLORS.length];
  }

  function initials(name) {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  // Cumulative totals + win counts for a group.
  // Whether a player was part of a game: everyone, except a player added later, for earlier games.
  // When a game was added or a player joined, in milliseconds. Older saves have neither.
  function isStamp(v) {
    return Number.isInteger(v) && v > 0 && v < 1e14;
  }

  // Games in the order they were played: by date, then by when each was added on that date,
  // so a sync that merges two devices' games keeps the same order everywhere.
  function byPlayed(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return (a.at || 0) - (b.at || 0);
  }

  // A player added to a group with games only counts from when they joined. With both times
  // known that is exact, so someone added during tonight's play doesn't share tonight's earlier
  // games; with older data it falls back to the day they joined.
  function playedIn(p, game) {
    if (!p.since) return true;
    if (isStamp(p.sinceAt) && isStamp(game.at)) return game.at >= p.sinceAt;
    return game.date >= p.since;
  }

  // A player marked as sitting a game out has a null score for it: in the group then, but not
  // playing that game.
  function satOut(p, game) {
    return playedIn(p, game) && !!game.scores && game.scores[p.id] === null;
  }

  // A player's points in a game, or null if they didn't play it (added to the group later, or
  // sat it out). Wins read scores through this; totals add the sit-out charge (chargeOf).
  function scoreOf(p, game) {
    if (!playedIn(p, game) || satOut(p, game)) return null;
    return Number((game.scores && game.scores[p.id]) || 0);
  }

  // The players who played a game, as opposed to everyone in the group.
  function playersIn(players, game) {
    return players.filter((p) => scoreOf(p, game) !== null);
  }

  // Sitting a game out is charged that game's highest score among the players who played it, so
  // skipping a hand never buys a lower total (lowest total wins). The scores kept for players
  // since removed from the group count too, so removing someone never changes anyone else's
  // total. With nobody's score to go by, it's 0.
  function chargeOf(group, game) {
    const byId = new Map(group.players.map((p) => [p.id, p]));
    let high = 0;
    for (const [id, raw] of Object.entries(game.scores || {})) {
      if (raw === null) continue;
      const p = byId.get(id);
      if (p && !playedIn(p, game)) continue;
      high = Math.max(high, Number(raw) || 0);
    }
    return high;
  }

  // What a game adds to a player's total: their score, the charge if they sat it out, or null
  // if they weren't in the group for it. `whole` is the full group, for the charge, when
  // `group` holds only some of its players (a match's roster).
  function pointsOf(p, game, whole) {
    if (satOut(p, game)) return chargeOf(whole, game);
    return scoreOf(p, game);
  }

  function standings(group, games = group.games, whole = group) {
    const rows = group.players.map((p) => ({
      id: p.id,
      name: p.name,
      total: 0,
      wins: 0,
      played: 0,
      sat: 0,
    }));
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

    for (const game of games) {
      let min = Infinity;
      for (const p of group.players) {
        if (satOut(p, game)) {
          // Charged the game's highest score, and never its winner.
          byId[p.id].total += chargeOf(whole, game);
          byId[p.id].sat += 1;
          continue;
        }
        const v = scoreOf(p, game);
        if (v === null) continue;
        byId[p.id].total += v;
        byId[p.id].played += 1;
        if (v < min) min = v;
      }
      // Uno scoring: the round winner goes out with 0 — the LOWEST score wins. Only players who
      // played the game can win it.
      if (min < Infinity) {
        for (const p of group.players) {
          if (scoreOf(p, game) === min) byId[p.id].wins += 1;
        }
      }
    }
    // Lowest cumulative total is in the lead.
    rows.sort((a, b) => a.total - b.total);
    return rows;
  }

  // With a game-over score, the tally is a run of matches. Each match ends with the
  // game that takes someone to the score, and the next game starts a fresh one.
  // Worked out from the games every time, so editing or deleting an old game, or
  // changing the score, redraws the matches with nothing stored. A player added to
  // the group partway through a match joins from the next match, so nobody wins a
  // match they started late (or never played) by sitting at 0.
  function matches(group) {
    const target = group.target > 0 ? group.target : 0;
    // Who plays a match: everyone who had joined by its first game. If that leaves fewer than
    // two (say the original players were all removed), it's whoever played that first game.
    // Sitting out a game doesn't take a player off the match it's in.
    const roster = (game) => {
      const joined = group.players.filter((p) => playedIn(p, game));
      return joined.length >= 2 || !game.scores
        ? joined
        : group.players.filter((p) => p.id in game.scores && game.scores[p.id] !== null);
    };
    const done = [];
    let start = 0;
    let players = null;
    if (target) {
      const totals = {};
      group.games.forEach((game, i) => {
        if (!players) players = roster(game);
        if (players.length < 2) {
          // Nobody to play a match against: leave this game out of the matches.
          start = i + 1;
          players = null;
          return;
        }
        let over = false;
        for (const p of players) {
          // A sat-out game counts here as it does in the totals: at the game's highest score.
          const v = pointsOf(p, game, group);
          if (v === null) continue;
          totals[p.id] = (totals[p.id] || 0) + v;
          if (totals[p.id] >= target) over = true;
        }
        if (!over) return;
        const games = group.games.slice(start, i + 1);
        const rows = standings({ ...group, players }, games, group);
        const best = rows.length ? rows[0].total : 0;
        done.push({ games, rows, winners: rows.filter((r) => r.total === best).map((r) => r.id) });
        start = i + 1;
        players = null;
        for (const k in totals) delete totals[k];
      });
    }
    const games = group.games.slice(start);
    const inPlay = target ? players || roster({ date: todayISO(), at: Date.now() }) : group.players;
    const waiting = group.players.filter((p) => !inPlay.includes(p));
    const matchWins = {};
    for (const m of done) for (const id of m.winners) matchWins[id] = (matchWins[id] || 0) + 1;
    return {
      target,
      done,
      current: { games, rows: standings({ ...group, players: inPlay }, games, group), waiting },
      matchWins,
    };
  }

  // What the leaderboard shows: the match in play, or the one that just ended until
  // the next game is added. Without a game-over score, the whole perpetual tally.
  function board(group) {
    const m = matches(group);
    if (!m.target) return { rows: standings(group), games: group.games, ended: null, number: 0, m };
    const last = m.done[m.done.length - 1];
    if (!m.current.games.length && last) {
      return { rows: last.rows, games: last.games, ended: last, number: m.done.length, m };
    }
    return { rows: m.current.rows, games: m.current.games, ended: null, number: m.done.length + 1, m };
  }

  // Everyone tied for the lowest total leads together, and tied players share a rank.
  function leaderIds(rows) {
    if (!rows.length) return [];
    const best = rows[0].total;
    return rows.filter((r) => r.total === best).map((r) => r.id);
  }

  function rankOf(rows, i) {
    return rows.findIndex((r) => r.total === rows[i].total) + 1;
  }

  // How two players of a group stack up, from the games they both played: a game either of them
  // sat out, or that came before one of them joined, has no pair of scores to compare. In each
  // game the lower of the two scores comes out ahead, whoever else was playing. `wins` and
  // `matches` are the leaderboard's own idea of winning, against everyone in the group, counted
  // over the games they both played and the finished matches they were both in.
  function rivalry(group, a, b) {
    const games = group.games.filter((game) => scoreOf(a, game) !== null && scoreOf(b, game) !== null);
    const sat = group.games.filter(
      (game) => playedIn(a, game) && playedIn(b, game) && (satOut(a, game) || satOut(b, game))
    ).length;
    const side = (p) => ({ id: p.id, name: p.name, ahead: 0, points: 0, best: 0, longest: 0, wins: 0, matches: 0 });
    const A = side(a);
    const B = side(b);
    let ties = 0;
    // Who came out ahead in the latest games in a row. A tie ends the run.
    let run = { id: null, n: 0 };
    for (const game of games) {
      const x = scoreOf(a, game);
      const y = scoreOf(b, game);
      A.points += x;
      B.points += y;
      if (x === y) {
        ties += 1;
        run = { id: null, n: 0 };
        continue;
      }
      const w = x < y ? A : B;
      w.ahead += 1;
      w.best = Math.max(w.best, Math.abs(x - y));
      run = { id: w.id, n: run.id === w.id ? run.n + 1 : 1 };
      w.longest = Math.max(w.longest, run.n);
    }
    const wins = Object.fromEntries(standings(group, games).map((r) => [r.id, r.wins]));
    const both = matches(group).done.filter((m) => [a, b].every((p) => m.rows.some((r) => r.id === p.id)));
    for (const s of [A, B]) {
      s.wins = wins[s.id] || 0;
      s.matches = both.filter((m) => m.winners.includes(s.id)).length;
    }
    return { a: A, b: B, games, ties, sat, run, matches: both.length };
  }

  // The two players a rivalry page shows: the pair in the address while both are still in the
  // group, otherwise the closest to the top of the board who have played each other.
  function rivalPair(group, aId, bId) {
    const byId = new Map(group.players.map((p) => [p.id, p]));
    if (aId !== bId && byId.has(aId) && byId.has(bId)) return [byId.get(aId), byId.get(bId)];
    const order = [...new Set([...board(group).rows.map((r) => byId.get(r.id)), ...group.players])];
    for (let j = 1; j < order.length; j++) {
      for (let i = 0; i < j; i++) {
        if (group.games.some((game) => scoreOf(order[i], game) !== null && scoreOf(order[j], game) !== null)) {
          return [order[i], order[j]];
        }
      }
    }
    return order.slice(0, 2);
  }

  function rivalryHash(groupId, aId, bId) {
    return `#/g/${encodeURIComponent(groupId)}/vs${aId ? `/${encodeURIComponent(aId)}/${encodeURIComponent(bId)}` : ""}`;
  }

  // What a screen reader hears for a row in the history: the date and every score, not only
  // "Edit this game".
  function gameLabel(group, game) {
    const scores = group.players
      .filter((p) => playedIn(p, game))
      .map((p) =>
        satOut(p, game) ? `${p.name} sat out, charged ${fmtNum(chargeOf(group, game))}` : `${p.name} ${fmtNum(scoreOf(p, game))}`
      )
      .join(", ");
    return `Edit game from ${fmtDate(game.date)}${yearMark(game.date)}: ${scores}`;
  }

  function leadNames(group, rows) {
    const ids = leaderIds(rows);
    return rows.filter((r) => ids.includes(r.id)).map((r) => r.name).join(" & ");
  }

  function winnerNames(group, match) {
    return group.players
      .filter((p) => match.winners.includes(p.id))
      .map((p) => p.name)
      .join(" & ");
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }

  /* ---------------- Router ---------------- */

  function route() {
    const hash = location.hash || "#/";
    // Ids are encoded in the address, so a slash only ever separates its parts.
    const vs = hash.match(/^#\/g\/([^/]+)\/vs(?:\/([^/]+)\/([^/]+))?$/);
    if (vs) {
      const [id, a, b] = vs.slice(1).map((v) => (v ? decodeURIComponent(v) : null));
      return { view: "rivalry", id, a, b };
    }
    const m = hash.match(/^#\/g\/(.+)$/);
    if (m) return { view: "group", id: decodeURIComponent(m[1]) };
    return { view: "home" };
  }

  function go(hash) {
    if (location.hash === hash) render();
    else location.hash = hash;
  }

  window.addEventListener("hashchange", () => render());

  // Enter in the email or password box submits the auth form. (Enter on the Log in / Sign up
  // buttons switches tabs, as a click does.)
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches && e.target.matches(".auth-card input")) {
      e.preventDefault();
      submitAuth();
    }
  });

  /* ---------------- Rendering ---------------- */

  const app = document.getElementById("app");

  function render({ scroll = true } = {}) {
    if (!checkAccount()) return;
    if (!session) {
      renderAuth();
      return;
    }
    const r = route();
    if (r.view === "group" || r.view === "rivalry") {
      const g = getGroup(r.id);
      if (!g) {
        go("#/");
        return;
      }
      if (r.view === "rivalry") {
        const [a, b] = rivalPair(g, r.a, r.b);
        // Put the pair picked for them in the address, so a sync that reorders the board while
        // they're reading doesn't swap in other players.
        if (a.id !== r.a || b.id !== r.b) history.replaceState(null, "", rivalryHash(g.id, a.id, b.id));
        renderRivalry(g, a, b);
      } else renderGroup(g);
    } else {
      renderHome();
    }
    if (scroll) window.scrollTo(0, 0);
  }

  function renderHome() {
    const groups = state.groups;
    let body = "";

    if (groups.length === 0) {
      body = `
        <div class="empty">
          <div class="big">🃏</div>
          <div>No groups yet.</div>
          <div class="hint">Create a group of players to start tracking.</div>
        </div>`;
    } else {
      body =
        `<div class="section-label">Your groups</div>` +
        groups
          .map((g) => {
            const gt = gameType(g.gameType);
            const bd = board(g);
            const leader = bd.rows[0];
            const games = g.games.length;
            const leadTxt = !g.games.length
              ? "No games yet"
              : bd.ended
              ? `${escapeHtml(winnerNames(g, bd.ended))} won match ${bd.number}`
              : bd.games.length
              ? `${escapeHtml(leadNames(g, bd.rows))} lead${leaderIds(bd.rows).length > 1 ? "" : "s"}${
                  bd.number ? ` match ${bd.number}` : ""
                } · ${fmtNum(leader.total)}`
              : `Match ${bd.number} starts next game`;
            const shared = (g.members && g.members.length) || g.isOwner === false;
            return `
              <div class="group-row" role="button" tabindex="0" data-go="#/g/${encodeURIComponent(g.id)}">
                <div class="group-badge" style="background:${colorFor(g.id)}">${escapeHtml(
              initials(g.name)
            )}</div>
                <div class="meta">
                  <div class="name">${escapeHtml(g.name)}${
              shared ? ' <span class="shared-tag">shared</span>' : ""
            }</div>
                  <div class="sub"><span class="game-type-pill">${escapeHtml(gt.label)}</span> ${games} ${
              gt.noun
            }${games === 1 ? "" : "s"} · ${leadTxt}</div>
                </div>
                <div class="chev">›</div>
              </div>`;
          })
          .join("");
    }

    app.innerHTML = `
      <div class="brand-header">
        <div>
          <h1 class="brand"><span class="uno">Uno</span> <span class="dos">Dos</span> <span class="tres">Tres</span></h1>
          <div class="tagline">Perpetual game-night glory</div>
        </div>
        <button class="icon-btn" data-action="menu-home" aria-label="Menu">⋯</button>
      </div>
      ${body}
      <button class="fab" data-action="new-group">＋ New group</button>
    `;
  }

  function renderGroup(g) {
    const gt = gameType(g.gameType);
    const bd = board(g);
    const st = bd.rows;
    const totalGames = g.games.length;
    const inPlay = bd.games.length > 0;
    const matchWins = bd.m.matchWins;
    const anyMatchWon = bd.m.done.length > 0;
    // Games won stays the all-time count, like matches won, even when the board shows one match.
    const gameWins = Object.fromEntries(standings(g).map((r) => [r.id, r.wins]));

    const leaders = leaderIds(st);
    const lb = st
      .map((row, i) => {
        const leader = bd.ended ? bd.ended.winners.includes(row.id) : inPlay && leaders.includes(row.id);
        const won = matchWins[row.id] || 0;
        return `
          <div class="lb-row ${leader ? "leader" : ""}">
            <div class="lb-rank">${rankOf(st, i)}</div>
            <div class="lb-name">${escapeHtml(row.name)} ${
          leader ? `<span class="crown">${bd.ended ? "🏆" : "👑"}</span>` : ""
        }<div class="lb-wins">${gameWins[row.id]} game${gameWins[row.id] === 1 ? "" : "s"} won${
          anyMatchWon ? ` · ${won} match${won === 1 ? "" : "es"}` : ""
        }</div>${
          // Games and matches won are all-time counts; sitting out is counted on its own line,
          // for the match on the board when there is a game-over score.
          row.sat
            ? `<div class="lb-wins lb-sat">Sat out ${row.sat} game${row.sat === 1 ? "" : "s"}${
                bd.m.target ? " this match" : ""
              }</div>`
            : ""
        }</div>
            <div class="lb-score">${fmtNum(row.total)}</div>
          </div>`;
      })
      .join("");

    // Game-over score: progress in the match in play, or who won the one that just ended.
    let targetBlock = "";
    if (bd.m.target && st.length && totalGames > 0) {
      const closest = st[st.length - 1]; // highest total = closest to ending the match
      const waiting = bd.m.current.waiting;
      if (bd.ended) {
        // When the player over the score sat out the game that ended the match, it was the
        // charge for sitting out that took them there, so say that rather than "hit".
        const lastGame = bd.ended.games[bd.ended.games.length - 1];
        const closestPlayer = g.players.find((p) => p.id === closest.id);
        const bySitting = !!closestPlayer && !!lastGame && satOut(closestPlayer, lastGame);
        targetBlock = `
        <div class="target-bar"><div class="target-fill" style="width:100%"></div></div>
        <div class="target-note win">🏁 ${escapeHtml(closest.name)} ${
          bySitting ? `passed ${fmtNum(bd.m.target)} with a sat-out game` : `hit ${fmtNum(bd.m.target)}`
        }. ${escapeHtml(
          winnerNames(g, bd.ended)
        )} ${bd.ended.winners.length > 1 ? "share" : "wins"} match ${bd.number} with the lowest score!</div>
        <div class="target-note">The next game you add starts match ${bd.number + 1} from 0.</div>`;
      } else if (inPlay) {
        const pct = Math.min(100, Math.round((closest.total / bd.m.target) * 100));
        targetBlock = `
        <div class="target-bar"><div class="target-fill" style="width:${pct}%"></div></div>
        <div class="target-note">Match ${bd.number} ends at ${fmtNum(bd.m.target)} · ${escapeHtml(closest.name)} is ${fmtNum(
          bd.m.target - closest.total
        )} away</div>${
          waiting.length
            ? `<div class="target-note">${escapeHtml(waiting.map((p) => p.name).join(" & "))} join${
                waiting.length === 1 ? "s" : ""
              } from match ${bd.number + 1}.</div>`
            : ""
        }`;
      }
    }

    // When anyone on the board sat a game out, one line says how that scored.
    const satNote = st.some((r) => r.sat)
      ? `
        <div class="target-note sat-note">Anyone who sits out gets that game's highest score.</div>`
      : "";

    // The way to the rivalry page, once there's a game to compare.
    const rivalryLink = totalGames
      ? `
        <div class="rivalry-link" role="button" tabindex="0" data-go="${escapeHtml(rivalryHash(g.id))}">
          <span>${g.players.length > 2 ? "Rivalries: compare two players" : "Rivalry: see how you stack up"}</span>
          <span class="chev" aria-hidden="true">›</span>
        </div>`
      : "";

    // History (newest first), with a line under each game that ended a match.
    const endedBy = new Map(bd.m.done.map((m, i) => [m.games[m.games.length - 1].id, { m, n: i + 1 }]));
    const games = [...g.games].reverse();
    let history;
    if (games.length === 0) {
      history = `<div class="empty"><div class="big">${gt.emptyIcon}</div><div>No ${escapeHtml(
        gt.label
      )} games recorded.</div><div class="hint">Tap “Add game” to log a round.</div></div>`;
    } else {
      history = games
        .map((game) => {
          const gameGt = gameType(game.gameType || g.gameType);
          let min = Infinity;
          for (const p of playersIn(g.players, game)) min = Math.min(min, scoreOf(p, game));
          const parts = g.players
            .filter((p) => playedIn(p, game))
            .map((p) => {
              if (satOut(p, game)) {
                return `<span class="sat-out">${escapeHtml(p.name)} <span class="pts">sat out (${fmtNum(
                  chargeOf(g, game)
                )})</span></span>`;
              }
              const v = scoreOf(p, game);
              const win = v === min;
              return `<span class="${win ? "winner" : ""}">${escapeHtml(
                p.name
              )} <span class="pts">${fmtNum(v)}</span></span>`;
            })
            .join('<span class="sep">·</span>');
          const end = endedBy.get(game.id);
          return `${
            end
              ? `<div class="match-end">🏆 ${escapeHtml(winnerNames(g, end.m))} won match ${end.n}</div>`
              : ""
          }
            <div class="game-row" role="button" tabindex="0" aria-label="${escapeHtml(gameLabel(g, game))}" data-edit-game="${escapeHtml(game.id)}">
              <div class="game-date">${fmtDate(game.date)}<span>${escapeHtml(gameGt.label)}${yearMark(game.date)}</span></div>
              <div class="game-scores">${parts}</div>
              <div class="game-chev">›</div>
            </div>`;
        })
        .join("");
    }

    app.innerHTML = `
      <div class="topbar">
        <button class="icon-btn" data-go="#/" aria-label="Back">‹</button>
        <div class="title-wrap">
          <h1 class="title">${escapeHtml(g.name)}</h1>
          <div class="title-sub">${escapeHtml(gt.label)} · ${escapeHtml(gt.summary)}</div>
        </div>
        <button class="icon-btn" data-action="menu-group" data-id="${escapeHtml(g.id)}" aria-label="Group menu">⋯</button>
      </div>

      <div class="card pad-0">
        ${lb}
        ${targetBlock}${satNote}${rivalryLink}
      </div>

      <div class="row-between">
        <div class="section-label" style="margin-top:22px">History · ${totalGames} game${
      totalGames === 1 ? "" : "s"
    }</div>
      </div>
      <div class="card pad-0">${history}</div>

      <button class="fab" data-action="add-game" data-id="${escapeHtml(g.id)}">＋ Add game</button>
    `;
  }

  // Two players head to head. Everything on it is worked out from the saved games each time, by
  // the same rules as the leaderboard, so an edited game shows here as soon as it's saved.
  const RECENT_GAMES = 10;

  function renderRivalry(g, pa, pb) {
    const r = rivalry(g, pa, pb);
    const { a, b } = r;
    const n = r.games.length;
    const many = g.players.length > 2;
    const plural = (count, word) => `${fmtNum(count)} ${word}${count === 1 ? "" : "s"}`;

    const leftOut = r.sat ? `${plural(r.sat, "game")} left out because one or both of them sat out.` : "";

    // With more than two players, each name is a picker. The player on the other side can't be
    // picked twice.
    const who = (p, other, key, label) =>
      many
        ? `<select class="rival-pick" data-rival="${key}" aria-label="${label}">${g.players
            .map((x) => `<option value="${escapeHtml(x.id)}"${x.id === p.id ? " selected" : x.id === other.id ? " disabled" : ""}>${escapeHtml(x.name)}</option>`)
            .join("")}</select>`
        : `<div class="rival-name">${escapeHtml(p.name)}</div>`;

    let body;
    if (!n) {
      body = `
        <div class="empty">
          <div class="big">🤝</div>
          <div>${escapeHtml(a.name)} and ${escapeHtml(b.name)} haven't played the same game yet.</div>
          <div class="hint">${leftOut || "Their rivalry starts with the next game they both play."}</div>
        </div>`;
    } else {
      const lead = a.ahead === b.ahead ? null : a.ahead > b.ahead ? a : b;
      const gap = Math.abs(a.ahead - b.ahead);
      const headline = lead ? `${escapeHtml(lead.name)} leads by ${fmtNum(gap)}` : "All square";
      const runner = r.run.n >= 2 ? (r.run.id === a.id ? a : b) : null;
      const share = (count) => `${(count / n) * 100}%`;

      // One line of the side-by-side table. `better` is which side the figure favors: 1, -1 or 0.
      const row = (label, x, y, better) => `
          <tr>
            <td class="${better > 0 ? "better" : ""}">${x}</td>
            <th scope="row">${label}</th>
            <td class="${better < 0 ? "better" : ""}">${y}</td>
          </tr>`;
      const more = (x, y) => Math.sign(x - y);
      const oneDecimal = (v) => Math.round(v * 10) / 10;
      const fmtAvg = (v) => v.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      const avgA = oneDecimal(a.points / n);
      const avgB = oneDecimal(b.points / n);
      const orDash = (v) => (v ? fmtNum(v) : `<span aria-label="none">–</span>`);

      const recent = r.games
        .slice(-RECENT_GAMES)
        .reverse()
        .map((game) => {
          const x = scoreOf(pa, game);
          const y = scoreOf(pb, game);
          const score = (p, v, won) =>
            `<span class="${won ? "winner" : ""}">${escapeHtml(p.name)} <span class="pts">${fmtNum(v)}</span></span>`;
          return `
          <div class="game-row still">
            <div class="game-date">${fmtDate(game.date)}<span>${escapeHtml(
            gameType(game.gameType || g.gameType).label
          )}${yearMark(game.date)}</span></div>
            <div class="game-scores">${score(pa, x, x < y)}<span class="sep">·</span>${score(pb, y, y < x)}</div>
          </div>`;
        })
        .join("");

      body = `
        <div class="card rival-card">
          <div class="rival-sides">
            <div class="rival-score a"><span class="sr-only">${escapeHtml(a.name)} came out ahead: </span>${fmtNum(a.ahead)}</div>
            <div class="rival-score b"><span class="sr-only">${escapeHtml(b.name)} came out ahead: </span>${fmtNum(b.ahead)}</div>
          </div>
          <div class="rival-bar" aria-hidden="true"><span class="a" style="width:${share(a.ahead)}"></span><span class="tie" style="width:${share(
        r.ties
      )}"></span><span class="b" style="width:${share(b.ahead)}"></span></div>
          <div class="rival-headline">${headline}${r.ties ? ` · ${plural(r.ties, "tie")}` : ""}</div>
          ${
            runner
              ? `<div class="rival-run">${escapeHtml(runner.name)} came out ahead in the last ${fmtNum(r.run.n)}.</div>`
              : ""
          }
          <div class="hint">From the ${n === 1 ? "one game" : `${fmtNum(n)} games`} they both played. The lower of their two scores comes out ahead.${leftOut ? ` ${leftOut}` : ""}</div>
        </div>

        <h2 class="section-label">Side by side</h2>
        <div class="card pad-0">
          <table class="rival-table">
            <thead><tr><th scope="col">${escapeHtml(a.name)}</th><td></td><th scope="col">${escapeHtml(b.name)}</th></tr></thead>
            <tbody>
              ${row("Average points a game", fmtAvg(avgA), fmtAvg(avgB), more(avgB, avgA))}
              ${row("Biggest winning gap", orDash(a.best), orDash(b.best), more(a.best, b.best))}
              ${row("Most in a row", orDash(a.longest), orDash(b.longest), more(a.longest, b.longest))}
              ${many ? row("Games won in the group", fmtNum(a.wins), fmtNum(b.wins), more(a.wins, b.wins)) : ""}
              ${
                r.matches
                  ? row(`Matches won, of ${fmtNum(r.matches)}`, fmtNum(a.matches), fmtNum(b.matches), more(a.matches, b.matches))
                  : ""
              }
            </tbody>
          </table>
        </div>

        <h2 class="section-label">${n > RECENT_GAMES ? `Last ${RECENT_GAMES} games together` : "Games together"}</h2>
        <div class="card pad-0">${recent}</div>`;
    }

    // Picking a player, or a sync, redraws the page: a picker that had focus keeps it.
    const focused = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.rival;
    app.innerHTML = `
      <div class="topbar">
        <button class="icon-btn" data-go="#/g/${encodeURIComponent(g.id)}" aria-label="Back to ${escapeHtml(g.name)}">‹</button>
        <div class="title-wrap">
          <h1 class="title">Rivalry</h1>
          <div class="title-sub">${escapeHtml(g.name)}</div>
        </div>
      </div>
      <div class="rival-sides rival-names">
        ${who(pa, pb, "a", "First player")}
        <span class="rival-vs">vs</span>
        ${who(pb, pa, "b", "Second player")}
      </div>
      ${body}
    `;
    const again = focused && app.querySelector(`[data-rival="${focused}"]`);
    if (again) again.focus({ preventScroll: true });
  }

  document.addEventListener("change", (e) => {
    const pick = e.target.closest && e.target.closest("[data-rival]");
    if (!pick) return;
    const g = getGroup(route().id);
    if (!g) return;
    const picked = (key) => app.querySelector(`[data-rival="${key}"]`).value;
    // Replaces the address rather than adding to it, so Back leaves the page instead of stepping
    // through every pair looked at.
    history.replaceState(null, "", rivalryHash(g.id, picked("a"), picked("b")));
    render({ scroll: false });
  });

  /* ---------------- Modal / sheet ---------------- */

  const modalRoot = document.getElementById("modal-root");

  // Where focus was before a sheet opened, so closing the sheet puts it back.
  let sheetOpener = null;
  let sheetOpenerKey = null;

  // A way to find the same control again after the screen is redrawn (saving a game redraws the
  // page, so the button that opened the sheet is a new element by the time focus goes back).
  function focusKey(el) {
    if (!el || !el.getAttribute) return null;
    for (const attr of ["data-edit-game", "data-action", "data-go"]) {
      const v = el.getAttribute(attr);
      if (v != null) return `[${attr}="${String(v).replace(/["\\]/g, "\\$&")}"]`;
    }
    return null;
  }

  // Ties each field's visible label to its box, so a screen reader says "Group name" and tapping
  // the label puts the cursor in the box. Boxes that carry their own aria-label keep it.
  let labelSeq = 0;
  function linkLabels(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll(".field").forEach((field) => {
      const label = field.querySelector("label");
      const input = field.querySelector("input:not([aria-label])");
      if (!label || !input || label.htmlFor) return;
      if (!input.id) input.id = `fld-${++labelSeq}`;
      label.htmlFor = input.id;
    });
  }

  // What Cancel, Escape or the backdrop does on the open sheet when it isn't just closing it:
  // a confirm raised from another sheet goes back to that sheet.
  let sheetCancel = null;

  function cancelSheet() {
    const back = sheetCancel;
    sheetCancel = null;
    if (back) back();
    else closeSheet();
  }

  function openSheet(innerHTML, onMount) {
    if (!checkAccount()) return;
    sheetCancel = null;
    if (!modalOpen()) {
      sheetOpener = document.activeElement;
      sheetOpenerKey = focusKey(sheetOpener);
    }
    modalRoot.innerHTML = `
      <div class="sheet-backdrop" data-close-sheet>
        <div class="sheet" role="dialog" aria-modal="true" tabindex="-1">
          <div class="grab"></div>
          ${innerHTML}
        </div>
      </div>`;
    const sheet = modalRoot.querySelector(".sheet");
    // Screen readers announce the sheet by its heading.
    const title = sheet.querySelector("h2");
    if (title) {
      title.id = "sheet-title";
      sheet.setAttribute("aria-labelledby", "sheet-title");
    }
    linkLabels(sheet);
    if (onMount) onMount(sheet);
    // Move focus into the sheet unless it already put focus on a field.
    if (!sheet.contains(document.activeElement)) sheet.focus({ preventScroll: true });
  }

  function closeSheet() {
    sheetCancel = null;
    modalRoot.innerHTML = "";
    const opener = sheetOpener;
    const key = sheetOpenerKey;
    sheetOpener = null;
    sheetOpenerKey = null;
    if (opener && opener.isConnected && typeof opener.focus === "function") {
      opener.focus({ preventScroll: true });
      return;
    }
    // The page is usually redrawn right after a sheet closes; look for the same control once it is.
    if (key) {
      Promise.resolve().then(() => {
        if (modalOpen()) return;
        const again = app.querySelector(key);
        if (again && typeof again.focus === "function") again.focus({ preventScroll: true });
      });
    }
  }

  // Keyboard: Escape closes a sheet, and Enter or Space works the rows and menu items that act
  // as buttons, the same as a tap.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modalOpen()) {
      e.preventDefault();
      cancelSheet();
      return;
    }
    if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches('[role="button"]:not(button)')) {
      e.preventDefault();
      e.target.click();
    }
  });

  function toast(msg) {
    if (accountLocked) return;
    const t = document.createElement("div");
    t.className = "toast";
    // Announced by screen readers without moving focus.
    t.setAttribute("role", "status");
    t.setAttribute("aria-live", "polite");
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 1900);
  }

  /* ---------------- Sheets: New / Edit group ---------------- */

  // A name typed in the add-player box counts as added: people type the second name and press
  // Create (or Save) without pressing Add first. Returns the list with it, or null when full.
  function withTyped(names, typed) {
    const v = cleanText(typed, "", MAX_NAME);
    if (!v) return names.slice();
    if (names.length >= MAX_PLAYERS) return null;
    return [...names, v];
  }

  function newGroupSheet() {
    let players = [];
    let selectedType = "uno";
    const render = (sheet) => {
      const chips = players
        .map(
          (p, i) =>
            `<span class="player-chip">${escapeHtml(
              p
            )}<span class="x" role="button" tabindex="0" aria-label="Remove ${escapeHtml(p)}" data-rm="${i}">✕</span></span>`
        )
        .join("");
      sheet.querySelector("[data-players]").innerHTML =
        chips || `<span class="hint">Add at least 2 players.</span>`;
      const typed = sheet.querySelector("[data-player]").value;
      const all = withTyped(players, typed);
      sheet.querySelector("[data-create]").disabled = !all || all.length < 2;
      sheet.querySelectorAll("[data-game-type]").forEach((btn) => {
        const on = btn.dataset.gameType === selectedType;
        btn.classList.toggle("on", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
      });
      const hint = sheet.querySelector("[data-game-hint]");
      if (hint) hint.textContent = gameType(selectedType).hint;
    };

    openSheet(
      `
      <h2>New group</h2>
      <div class="field">
        <label>Game</label>
        <div class="mode-picker" role="group" aria-label="Game type">
          ${GAME_TYPE_IDS.map(
            (id) => `<button type="button" class="mode-btn" data-game-type="${id}">${escapeHtml(
              GAME_TYPES[id].label
            )}</button>`
          ).join("")}
        </div>
        <div class="hint" data-game-hint></div>
      </div>
      <div class="field">
        <label>Group name</label>
        <input type="text" data-name maxlength="${MAX_GROUP_NAME}" placeholder="e.g. Greg & Jill" />
      </div>
      <div class="field">
        <label>Players</label>
        <div data-players style="margin-bottom:8px"></div>
        <div class="add-player-inline">
          <input type="text" data-player maxlength="${MAX_NAME}" placeholder="Player name" />
          <button class="btn" data-add-player>Add</button>
        </div>
      </div>
      <div class="field">
        <label>Game-over score (optional)</label>
        <input type="number" data-target min="1" placeholder="e.g. 500 — leave blank for endless" inputmode="numeric" />
        <div class="hint">When anyone reaches this, the lowest total wins the match and the next game starts a new one. Leave blank to keep a perpetual tally.</div>
      </div>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn primary" data-create disabled>Create</button>
      </div>
    `,
      (sheet) => {
        const playerInput = sheet.querySelector("[data-player]");
        sheet.querySelectorAll("[data-game-type]").forEach((btn) => {
          btn.addEventListener("click", () => {
            selectedType = normalizeGameType(btn.dataset.gameType);
            render(sheet);
          });
        });
        const addPlayer = () => {
          if (!playerInput.value.trim()) return;
          const next = withTyped(players, playerInput.value);
          if (!next) { toast(`A group can have up to ${MAX_PLAYERS} players`); return; }
          players = next;
          playerInput.value = "";
          playerInput.focus();
          render(sheet);
        };
        sheet.querySelector("[data-add-player]").addEventListener("click", addPlayer);
        playerInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); addPlayer(); }
        });
        playerInput.addEventListener("input", () => render(sheet));
        sheet.querySelector("[data-players]").addEventListener("click", (e) => {
          const rm = e.target.closest("[data-rm]");
          if (rm) {
            players.splice(Number(rm.dataset.rm), 1);
            render(sheet);
            playerInput.focus();
          }
        });
        sheet.querySelector("[data-create]").addEventListener("click", () => {
          const all = withTyped(players, playerInput.value);
          if (!all || all.length < 2) return;
          const name = cleanText(sheet.querySelector("[data-name]").value, all.join(" & "), MAX_GROUP_NAME);
          const targetRaw = sheet.querySelector("[data-target]").value.trim();
          const target = targetRaw ? normalizeScore(targetRaw) : null;
          const group = {
            id: uid(),
            name,
            gameType: selectedType,
            target: target || null,
            players: all.map((n) => ({ id: uid(), name: n })),
            games: [],
            members: [],
            ownerEmail: session,
            isOwner: true,
          };
          state.groups.push(group);
          save(state);
          closeSheet();
          go("#/g/" + encodeURIComponent(group.id));
        });
        render(sheet);
        sheet.querySelector("[data-name]").focus();
      }
    );
  }

  /* ---------------- Sheets: Add / Edit game ---------------- */

  // A value made safe to put inside a quoted attribute selector. CSS.escape where the browser has
  // it; otherwise quotes and backslashes are escaped by hand.
  function cssStr(v) {
    if (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function") return CSS.escape(String(v));
    return String(v).replace(/["\\]/g, "\\$&");
  }

  function gameSheet(group, existing) {
    const isEdit = !!existing;
    const currentType = gameType((existing && existing.gameType) || group.gameType);
    const date = existing ? existing.date : todayISO();
    // An old game lists only the players who were in it. A player added since would get a box
    // whose number never counted anywhere.
    const inGame = existing ? group.players.filter((p) => playedIn(p, existing)) : group.players;

    // Each player can be marked as sitting this game out: they then have no score for it, rather
    // than a 0 that would win it.
    const rows = inGame
      .map((p) => {
        const out = !!existing && satOut(p, existing);
        return `
        <div class="score-input-row${out ? " is-out" : ""}" data-row="${escapeHtml(p.id)}">
          <div class="pname">${escapeHtml(p.name)}</div>
          <button type="button" class="sit-out-btn" aria-pressed="${out}" data-sit-out="${escapeHtml(p.id)}"
                  aria-label="${escapeHtml(p.name)} sat out this game">Sat out</button>
          <input type="number" inputmode="numeric" min="0" aria-label="${escapeHtml(p.name)} score" data-score="${escapeHtml(p.id)}"
                 value="${existing && !out && existing.scores[p.id] != null ? existing.scores[p.id] : ""}"
                 placeholder="${out ? "—" : "0"}"${out ? " disabled" : ""} />
        </div>`;
      })
      .join("");
    // Everyone in an old game may since have been removed. Its scores stay with it, so there's
    // nothing to type, but the date can still be changed (or the game deleted).
    const noBoxes = isEdit && !inGame.length;

    openSheet(
      `
      <h2>${isEdit ? "Edit game" : "Add game"}</h2>
      <div class="field">
        <label>Date</label>
        <input type="date" data-date value="${date}" />
      </div>
      <div class="field">
        <label>${escapeHtml(currentType.scoreLabel)}</label>
        ${
          noBoxes
            ? `<div class="hint" data-no-boxes>Everyone in this game has since been removed from the group. Its scores stay as they were; you can still change the date or delete it.</div>`
            : `<div class="card pad-0" style="margin:0">${rows}</div>
        <div class="hint">${escapeHtml(currentType.hint)} Tap “Sat out” for anyone who skipped this game. Anyone who sits out gets that game's highest score.</div>
        <div class="sheet-error" role="status" aria-live="polite" data-need-two></div>`
        }
      </div>
      <div class="actions">
        ${isEdit ? `<button class="btn danger" data-delete-game>Delete</button>` : ""}
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn primary" data-save-game>${isEdit ? "Save" : "Add game"}</button>
      </div>
    `,
      (sheet) => {
        const isOut = (pid) => {
          const b = sheet.querySelector(`[data-sit-out="${cssStr(pid)}"]`);
          return !!b && b.getAttribute("aria-pressed") === "true";
        };
        // Scores kept for players since removed from the group still count as players in an old game.
        const kept = existing
          ? Object.keys(existing.scores || {}).filter(
              (pid) => existing.scores[pid] !== null && !group.players.some((p) => p.id === pid)
            ).length
          : 0;
        const playing = () => kept + inGame.filter((p) => !isOut(p.id)).length;
        // A game needs two players who played it; say so rather than saving a game nobody can win.
        const needTwo = () => {
          const note = sheet.querySelector("[data-need-two]");
          const short = playing() < 2;
          const anyOut = inGame.some((p) => isOut(p.id));
          if (note) {
            note.textContent = short
              ? `At least 2 players need to play a game.${anyOut ? " Unmark “Sat out” for someone who played." : ""}`
              : "";
          }
          return short;
        };
        sheet.querySelectorAll("[data-sit-out]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const pid = btn.dataset.sitOut;
            const out = !isOut(pid);
            btn.setAttribute("aria-pressed", String(out));
            const row = sheet.querySelector(`[data-row="${cssStr(pid)}"]`);
            if (row) row.classList.toggle("is-out", out);
            const inp = sheet.querySelector(`[data-score="${cssStr(pid)}"]`);
            if (inp) {
              if (out) inp.value = "";
              inp.disabled = out;
              inp.placeholder = out ? "—" : "0";
            }
            needTwo();
          });
        });
        sheet.querySelector("[data-save-game]").addEventListener("click", () => {
          if (needTwo()) {
            const first = sheet.querySelector("[data-sit-out]");
            if (first) first.focus();
            return;
          }
          const newScores = {};
          let anyTyped = false;
          sheet.querySelectorAll("[data-score]").forEach((inp) => {
            const pid = inp.dataset.score;
            // A sat-out player's score is null: no points, and not part of this game.
            if (isOut(pid)) {
              newScores[pid] = null;
              return;
            }
            const v = inp.value.trim();
            if (v !== "") anyTyped = true;
            // The same cleaning the server does, so a "-5" doesn't show here and turn into 0 later.
            newScores[pid] = normalizeScore(v);
          });
          // An empty sheet would add a game everyone "won" with 0.
          if (!anyTyped && !noBoxes) {
            toast("Enter the points for this game first");
            const first = sheet.querySelector("[data-score]:not([disabled])");
            if (first) first.focus();
            return;
          }
          const newDate = sheet.querySelector("[data-date]").value || todayISO();
          if (isEdit) {
            // Scores kept for players since removed from the group stay with the game.
            existing.scores = { ...existing.scores, ...newScores };
            existing.date = newDate;
            existing.gameType = normalizeGameType(existing.gameType || group.gameType);
          } else {
            group.games.push({ id: uid(), date: newDate, gameType: normalizeGameType(group.gameType), scores: newScores, at: Date.now() });
          }
          group.games.sort(byPlayed);
          save(state);
          closeSheet();
          render();
          toast(isEdit ? "Game updated" : "Game added");
        });
        const del = sheet.querySelector("[data-delete-game]");
        if (del) {
          del.addEventListener("click", () => {
            confirmSheet("Delete this game?", "It will be removed from the totals.", () => {
              group.games = group.games.filter((x) => x.id !== existing.id);
              save(state);
              closeSheet();
              render();
              toast("Game deleted");
            });
          });
        }
        const firstInput = sheet.querySelector("[data-score]:not([disabled])");
        if (firstInput && !isEdit) firstInput.focus();
        needTwo();
      }
    );
  }

  /* ---------------- Sheets: Group menu / edit ---------------- */

  function groupMenuSheet(group) {
    const owner = isOwner(group);
    const shareCount = (group.members || []).length;
    const gt = gameType(group.gameType);
    openSheet(
      `
      <h2>${escapeHtml(group.name)}</h2>
      <div class="menu-item" role="button" tabindex="0" data-mi="edit"><span class="mi-icon" aria-hidden="true">✏️</span> Edit name &amp; players</div>
      <div class="menu-item" role="button" tabindex="0" data-mi="game-type"><span class="mi-icon" aria-hidden="true">🃏</span> Game type · ${escapeHtml(
        gt.label
      )}</div>
      <div class="menu-item" role="button" tabindex="0" data-mi="target"><span class="mi-icon" aria-hidden="true">🎯</span> Game-over score ${
        group.target ? "· " + fmtNum(group.target) : "· off"
      }</div>
      <div class="menu-item" role="button" tabindex="0" data-mi="share"><span class="mi-icon" aria-hidden="true">👥</span> ${
        owner
          ? `Share group ${shareCount ? "· " + shareCount + " invited" : ""}`
          : "Sharing"
      }</div>
      <div class="menu-item" role="button" tabindex="0" data-mi="export"><span class="mi-icon" aria-hidden="true">⬇️</span> Export backup (JSON)</div>
      ${
        owner
          ? `<div class="menu-item danger" role="button" tabindex="0" data-mi="delete"><span class="mi-icon" aria-hidden="true">🗑️</span> Delete group</div>`
          : `<div class="menu-item danger" role="button" tabindex="0" data-mi="leave"><span class="mi-icon" aria-hidden="true">🚪</span> Leave group</div>`
      }
    `,
      (sheet) => {
        sheet.querySelectorAll("[data-mi]").forEach((el) => {
          el.addEventListener("click", () => {
            const mi = el.dataset.mi;
            if (mi === "edit") editGroupSheet(group);
            else if (mi === "game-type") gameTypeSheet(group);
            else if (mi === "target") targetSheet(group);
            else if (mi === "share") shareSheet(group);
            else if (mi === "export") { exportData(); closeSheet(); }
            else if (mi === "delete") {
              confirmSheet(
                `Delete “${group.name}”?`,
                "All its games and scores will be permanently removed for everyone it's shared with.",
                () => {
                  deletedIds.push(group.id);
                  state.groups = state.groups.filter((x) => x.id !== group.id);
                  save(state);
                  closeSheet();
                  go("#/");
                  toast("Group deleted");
                }
              );
            } else if (mi === "leave") {
              // Taken off the member list on the server too, so the group doesn't come back on the
              // next sync. The owner and other members keep it. Only the owner can add them back,
              // so it gets the same confirm as a delete.
              confirmSheet(
                `Leave “${group.name}”?`,
                `It comes off your devices. The owner${
                  group.ownerEmail ? ` (${group.ownerEmail})` : ""
                } and other players keep it, and only the owner can share it with you again.`,
                () => {
                  state.groups = state.groups.filter((x) => x.id !== group.id);
                  if (!deletedIds.includes(group.id)) deletedIds.push(group.id);
                  save();
                  closeSheet();
                  go("#/");
                  toast("Left group");
                },
                "Leave"
              );
            }
          });
        });
      }
    );
  }

  function gameTypeSheet(group) {
    let selectedType = normalizeGameType(group.gameType);
    const render = (sheet) => {
      sheet.querySelectorAll("[data-game-type]").forEach((btn) => {
        const on = btn.dataset.gameType === selectedType;
        btn.classList.toggle("on", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
      });
      sheet.querySelector("[data-game-hint]").textContent = gameType(selectedType).hint;
    };

    openSheet(
      `
      <h2>Game type</h2>
      <div class="field">
        <label>Default for new games</label>
        <div class="mode-picker" role="group" aria-label="Game type">
          ${GAME_TYPE_IDS.map(
            (id) => `<button type="button" class="mode-btn" data-game-type="${id}">${escapeHtml(
              GAME_TYPES[id].label
            )}</button>`
          ).join("")}
        </div>
        <div class="hint" data-game-hint></div>
        <div class="hint">Existing scores stay unchanged. Older games without a type are treated as Uno.</div>
      </div>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn primary" data-save>Save</button>
      </div>
    `,
      (sheet) => {
        sheet.querySelectorAll("[data-game-type]").forEach((btn) => {
          btn.addEventListener("click", () => {
            selectedType = normalizeGameType(btn.dataset.gameType);
            render(sheet);
          });
        });
        sheet.querySelector("[data-save]").addEventListener("click", () => {
          group.gameType = selectedType;
          save(state);
          closeSheet();
          render();
          toast("Game type updated");
        });
        render(sheet);
      }
    );
  }

  function shareSheet(group) {
    const owner = isOwner(group);
    const render = (sheet) => {
      const members = group.members || [];
      const list = members.length
        ? members
            .map(
              (m, i) =>
                `<span class="player-chip">${escapeHtml(m)}${
                  owner ? `<span class="x" role="button" tabindex="0" aria-label="Stop sharing with ${escapeHtml(m)}" data-rm="${i}">✕</span>` : ""
                }</span>`
            )
            .join("")
        : `<span class="hint">No one yet${owner ? " — add an email below." : "."}</span>`;
      sheet.querySelector("[data-members]").innerHTML = list;
    };

    openSheet(
      `
      <h2>Share “${escapeHtml(group.name)}”</h2>
      ${
        group.ownerEmail
          ? `<p class="hint" style="margin:0 0 12px">Owner: <strong>${escapeHtml(group.ownerEmail)}</strong></p>`
          : ""
      }
      <div class="field">
        <label>Shared with</label>
        <div data-members style="margin-bottom:8px"></div>
        ${
          owner
            ? `<div class="add-player-inline">
                 <input type="email" data-invite inputmode="email" autocomplete="off" aria-label="Email to share with" placeholder="friend@example.com" />
                 <button class="btn" data-add-invite>Add</button>
               </div>
               <div class="hint">They'll see this group when they log in with that email. Make sure they've created an account with it.</div>`
            : `<div class="hint">Only the owner can change who this is shared with.</div>`
        }
      </div>
      <div class="actions">
        <button class="btn primary" data-close-sheet>Done</button>
      </div>
    `,
      (sheet) => {
        render(sheet);
        if (!owner) return;
        const input = sheet.querySelector("[data-invite]");
        const add = () => {
          const v = (input.value || "").trim().toLowerCase();
          if (!v) return;
          if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) { toast("Enter a valid email"); return; }
          if (v === (group.ownerEmail || session)) { toast("That's the owner"); return; }
          group.members = group.members || [];
          if (!group.members.includes(v)) group.members.push(v);
          input.value = "";
          input.focus();
          save(state);
          render(sheet);
          toast("Shared");
        };
        sheet.querySelector("[data-add-invite]").addEventListener("click", add);
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); add(); }
        });
        sheet.querySelector("[data-members]").addEventListener("click", (e) => {
          const rm = e.target.closest("[data-rm]");
          if (rm) {
            group.members.splice(Number(rm.dataset.rm), 1);
            save(state);
            render(sheet);
          }
        });
      }
    );
  }

  function targetSheet(group) {
    openSheet(
      `
      <h2>Game-over score</h2>
      <div class="field">
        <label>Game ends at</label>
        <input type="number" data-target inputmode="numeric" value="${
          group.target || ""
        }" placeholder="e.g. 500" />
        <div class="hint">When anyone reaches this, the lowest total wins the match and the next game starts a new one from 0. Changing it redraws past matches. Leave blank for an endless tally.</div>
      </div>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn primary" data-save>Save</button>
      </div>
    `,
      (sheet) => {
        sheet.querySelector("[data-save]").addEventListener("click", () => {
          const raw = sheet.querySelector("[data-target]").value.trim();
          group.target = raw ? Math.max(0, parseInt(raw, 10)) || null : null;
          save(state);
          closeSheet();
          render();
          toast(group.target ? "Game-over score updated" : "Game-over score off");
        });
      }
    );
  }

  // Players being taken off a group who have scores in it, for the warning before saving.
  function removedWithGames(group, players) {
    const keep = new Set(players.map((p) => p.id));
    return group.players.filter(
      (p) => !keep.has(p.id) && group.games.some((game) => scoreOf(p, game) !== null && p.id in game.scores)
    );
  }

  // What the "Remove X?" confirm says. A removed player's scores stay with each game, so in a game
  // someone else sat out they still set that game's highest score, and with it the charge.
  function removalNote(group, gone, roster) {
    const them = gone.length > 1 ? "them" : "the same name";
    const setsCharge = group.games.some(
      (game) =>
        gone.some((p) => game.scores && game.scores[p.id] != null && playedIn(p, game)) &&
        roster.some((p) => satOut(p, game))
    );
    return `Their scores come off the leaderboard and the history, and past games and matches are worked out again without them.${
      setsCharge
        ? ` Their scores stay with each game, though, so anyone who sat out a game they played is still charged that game's highest score, theirs included.`
        : ""
    } Adding ${them} back later starts from 0.`;
  }

  // draft: the edit so far, when coming back from the "Remove X?" confirm.
  function editGroupSheet(group, draft) {
    // Work on a draft copy of players so cancel is clean.
    let players = draft ? draft.players : group.players.map((p) => ({ ...p }));

    // Each player is a name box, so a typo can be fixed without removing the player (which takes
    // their scores off the board).
    const renderPlayers = (sheet) => {
      sheet.querySelector("[data-players]").innerHTML = players
        .map(
          (p, i) => `
          <div class="add-player-inline player-edit">
            <input type="text" maxlength="${MAX_NAME}" aria-label="Player ${i + 1} name" data-pname="${i}" value="${escapeHtml(p.name)}" />
            <button type="button" class="btn ghost rm-btn" aria-label="Remove ${escapeHtml(p.name)}" data-rm="${i}">✕</button>
          </div>`
        )
        .join("");
      updateSave(sheet);
    };
    const updateSave = (sheet) => {
      const all = withTyped(players.map((p) => p.name), sheet.querySelector("[data-player]").value);
      sheet.querySelector("[data-save]").disabled = !all || all.length < 2;
      // Full, with a name still in the Add box: say why Save is off.
      const full = sheet.querySelector("[data-full-hint]");
      if (full) full.hidden = !!all;
    };

    openSheet(
      `
      <h2>Edit group</h2>
      <div class="field">
        <label>Group name</label>
        <input type="text" data-name maxlength="${MAX_GROUP_NAME}" value="${escapeHtml(draft ? draft.name : group.name)}" />
      </div>
      <div class="field">
        <label>Players</label>
        <div data-players style="margin-bottom:8px"></div>
        <div class="add-player-inline">
          <input type="text" data-player maxlength="${MAX_NAME}" placeholder="Add player" />
          <button class="btn" data-add-player>Add</button>
        </div>
        <div class="hint" data-full-hint role="status" hidden>A group can have up to ${MAX_PLAYERS} players. Clear the Add box (or remove someone) to save.</div>
        <div class="hint">Tap a name to fix it. A player added now joins from the next game. Removing a player takes their scores off the leaderboard and history.</div>
      </div>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn primary" data-save>Save</button>
      </div>
    `,
      (sheet) => {
        const playerInput = sheet.querySelector("[data-player]");
        const newPlayer = (name) =>
          // Joining an existing group: earlier games don't count for or against the new player.
          group && group.games.length
            ? { id: uid(), name, since: todayISO(), sinceAt: Date.now() }
            : { id: uid(), name };
        const addPlayer = () => {
          if (!playerInput.value.trim()) return;
          const next = withTyped(players.map((p) => p.name), playerInput.value);
          if (!next) { toast(`A group can have up to ${MAX_PLAYERS} players`); return; }
          players.push(newPlayer(next[next.length - 1]));
          playerInput.value = "";
          playerInput.focus();
          renderPlayers(sheet);
        };
        sheet.querySelector("[data-add-player]").addEventListener("click", addPlayer);
        playerInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); addPlayer(); }
        });
        playerInput.addEventListener("input", () => updateSave(sheet));
        const list = sheet.querySelector("[data-players]");
        list.addEventListener("input", (e) => {
          const box = e.target.closest("[data-pname]");
          if (box) players[Number(box.dataset.pname)].name = box.value;
        });
        list.addEventListener("click", (e) => {
          const rm = e.target.closest("[data-rm]");
          if (rm) {
            players.splice(Number(rm.dataset.rm), 1);
            renderPlayers(sheet);
            playerInput.focus();
          }
        });
        sheet.querySelector("[data-save]").addEventListener("click", () => {
          const typed = withTyped([], playerInput.value);
          if (typed.length && players.length < MAX_PLAYERS) {
            players.push(newPlayer(typed[0]));
            playerInput.value = "";
          }
          // A name box left empty keeps the name it had.
          const before = new Map(group.players.map((p) => [p.id, p.name]));
          const roster = players.map((p) => ({ ...p, name: cleanText(p.name, before.get(p.id) || "Player", MAX_NAME) }));
          if (roster.length < 2) return;
          // Read the name now: a confirm below replaces this sheet.
          const newName = sheet.querySelector("[data-name]").value;
          const apply = () => {
            group.name = cleanText(newName, group.name, MAX_GROUP_NAME);
            group.players = roster;
            save(state);
            closeSheet();
            render();
            toast("Group updated");
          };
          const gone = removedWithGames(group, roster);
          if (!gone.length) return apply();
          confirmSheet(
            `Remove ${gone.map((p) => p.name).join(" & ")}?`,
            removalNote(group, gone, roster),
            apply,
            "Remove",
            // Cancel goes back to this edit as it was, renames, name and added players included.
            () => editGroupSheet(group, { name: newName, players })
          );
        });
        renderPlayers(sheet);
      }
    );
  }

  /* ---------------- Confirm sheet ---------------- */

  // onCancel, when given, runs instead of closing on Cancel, Escape or a tap on the backdrop.
  function confirmSheet(title, body, onConfirm, confirmLabel, onCancel) {
    openSheet(
      `
      <h2>${escapeHtml(title)}</h2>
      <p style="color:var(--muted);margin:0 0 4px">${escapeHtml(body)}</p>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn" style="background:var(--danger);color:#fff" data-confirm>${escapeHtml(
          confirmLabel || "Delete"
        )}</button>
      </div>
    `,
      (sheet) => {
        sheetCancel = onCancel || null;
        // One press: logging out can wait on the network, and a second tap shouldn't run it twice.
        const btn = sheet.querySelector("[data-confirm]");
        btn.addEventListener("click", () => {
          if (btn.disabled) return;
          btn.disabled = true;
          onConfirm();
        });
      }
    );
  }

  /* ---------------- Home menu (export / import) ---------------- */

  function homeMenuSheet() {
    openSheet(
      `
      <h2>Account &amp; data</h2>
      ${
        session
          ? `<p class="hint" style="margin:0 0 12px">Signed in as <strong>${escapeHtml(session)}</strong>${
              online ? "" : " · offline"
            }</p>`
          : ""
      }
      <div class="menu-item" role="button" tabindex="0" data-mi="export"><span class="mi-icon" aria-hidden="true">⬇️</span> Export backup (JSON)</div>
      <div class="menu-item" role="button" tabindex="0" data-mi="import"><span class="mi-icon" aria-hidden="true">⬆️</span> Import backup</div>
      <div class="menu-item danger" role="button" tabindex="0" data-mi="logout"><span class="mi-icon" aria-hidden="true">🚪</span> Log out</div>
      <p class="hint" style="margin-top:16px">Scores sync to your account, so you and anyone you share a group with see the same tally across devices. Export anytime for a personal backup.</p>
    `,
      (sheet) => {
        sheet.querySelector('[data-mi="export"]').addEventListener("click", () => {
          exportData();
          closeSheet();
        });
        sheet.querySelector('[data-mi="import"]').addEventListener("click", () => {
          closeSheet();
          importData();
        });
        sheet.querySelector('[data-mi="logout"]').addEventListener("click", () => {
          confirmSheet(
            "Log out?",
            "This device will stop syncing and your local copy will be cleared. Your data stays safe in your account.",
            async () => {
              if (!checkAccount()) return;
              const account = session;
              // Another tab may have queued a newer edit. Leave that copy for
              // its rightful next sign-in, rather than pushing this tab's stale copy.
              if (pending && JSON.stringify(state) === localStorage.getItem(STORE_KEY)) await pushNow();
              if (!checkAccount() || session !== account) return;
              backupCachedEdits(account);
              try { await Auth.logout(account); } catch (e) {
                if (accountError(e)) return;
              }
              if (session !== account || !checkAccount()) return;
              signOutLocal();
              closeSheet();
              go("#/");
              renderAuth();
            },
            "Log out"
          );
        });
      }
    );
  }

  // Clears this device's copy after logging out, so the next account starts from nothing and its
  // first push goes through the server's sat-out guard.
  function signOutLocal() {
    setSession(null);
    setPending(false);
    setSitoutCache(false);
    rememberBases([]);
    try { localStorage.removeItem(OWNER_KEY); } catch {}
    state = { version: STATE_VERSION, groups: [] };
    deletedIds = [];
    cacheLocal();
    persistDeleted();
  }

  function exportData() {
    const blob = new Blob([JSON.stringify(state, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `unodostres-backup-${todayISO()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Some browsers (Safari) start the download after click() returns; revoking at once cancels it.
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast("Backup exported");
  }

  function importData() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.addEventListener("change", () => {
      const file = input.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(reader.result);
          if (!data || !Array.isArray(data.groups)) throw new Error("bad file");
          confirmReplace(normalizeState(data));
        } catch (e) {
          toast("Could not read that file");
        }
      };
      reader.readAsText(file);
    });
    input.click();
  }

  // A backup restores the groups in it, by id, and leaves every other group alone, as the import
  // sheet says. Replacing the whole list dropped any group the backup didn't have, including one
  // made on this device that hadn't synced yet.
  function mergeImport(current, data) {
    const incoming = normalizeState(data).groups;
    const ids = new Set(incoming.map((g) => g.id));
    return normalizeState({ ...current, groups: [...current.groups.filter((g) => !ids.has(g.id)), ...incoming] });
  }

  // A backup exported by the app from before sitting out has 0 where each sitter's null was. Its
  // push goes without `sitOut: true`, so the server keeps the nulls it has; the reply rebuilds the
  // cache and the marker comes back.
  function importBackup(data) {
    if (!checkAccount()) return;
    state = mergeImport(state, data);
    deletedIds = deletedIds.filter((id) => !data.groups.some((g) => g.id === id));
    setSitoutCache(false);
    save(state);
  }

  function confirmReplace(data) {
    openSheet(
      `
      <h2>Import backup?</h2>
      <p style="color:var(--muted);margin:0 0 4px">This restores the ${
        data.groups.length
      } group${data.groups.length === 1 ? "" : "s"} in the backup. Your other groups stay as they are.</p>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn primary" data-confirm>Import</button>
      </div>
    `,
      (sheet) => {
        sheet.querySelector("[data-confirm]").addEventListener("click", () => {
          importBackup(data);
          closeSheet();
          go("#/");
          toast("Backup imported");
        });
      }
    );
  }

  /* ---------------- Global event delegation ---------------- */

  document.addEventListener("click", (e) => {
    // Sheet close (backdrop or cancel buttons)
    if (e.target.matches("[data-close-sheet]") || e.target.closest(".sheet-backdrop") === e.target) {
      cancelSheet();
      return;
    }

    // Auth screen
    const tab = e.target.closest("[data-auth-tab]");
    if (tab) {
      const em = app.querySelector("[data-email]");
      if (em) authDraftEmail = em.value;
      authMode = tab.dataset.authTab;
      renderAuth();
      return;
    }
    if (e.target.closest("[data-auth-submit]")) { submitAuth(); return; }

    const goEl = e.target.closest("[data-go]");
    if (goEl) { go(goEl.dataset.go); return; }

    const editGame = e.target.closest("[data-edit-game]");
    if (editGame) {
      const r = route();
      const g = getGroup(r.id);
      if (g) {
        const game = g.games.find((x) => x.id === editGame.dataset.editGame);
        if (game) gameSheet(g, game);
      }
      return;
    }

    const actionEl = e.target.closest("[data-action]");
    if (actionEl) {
      const a = actionEl.dataset.action;
      if (a === "new-group") newGroupSheet();
      else if (a === "menu-home") homeMenuSheet();
      else if (a === "add-game") {
        const g = getGroup(actionEl.dataset.id);
        if (g) gameSheet(g, null);
      } else if (a === "menu-group") {
        const g = getGroup(actionEl.dataset.id);
        if (g) groupMenuSheet(g);
      }
      return;
    }
  });

  /* ---------------- Service worker ---------------- */

  if ("serviceWorker" in navigator) {
    // Whether a worker was already controlling this page when it loaded.
    // Used to avoid a needless reload on the very first install.
    const hadController = !!navigator.serviceWorker.controller;
    let refreshing = false;
    // A new version takes over in the background; the page reloads into it only while it's out of
    // sight, so nobody loses scores they're halfway through typing.
    let updateWaiting = false;
    const reloadIfHidden = () => {
      if (!updateWaiting || refreshing || !document.hidden) return;
      refreshing = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController) return;
      updateWaiting = true;
      reloadIfHidden();
    });
    document.addEventListener("visibilitychange", reloadIfHidden);
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    });
  }

  /* ---------------- Auth screen ---------------- */

  let authMode = "login";
  let authDraftEmail = "";

  function renderAuth(err) {
    app.innerHTML = `
      <div class="auth">
        <img class="auth-logo" src="icon.svg" width="84" height="84" alt="" />
        <h1 class="brand auth-brand"><span class="uno">Uno</span> <span class="dos">Dos</span> <span class="tres">Tres</span></h1>
        <div class="tagline auth-tag">Perpetual game-night glory</div>
        <div class="card auth-card">
          <div class="seg">
            <button type="button" class="seg-btn ${authMode === "login" ? "on" : ""}" aria-pressed="${authMode === "login"}" data-auth-tab="login">Log in</button>
            <button type="button" class="seg-btn ${authMode === "signup" ? "on" : ""}" aria-pressed="${authMode === "signup"}" data-auth-tab="signup">Sign up</button>
          </div>
          <div class="field">
            <label>Email</label>
            <input type="email" data-email autocomplete="email" inputmode="email" placeholder="you@example.com" value="${escapeHtml(authDraftEmail)}" />
          </div>
          <div class="field">
            <label>Password</label>
            <input type="password" data-password autocomplete="${authMode === "signup" ? "new-password" : "current-password"}" placeholder="${authMode === "signup" ? "At least 8 characters" : "Your password"}" />
          </div>
          ${err ? `<div class="auth-error" role="alert">${escapeHtml(err)}</div>` : ""}
          <button class="btn primary block" data-auth-submit>${authMode === "signup" ? "Create account" : "Log in"}</button>
        </div>
        <p class="hint auth-note">Your Uno, Dos, and Tres scores sync to your account, so other players can share the same tally.</p>
        <footer class="auth-support">
          <a href="https://ko-fi.com/2tallgreg" rel="noreferrer">Support game night on Ko-fi</a>
        </footer>
      </div>`;
    linkLabels(app);
    const em = app.querySelector("[data-email]");
    if (em && !authDraftEmail) em.focus();
    else if (authDraftEmail) {
      const pw = app.querySelector("[data-password]");
      if (pw) pw.focus();
    }
  }

  let authBusy = false;

  async function submitAuth() {
    if (authBusy || accountLocked) return; // Enter pressed again while the first try (or its first load) is still out
    const email = (app.querySelector("[data-email]").value || "").trim();
    const password = app.querySelector("[data-password]").value || "";
    authDraftEmail = email;
    if (!email || !password) {
      renderAuth(authMode === "signup" ? "Enter an email and a password to create your account." : "Enter your email and password.");
      return;
    }
    const btn = app.querySelector("[data-auth-submit]");
    if (btn) {
      btn.disabled = true;
      btn.textContent = authMode === "signup" ? "Creating account…" : "Logging in…";
    }
    // Busy until the account's groups have loaded too, so Enter can't send a second sign-in
    // while the first one is still settling.
    authBusy = true;
    const beforeAuth = accountSnapshot();
    try {
      let r;
      try {
        r = authMode === "signup" ? await Auth.signup(email, password) : await Auth.login(email, password);
      } catch (err) {
        if (beforeAuth !== accountSnapshot() || accountLocked) {
          lockAccount();
          return;
        }
        renderAuth(authErrorMessage(err, authMode));
        return;
      }
      if (beforeAuth !== accountSnapshot() || accountLocked) {
        lockAccount();
        return;
      }
      setSession(r.email);
      setOnline(true);
      authDraftEmail = "";
      // Signed in, yet the next request came back "Not signed in": the browser didn't keep the
      // sign-in cookie. Saying "Not signed in" on the login screen just loops.
      const cookieLost = () => {
        authDraftEmail = r.email;
        setSession(null);
        renderAuth("You signed in, but this browser didn't keep the sign-in. Allow cookies for this site (and turn off private browsing), then try again.");
      };
      try {
        await loadAccountData();
      } catch (err) {
        if (err && err.status === 401) {
          cookieLost();
          return;
        }
        // Signed in but the groups didn't load: carry on from this device's copy; sync retries.
        setOnline(false);
      }
      // With unsynced edits the load goes through pushNow, which handles a 401 itself by
      // signing out rather than throwing. Same cause, same explanation.
      if (accountLocked) return;
      if (!session) {
        cookieLost();
        return;
      }
      go("#/");
      render();
    } finally {
      authBusy = false;
    }
  }

  // Pull the account's groups; if the account is empty but this device has
  // local groups, migrate them up so existing data isn't lost.
  async function loadAccountData(previousEmail = null) {
    const account = session;
    claimLocalFor(account, previousEmail);
    if (!checkAccount()) return;
    if (pending) {
      // Edits made offline or before a reload go up before the server's copy comes down.
      // If the push fails, the local copy stays as it is and the push retries on its own.
      await pushNow();
      return;
    }
    let resp;
    try {
      resp = await api("/api/groups", { account });
    } catch (err) {
      if (session !== account || accountError(err)) return;
      throw err;
    }
    if (session !== account || !checkAccount()) return;
    const serverGroups = (resp && resp.groups) || [];
    if (serverGroups.length === 0 && state.groups.length > 0) {
      await pushNow(); // uploads the local groups under this account
      toast("Synced your existing groups to your account");
    } else {
      applyServerGroups(serverGroups);
    }
  }

  /* ---------------- Boot ---------------- */

  function finishSplash() {
    const splash = document.getElementById("splash");
    if (!splash) return;
    splash.classList.add("hide");
    setTimeout(() => splash.remove(), 500);
  }

  async function boot() {
    const beforeAuth = accountSnapshot();
    const previousEmail = session;
    try {
      const me = await Auth.me();
      if (beforeAuth !== accountSnapshot() || accountLocked) {
        lockAccount();
        setTimeout(finishSplash, 400);
        return;
      }
      setSession(me.email);
      setOnline(true);
      try {
        await loadAccountData(previousEmail);
      } catch (e) {
        if (e && e.status === 401) {
          handleSignedOut();
          setTimeout(finishSplash, 400);
          return;
        }
        setOnline(false);
      }
      render();
    } catch (err) {
      if (beforeAuth !== accountSnapshot() || accountLocked) {
        lockAccount();
        setTimeout(finishSplash, 400);
        return;
      }
      if (err.status === 401) {
        // A device that was signed in before hears why it's on the login screen again.
        if (session) handleSignedOut();
        else renderAuth();
      } else {
        // Network/server error. Work offline if we have a cached session.
        setOnline(false);
        if (session) render();
        else renderAuth("Can't reach the server right now. Check your connection and try again.");
      }
    }
    setTimeout(finishSplash, 400);
  }

  window.addEventListener("online", () => {
    setOnline(true);
    // Only send what this device changed; a device that was just offline with nothing new
    // shouldn't push its older copy over everyone else's games.
    if (session) (pending ? pushNow() : Promise.resolve()).then(pull);
  });
  window.addEventListener("offline", () => setOnline(false));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && checkAccount()) pull();
  });
  setInterval(() => {
    if (!document.hidden) pull();
  }, 20000);

  boot();
})();
