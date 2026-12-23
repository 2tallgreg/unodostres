import assert from "node:assert/strict";
import test from "node:test";

import { keepSitOuts, normGroup, normGroups, normVersions } from "../api/_lib/validate.js";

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

test("keeps a sat-out player's null score, and still fills a missing score with 0", () => {
  const group = normGroup({
    id: "g",
    players: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
      { id: "c", name: "C" },
    ],
    games: [
      { id: "1", date: "2026-12-01", scores: { a: 0, b: 30, c: null } },
      { id: "2", date: "2026-12-02", scores: { a: 5, b: 0 } },
      { id: "3", date: "2026-12-03", scores: { a: "7", b: undefined, c: "" } },
    ],
  });
  assert.deepEqual(group.games[0].scores, { a: 0, b: 30, c: null });
  assert.deepEqual(group.games[1].scores, { a: 5, b: 0, c: 0 }, "a missing score is 0, as before");
  assert.deepEqual(group.games[2].scores, { a: 7, b: 0, c: 0 }, "only an explicit null means sat out");
  // Stored as JSON, read back, and normalized again: unchanged.
  assert.deepEqual(normGroup(JSON.parse(JSON.stringify(group))), group);
});

test("a save from an app that predates sitting out can't turn a sat-out mark into a 0", () => {
  const players = [
    { id: "a", name: "A" },
    { id: "b", name: "B" },
    { id: "c", name: "C" },
  ];
  const stored = normGroup({
    id: "g",
    players,
    games: [
      { id: "1", date: "2026-12-01", scores: { a: 0, b: 30, c: null } },
      { id: "2", date: "2026-12-02", scores: { a: 5, b: null, c: null } },
      { id: "3", date: "2026-12-03", scores: { a: 4, b: 9, c: 2 } },
    ],
  });
  // The old app read every null as 0 and saved the whole group back after a rename. It also
  // typed a real score for C in game 2, added game 4, and dropped game 3.
  const incoming = normGroup({
    id: "g",
    name: "Renamed",
    players,
    games: [
      { id: "1", date: "2026-12-01", scores: { a: 0, b: 30, c: 0 } },
      { id: "2", date: "2026-12-02", scores: { a: 5, b: 0, c: 12 } },
      { id: "4", date: "2026-12-04", scores: { a: 0, b: 0, c: 3 } },
    ],
  });
  const kept = keepSitOuts(incoming, stored);
  assert.equal(kept.name, "Renamed");
  assert.deepEqual(kept.games.map((g) => g.scores), [
    { a: 0, b: 30, c: null },
    { a: 5, b: null, c: 12 },
    { a: 0, b: 0, c: 3 },
  ]);
  assert.deepEqual(incoming.games[0].scores, { a: 0, b: 30, c: 0 }, "the pushed group isn't changed in place");
  // Nothing sat out on the server: the push goes through untouched.
  const plain = normGroup({ id: "g", players, games: [{ id: "1", date: "2026-12-01", scores: { a: 0, b: 1, c: 2 } }] });
  assert.equal(keepSitOuts(incoming, plain), incoming);
  assert.equal(keepSitOuts(incoming, {}), incoming);
});
