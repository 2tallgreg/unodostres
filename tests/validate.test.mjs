import assert from "node:assert/strict";
import test from "node:test";

import { normGroup, normGroups, normVersions } from "../api/_lib/validate.js";

test("normalizes legacy Uno groups without changing existing scores", () => {
  const group = normGroup({
    id: "greg-jill",
    name: "Greg & Jill",
    target: 500,
    players: [
      { id: "greg", name: "Greg" },
      { id: "jill", name: "Jill" },
    ],
    games: [
      {
        id: "game-1",
        date: "2026-07-04",
        scores: { greg: 0, jill: 42 },
      },
    ],
  });

  assert.equal(group.gameType, "uno");
  assert.equal(group.games[0].gameType, "uno");
  assert.deepEqual(group.games[0].scores, { greg: 0, jill: 42 });
});

test("keeps only valid public sync data", () => {
  const groups = normGroups([
    {
      id: "dos-night",
      name: " Dos Night ",
      gameType: "dos",
      target: "not a score",
      members: ["FRIEND@example.com", "bad-email", "friend@example.com"],
      players: [
        { id: "a", name: "A" },
        { id: "b", name: "B" },
      ],
      games: [
        {
          id: "round",
          date: "bad date",
          gameType: "tres",
          scores: { a: "12", b: "-9", extra: 999 },
        },
      ],
    },
    { id: "bad", players: [{ id: "solo", name: "Solo" }], games: [] },
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].name, "Dos Night");
  assert.equal(groups[0].gameType, "dos");
  assert.equal(groups[0].target, null);
  assert.deepEqual(groups[0].members, ["friend@example.com"]);
  assert.equal(groups[0].games[0].gameType, "tres");
  assert.deepEqual(groups[0].games[0].scores, { a: 12, b: 0, extra: 999 });
});

test("drops ids that could break out of page markup", () => {
  const group = normGroup({
    id: "g1",
    players: [
      { id: "p1", name: "Ana" },
      { id: "p2", name: "Bo" },
      { id: 'x"><b>', name: "Sneaky" },
    ],
    games: [
      { id: "ok-1", date: "2026-07-04", scores: { p1: 5, p2: 0 } },
      { id: 'x"><img src=x>', date: "2026-07-05", scores: { p1: 1, p2: 2 } },
    ],
  });
  assert.deepEqual(group.players.map((p) => p.id), ["p1", "p2"]);
  assert.deepEqual(group.games.map((g) => g.id), ["ok-1"]);
  assert.equal(normGroup({ id: "<g>", players: [{ id: "a" }, { id: "b" }] }), null);
});

test("reads back only well-formed server versions", () => {
  const versions = normVersions([
    { id: "g1", version: "2026-12-22 17:54:12.123456+00" },
    { id: "g2", version: "yesterday" },
    { id: "<g3>", version: "2026-12-22 17:54:12+00" },
  ]);
  assert.deepEqual([...versions], [["g1", "2026-12-22 17:54:12.123456+00"]]);
});

test("keeps the day a late player joined, and nothing malformed", () => {
  const group = normGroup({
    id: "g1",
    players: [{ id: "p1", name: "Ana" }, { id: "p2", name: "Bo", since: "2026-12-22" }, { id: "p3", name: "Cy", since: "soon" }],
  });
  assert.deepEqual(group.players, [{ id: "p1", name: "Ana" }, { id: "p2", name: "Bo", since: "2026-12-22" }, { id: "p3", name: "Cy" }]);
});

test("keeps when a game was added and when a late player joined, and orders same-day games by it", () => {
  const group = normGroup({
    id: "g", name: "G",
    players: [{ id: "p1", name: "Ana" }, { id: "p2", name: "Bo", since: "2026-12-22", sinceAt: 1797900000000 }, { id: "p3", name: "Cy", sinceAt: 5 }],
    games: [
      { id: "b", date: "2026-12-22", at: 1797900002000, scores: {} },
      { id: "a", date: "2026-12-22", at: 1797900001000, scores: {} },
      { id: "c", date: "2026-12-22", at: "soon", scores: {} },
    ],
  });
  assert.equal(group.players[1].sinceAt, 1797900000000);
  assert.equal("sinceAt" in group.players[2], false, "no join time without a join day");
  assert.deepEqual(group.games.map((g) => g.id), ["c", "a", "b"]);
  assert.equal("at" in group.games[0], false);
});
