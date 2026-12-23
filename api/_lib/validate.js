const GAME_TYPES = new Set(["uno", "dos", "tres"]);
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// Group, player and game ids end up in page markup and score keys, so they are limited to the
// characters the app's own ids use. Anything else is dropped rather than stored.
const ID_RE = /^[a-z0-9_.:-]{1,120}$/i;

function id(value) {
  const s = String(value || "").trim();
  return ID_RE.test(s) ? s : "";
}

function text(value, fallback, max) {
  const cleaned = String(value || "").trim().replace(/\s+/g, " ");
  return (cleaned || fallback).slice(0, max);
}

function score(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 999999) : 0;
}

// A null score marks a player who sat that game out, and is kept as null. A missing score is
// still filled in as 0, as it always has been.
function normScores(rawScores, players) {
  const out = {};
  if (rawScores && typeof rawScores === "object") {
    for (const [rawId, rawValue] of Object.entries(rawScores)) {
      const key = id(rawId);
      if (key) out[key] = rawValue === null ? null : score(rawValue);
    }
  }
  for (const p of players) {
    if (!Object.prototype.hasOwnProperty.call(out, p.id)) out[p.id] = 0;
  }
  return out;
}

function gameType(value) {
  return GAME_TYPES.has(value) ? value : "uno";
}

function date(value) {
  const s = String(value || "");
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : new Date().toISOString().slice(0, 10);
}

export function normMembers(arr) {
  if (!Array.isArray(arr)) return [];
  return [
    ...new Set(
      arr
        .map((s) => String(s || "").trim().toLowerCase())
        .filter((s) => EMAIL_RE.test(s))
    ),
  ].slice(0, 50);
}

export function normDeletedIds(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map(id).filter(Boolean))].slice(0, 100);
}

// When a game was added or a player joined, in milliseconds; kept so every device orders
// same-day games alike and knows who joined mid-evening.
function stamp(v) {
  return Number.isInteger(v) && v > 0 && v < 1e14;
}

function byPlayed(a, b) {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  return (a.at || 0) - (b.at || 0);
}

export function normGroup(input) {
  if (!input || typeof input !== "object") return null;
  const groupId = id(input.id);
  if (!groupId) return null;
  const players = Array.isArray(input.players)
    ? input.players
        .map((p) => {
          const player = { id: id(p && p.id), name: text(p && p.name, "Player", 80) };
          if (p && /^\d{4}-\d{2}-\d{2}$/.test(String(p.since || ""))) player.since = String(p.since);
          if (player.since && stamp(p.sinceAt)) player.sinceAt = p.sinceAt;
          return player;
        })
        .filter((p, index, arr) => p.id && arr.findIndex((x) => x.id === p.id) === index)
        .slice(0, 20)
    : [];
  if (players.length < 2) return null;

  const type = gameType(input.gameType);
  const games = Array.isArray(input.games)
    ? input.games
        .map((game) => {
          if (!game || typeof game !== "object") return null;
          const rawScores = game.scores && typeof game.scores === "object" ? game.scores : {};
          return {
            id: id(game.id),
            date: date(game.date),
            gameType: gameType(game.gameType || type),
            scores: normScores(rawScores, players),
            ...(stamp(game.at) ? { at: game.at } : {}),
          };
        })
        .filter(Boolean)
        .filter((game, index, arr) => game.id && arr.findIndex((x) => x.id === game.id) === index)
        .sort(byPlayed)
        .slice(-2000)
    : [];

  return {
    id: groupId,
    name: text(input.name, players.map((p) => p.name).join(" & ") || "Game group", 100),
    gameType: type,
    target: score(input.target) || null,
    players,
    games: games.sort(byPlayed),
    members: normMembers(input.members),
  };
}

// The version each pushed group was edited from: the server's own `updated_at::text`, echoed back.
const VERSION_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

export function normVersions(arr) {
  const out = new Map();
  if (!Array.isArray(arr)) return out;
  for (const g of arr) {
    const gid = id(g && g.id);
    const version = String((g && g.version) || "");
    if (gid && VERSION_RE.test(version)) out.set(gid, version);
  }
  return out;
}

// An app from before sitting out reads a null score as 0, and saves the whole group on any change,
// even a rename, so it would turn every sat-out mark into a 0 and make each sitter that game's
// winner. Apps that know about sitting out say so with `sitOut: true` on the push. For a push
// without it, a 0 for a player in a game where the stored copy has null is taken as that old app's
// misreading, and the null is kept. Any other score it sends is taken as typed.
export function keepSitOuts(incoming, stored) {
  if (!incoming || !stored || !Array.isArray(stored.games) || !Array.isArray(incoming.games)) return incoming;
  const sat = new Map();
  for (const game of stored.games) {
    if (!game || !game.scores || typeof game.scores !== "object") continue;
    const ids = Object.keys(game.scores).filter((pid) => game.scores[pid] === null);
    if (ids.length) sat.set(game.id, ids);
  }
  if (!sat.size) return incoming;
  return {
    ...incoming,
    games: incoming.games.map((game) => {
      const ids = sat.get(game.id);
      if (!ids) return game;
      let scores = game.scores;
      for (const pid of ids) {
        if (scores[pid] === 0) {
          if (scores === game.scores) scores = { ...scores };
          scores[pid] = null;
        }
      }
      return scores === game.scores ? game : { ...game, scores };
    }),
  };
}

export function normGroups(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map(normGroup).filter((g) => g && g.id).slice(0, 100);
}
