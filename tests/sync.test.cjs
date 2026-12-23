// Drives app.js's sync code in a bare VM with a fake DOM and an in-memory server.
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path'), test = require('node:test');
// The server's own guard, so the fake server below treats a push without `sitOut: true` as api/groups.js does.
const validate = import(require('url').pathToFileURL(path.join(__dirname, '..', 'api', '_lib', 'validate.js')).href);
const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\n  boot\(\);\n\}\)\(\);\s*$/, `
  globalThis.__t = { get state(){return state}, set state(v){state=v}, save, importBackup, signOutLocal, pushNow, pull, get pending(){return pending}, loadAccountData, matches, board, renderGroup, renderHome, normalizeGroup, mergeGroup, get app(){return app}, get online(){return online}, authErrorMessage, leaderIds, rankOf, gameLabel, mergeImport, withTyped, removedWithGames, MAX_PLAYERS, submitAuth, standings, gameSheet, removalNote, cssStr, rivalry, rivalPair, rivalryHash, renderRivalry, render };
  boot();
})();`);
if (!src.includes('__t')) throw new Error('inject failed');

function el() {
  const handler = { get(t, k) {
    if (k in t) return t[k];
    if (k === 'then') return undefined; // not a promise, so awaiting a DOM call returns at once
    if (k === 'querySelector') return () => null;
    if (k === 'querySelectorAll') return () => [];
    if (k === 'classList') return { add(){}, remove(){}, toggle(){}, contains(){return false} };
    if (k === 'style' || k === 'dataset') return {};
    return () => el();
  }, set(t, k, v) { t[k] = v; return true; } };
  return new Proxy({ innerHTML: '', textContent: '' }, handler);
}
function makeEnv(shared) {
  const store = {}; const listeners = {};
  const server = shared || { groups: [], posts: 0, fail: false, delay: 0 };
  const ls = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
  const timers = [];
  const ctx = {
    console, JSON, Math, Date, Number, String, Object, Array, Set, Map, Promise, Error, URL,
    localStorage: ls, navigator: { onLine: true, serviceWorker: { controller: null, register: () => Promise.resolve(), addEventListener(){} } },
    location: { hash: '#/', reload(){} },
    document: { hidden: false, getElementById: () => el(), createElement: () => el(), body: el(), addEventListener(t, f){ (listeners['d'+t] ||= []).push(f); }, querySelector: () => null },
    window: null, setTimeout: (f, ms) => { const id = timers.length; timers.push({ f, ms }); return id; }, clearTimeout: id => { if (timers[id]) timers[id].f = null; },
    setInterval: () => 0, requestAnimationFrame: f => f(),
    fetch: async (path, opts = {}) => {
      if (server.delay) await new Promise(r => setImmediate(r)), await server.wait;
      const ok = (b) => ({ ok: true, status: 200, json: async () => b });
      if (path === '/api/auth/me') return ok({ email: 'a@b.co' });
      if (path === '/api/groups' && (opts.method || 'GET') === 'GET') return ok({ groups: JSON.parse(JSON.stringify(server.groups)) });
      if (path === '/api/groups') {
        server.posts++;
        if (server.fail) return { ok: false, status: 500, json: async () => ({ error: 'x' }) };
        const body = JSON.parse(opts.body);
        server.lastBody = body;
        // Like api/groups.js: a group pushed from an older version is a conflict, not an overwrite.
        const conflicts = [];
        const strip = ({ version, ownerEmail, isOwner, ...rest }) => rest;
        const { keepSitOuts } = await validate;
        for (let g of body.groups) {
          const i = server.groups.findIndex(x => x.id === g.id);
          if (i < 0) { server.groups.push({ ...strip(g), version: 'v' + (++server.clock || (server.clock = 1)) }); continue; }
          const stored = server.groups[i];
          if (body.sitOut !== true) g = keepSitOuts(g, stored);
          if (body.merge === true && g.version && stored.version && g.version !== stored.version) { conflicts.push(g.id); continue; }
          if (JSON.stringify(strip(stored)) !== JSON.stringify(strip(g))) server.groups[i] = { ...strip(g), version: 'v' + (server.clock = (server.clock || 0) + 1) };
        }
        server.groups = server.groups.filter(g => !body.deletedIds.includes(g.id));
        const snapshot = JSON.parse(JSON.stringify(server.groups));
        if (server.hold) await server.hold;
        return ok({ groups: snapshot, conflicts });
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
  ctx.history = { replaceState(_s, _t, hash) { ctx.location.hash = hash; } };
  ctx.window = { addEventListener(t, f){ (listeners['w'+t] ||= []).push(f); }, scrollTo(){}, location: ctx.location };
  ctx.globalThis = ctx;
  return { ctx, store, server, listeners, timers, async runTimers() { for (const t of timers.splice(0)) if (t.f) await t.f(); } };
}
const group = (games) => ({ id: 'g1', name: 'G', gameType: 'uno', target: null, players: [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }], games, members: [] });
const game = (id) => ({ id, date: '2026-12-01', gameType: 'uno', scores: { p1: 1, p2: 2 } });
const tick = () => new Promise(r => setImmediate(r));
async function boot(env) { env.ctx.localStorage.setItem('unodostres.email', 'a@b.co'); vm.createContext(env.ctx); vm.runInContext(src, env.ctx); for (let i = 0; i < 10; i++) await tick(); return env.ctx.__t; }
const ids = s => s.groups[0].games.map(g => g.id).sort().join(',');

test('sync never drops or misplaces an edit', async () => {
  // 1. An edit made while a push is in flight survives and goes up next.
  { const env = makeEnv(); env.server.groups = [group([game('x')])]; const t = await boot(env);
    let release; env.server.hold = new Promise(r => (release = r));
    t.state.groups[0].games.push(game('a')); t.save(); const p = t.pushNow(); await tick();
    t.state.groups[0].games.push(game('b')); t.save();
    release(); await p; env.server.hold = null; for (let i = 0; i < 5; i++) await tick();
    assert.equal(ids(t.state), 'a,b,x', 'local keeps b after the first push returns');
    await env.runTimers(); for (let i = 0; i < 5; i++) await tick();
    assert.equal(ids(env.server), 'a,b,x', 'server gets b on the follow-up push');
    assert.equal(t.pending, false);  }
  // 2. A pull while an edit is unsynced pushes instead of overwriting.
  { const env = makeEnv(); env.server.groups = [group([game('x')])]; const t = await boot(env);
    t.state.groups[0].games.push(game('c')); t.save(); await t.pull(); for (let i = 0; i < 5; i++) await tick();
    assert.equal(ids(t.state), 'c,x'); assert.equal(ids(env.server), 'c,x');  }
  // 3. A failed push keeps the edit, stays pending across a reload, and retries.
  { const env = makeEnv(); env.server.groups = [group([game('x')])]; const t = await boot(env);
    env.server.fail = true; t.state.groups[0].games.push(game('d')); t.save(); await t.pushNow();
    assert.equal(t.pending, true); assert.ok(env.timers.some(x => x.f && x.ms === 15000), 'retry scheduled');
    await t.pull(); assert.equal(ids(t.state), 'd,x', 'pull did not wipe it');
    env.server.fail = false;
    // reload: new page on the same storage
    const env2 = makeEnv(); Object.assign(env2.store, env.store); env2.server.groups = env.server.groups; const t2 = await boot(env2);
    assert.equal(ids(env2.server), 'd,x', 'boot pushed the unsynced edit'); assert.equal(t2.pending, false);  }
  // 4. Coming back online with nothing new doesn't push.
  { const env = makeEnv(); env.server.groups = [group([game('x')])]; await boot(env); const before = env.server.posts;
    for (const f of env.listeners.wonline) f(); for (let i = 0; i < 5; i++) await tick();
    assert.equal(env.server.posts, before);  }
  // 5. Another account signing in doesn't receive the first account's unsynced edits.
  { const env = makeEnv(); env.server.groups = [group([game('x')])]; const t = await boot(env);
    env.server.fail = true; t.state.groups[0].games.push(game('e')); t.save(); await t.pushNow();
    env.store['unodostres.email'] = 'other@b.co';
    const env2 = makeEnv(); Object.assign(env2.store, env.store); env2.server.groups = []; env2.ctx.fetch = ((f) => async (p, o) => p === '/api/auth/me' ? ({ ok: true, status: 200, json: async () => ({ email: 'other@b.co' }) }) : f(p, o))(env2.ctx.fetch);
    const t2 = await boot(env2);
    assert.equal(env2.server.groups.length, 0, 'nothing pushed into the other account'); assert.ok(env2.store['unodostres.unsynced:a@b.co'], 'set aside');
     }
});

test('two people saving the same shared group keep both games', async () => {
  const shared = { groups: [{ ...group([game('x')]), version: 'v0' }], posts: 0, fail: false, delay: 0, clock: 0 };
  const a = makeEnv(shared), b = makeEnv(shared);
  const ta = await boot(a), tb = await boot(b);
  // Both start from the same copy, then each adds a game before seeing the other's.
  ta.state.groups[0].games.push(game('a')); ta.save();
  tb.state.groups[0].games.push(game('b')); tb.save();
  await ta.pushNow();
  await tb.pushNow(); // conflicts with a's save, merges, and queues another push
  for (let i = 0; i < 3; i++) { await b.runTimers(); for (let j = 0; j < 5; j++) await tick(); }
  assert.equal(ids(shared), 'a,b,x', 'the server keeps both new games');
  assert.equal(ids(tb.state), 'a,b,x');
  assert.equal(tb.pending, false);
  await ta.pull();
  assert.equal(ids(ta.state), 'a,b,x');
});

test('a game deleted on one device stays deleted while the other adds one', async () => {
  const shared = { groups: [{ ...group([game('x'), game('y')]), version: 'v0' }], posts: 0, fail: false, delay: 0, clock: 0 };
  const a = makeEnv(shared), b = makeEnv(shared);
  const ta = await boot(a), tb = await boot(b);
  ta.state.groups[0].games = ta.state.groups[0].games.filter((g) => g.id !== 'x'); ta.save();
  tb.state.groups[0].games.push(game('b')); tb.save();
  await ta.pushNow();
  await tb.pushNow();
  for (let i = 0; i < 3; i++) { await b.runTimers(); for (let j = 0; j < 5; j++) await tick(); }
  assert.equal(ids(shared), 'b,y');
});


test('a game-over score splits the tally into matches', async () => {
  const env = makeEnv(); const t = await boot(env);
  const g = (id, date, a, b) => ({ id, date, gameType: 'uno', scores: { p1: a, p2: b } });
  const grp = { ...group([g('1', '2026-12-01', 0, 60), g('2', '2026-12-02', 50, 0), g('3', '2026-12-03', 0, 45), g('4', '2026-12-04', 20, 0)]), target: 100 };
  // Game 3 takes B to 105, so match 1 is games 1 to 3: A 50, B 105. Game 4 starts match 2.
  let m = t.matches(grp);
  assert.equal(m.done.length, 1);
  assert.deepEqual(m.done[0].games.map((x) => x.id), ['1', '2', '3']);
  assert.deepEqual(m.done[0].winners, ['p1']);
  assert.deepEqual(m.current.games.map((x) => x.id), ['4']);
  assert.deepEqual(m.current.rows.map((r) => [r.id, r.total]), [['p2', 0], ['p1', 20]]);
  assert.deepEqual(m.matchWins, { p1: 1 });
  let bd = t.board(grp);
  assert.equal(bd.number, 2); assert.equal(bd.ended, null);
  t.state.groups = [grp]; t.renderGroup(grp);
  assert.match(t.app.innerHTML, /Match 2 ends at 100/);
  assert.match(t.app.innerHTML, /1 match</);
  assert.match(t.app.innerHTML, /A won match 1/);

  // Right after the deciding game, the board still shows the finished match.
  const just = { ...grp, games: grp.games.slice(0, 3) };
  bd = t.board(just);
  assert.equal(bd.number, 1); assert.ok(bd.ended);
  assert.deepEqual(bd.rows.map((r) => r.total), [50, 105]);
  t.renderGroup(just);
  assert.match(t.app.innerHTML, /A wins match 1/);
  assert.match(t.app.innerHTML, /starts match 2 from 0/);
  t.state.groups = [just]; t.renderHome();
  assert.match(t.app.innerHTML, /A won match 1/);

  // A tie for lowest shares the match. No score means one perpetual tally, as before.
  const tie = { ...grp, games: [g('1', '2026-12-01', 50, 50), g('2', '2026-12-02', 60, 60)] };
  assert.deepEqual(t.matches(tie).done[0].winners.sort(), ['p1', 'p2']);
  const endless = { ...grp, target: null };
  assert.equal(t.matches(endless).done.length, 0);
  assert.deepEqual(t.board(endless).rows.map((r) => r.total), [70, 105]);
  t.renderGroup(endless);
  assert.doesNotMatch(t.app.innerHTML, /match/i);

  // A player added partway through a match joins from the next one, so they can't win a
  // match they started late at 0, or one they never played.
  const late = { ...grp, players: [...grp.players, { id: 'p3', name: 'C', since: '2026-12-02' }] };
  const lm = t.matches(late);
  assert.deepEqual(lm.done[0].games.map((x) => x.id), ['1', '2', '3']);
  assert.deepEqual(lm.done[0].winners, ['p1'], 'C, at 0 and joined mid-match, does not win match 1');
  assert.deepEqual(lm.done[0].rows.map((r) => r.id).sort(), ['p1', 'p2']);
  assert.deepEqual(lm.current.rows.map((r) => r.id).sort(), ['p1', 'p2', 'p3'], 'C plays match 2');
  const joinsLater = { ...grp, players: [...grp.players, { id: 'p3', name: 'C', since: '2026-12-10' }], games: grp.games.slice(0, 3) };
  assert.deepEqual(t.matches(joinsLater).done[0].winners, ['p1'], 'a player who never played match 1 cannot win it');
  const midMatch = { ...grp, players: [...grp.players, { id: 'p3', name: 'C', since: '2026-12-04' }], games: [...grp.games, g('5', '2026-12-05', 5, 0)] };
  // Match 2 began on 12-04, the day C joined, so C is in it; joining on 12-05 would wait.
  assert.ok(t.matches(midMatch).current.rows.some((r) => r.id === 'p3'));
  const waits = { ...midMatch, players: [...grp.players, { id: 'p3', name: 'C', since: '2026-12-05' }] };
  assert.deepEqual(t.matches(waits).current.waiting.map((p) => p.id), ['p3']);
  t.renderGroup(waits);
  assert.match(t.app.innerHTML, /C joins from match 3/);

  // Games won on the board stays the all-time count.
  t.renderGroup(grp);
  assert.match(t.app.innerHTML, /2 games won · 1 match</, 'A won games 1 and 3 across both matches');
});

test('match rosters follow the moment a player joined, and same-day games keep the order they were added', async () => {
  const env = makeEnv(); const t = await boot(env);
  const day = '2026-12-22';
  const g = (id, at, scores) => ({ id, date: day, gameType: 'uno', at, scores });
  // A and B play three games tonight; C is added after game 3 and plays game 4, which ends match 1.
  const grp = t.normalizeGroup({ id: 'g', name: 'G', target: 100, members: [],
    players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C', since: day, sinceAt: 3500 }],
    games: [g('1', 1000, { a: 30, b: 0 }), g('2', 2000, { a: 0, b: 40 }), g('3', 3000, { a: 20, b: 30 }), g('4', 4000, { a: 60, b: 0, c: 5 })] });
  assert.equal(grp.players[2].sinceAt, 3500, 'join time is kept');
  let m = t.matches(grp);
  assert.deepEqual(m.done[0].rows.map((r) => r.id).sort(), ['a', 'b'], 'C, added mid-evening, is not in match 1');
  assert.deepEqual(m.done[0].winners, ['b']);

  // Games added on two devices for the same date sort by when they were added, whatever order a merge gives.
  const shuffled = t.normalizeGroup({ ...grp, games: [grp.games[3], grp.games[1], grp.games[0], grp.games[2]] });
  assert.deepEqual(shuffled.games.map((x) => x.id), ['1', '2', '3', '4']);
  const base = t.normalizeGroup({ ...grp, games: grp.games.slice(0, 2) });
  const mine = t.normalizeGroup({ ...grp, games: [...base.games, g('m', 5000, { a: 1, b: 2 })] });
  const theirs = t.normalizeGroup({ ...grp, games: [...base.games, g('t', 4500, { a: 3, b: 4 })] });
  assert.deepEqual(t.normalizeGroup(t.mergeGroup(base, mine, theirs)).games.map((x) => x.id), ['1', '2', 't', 'm']);
  assert.deepEqual(t.normalizeGroup(t.mergeGroup(base, theirs, mine)).games.map((x) => x.id), ['1', '2', 't', 'm']);

  // If every original player is removed, the players left still get matches.
  const left = t.normalizeGroup({ id: 'g2', name: 'G2', target: 50, members: [],
    players: [{ id: 'c', name: 'C', since: '2026-12-20' }, { id: 'd', name: 'D', since: '2026-12-21' }],
    games: [{ id: 'x', date: '2026-12-19', gameType: 'uno', scores: { a: 1, b: 2 } },
            { id: 'y', date: '2026-12-21', gameType: 'uno', scores: { c: 60, d: 10 } }] });
  m = t.matches(left);
  assert.equal(m.done.length, 1, 'C and D finish a match');
  assert.deepEqual(m.done[0].winners, ['d']);
  t.renderGroup(left);
  assert.doesNotMatch(t.app.innerHTML, /join(s)? from match/);
});

test('a new person: plain sign-in errors, ties, readable history rows, imports that keep other groups', async () => {
  const env = makeEnv(); const t = await boot(env);

  // A dropped connection or timeout reads as a connection problem, not "Failed to fetch".
  assert.match(t.authErrorMessage(new TypeError('Failed to fetch'), 'login'), /Can't reach the server/);
  assert.match(t.authErrorMessage(Object.assign(new Error('Wrong email or password.'), { status: 401, fromServer: true }), 'login'), /New here\? Tap Sign up/);
  assert.equal(t.authErrorMessage(Object.assign(new Error('Password must be at least 8 characters.'), { status: 400, fromServer: true }), 'signup'), 'Password must be at least 8 characters.');
  assert.match(t.authErrorMessage(Object.assign(new Error('Request failed (502)'), { status: 502 }), 'login'), /server had a problem \(502\)/);

  // A tie for the lowest total: both lead, both rank 1.
  const grp = { ...group([{ id: 'g1', date: '2026-12-22', gameType: 'uno', scores: { p1: 0, p2: 0 } }]),
    players: [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }, { id: 'p3', name: 'C' }] };
  grp.games[0].scores.p3 = 12;
  const rows = t.board(grp).rows;
  assert.deepEqual(t.leaderIds(rows).sort(), ['p1', 'p2']);
  assert.deepEqual(rows.map((_, i) => t.rankOf(rows, i)), [1, 1, 3]);
  t.state.groups = [grp]; t.renderGroup(grp);
  assert.equal((t.app.innerHTML.match(/class="crown"/g) || []).length, 2, 'both tied leaders get the crown');
  t.renderHome();
  assert.match(t.app.innerHTML, /A &amp; B lead · 0/);

  // A history row tells a screen reader what game it is.
  assert.match(t.gameLabel(grp, grp.games[0]), /^Edit game from .+: A 0, B 0, C 12$/);
  t.renderGroup(grp);
  assert.match(t.app.innerHTML, /aria-label="Edit game from [^"]*: A 0, B 0, C 12"/);

  // Importing a backup restores its groups and leaves the rest, unsynced ones included.
  const other = { ...group([]), id: 'local-only', name: 'Not synced yet' };
  const old = { ...group([game('x')]), name: 'Old copy' };
  const merged = t.mergeImport({ version: 2, groups: [{ ...group([game('x'), game('y')]) }, other] }, { groups: [old] });
  assert.deepEqual(merged.groups.map((g) => g.id).sort(), ['g1', 'local-only']);
  assert.equal(merged.groups.find((g) => g.id === 'g1').name, 'Old copy');

  // A typed name counts as added; past the server's 20 there's no room.
  assert.deepEqual(t.withTyped(['A'], '  Bea  '), ['A', 'Bea']);
  assert.deepEqual(t.withTyped(['A'], '   '), ['A']);
  assert.equal(t.withTyped(Array.from({ length: t.MAX_PLAYERS }, (_, i) => 'P' + i), 'One more'), null);
  assert.equal(t.withTyped([], 'x'.repeat(200))[0].length, 80);

  // Removing a player who has played warns first; one added today with no games yet doesn't.
  const withNew = { ...grp, players: [...grp.players, { id: 'p4', name: 'D', since: '2026-12-23', sinceAt: Date.now() + 1000 }] };
  assert.deepEqual(t.removedWithGames(withNew, withNew.players.filter((p) => p.id !== 'p3')).map((p) => p.id), ['p3']);
  assert.deepEqual(t.removedWithGames(withNew, withNew.players.filter((p) => p.id !== 'p4')), []);
});

test('a browser that drops the sign-in cookie hears why, also with unsynced edits; one sign-in at a time', async () => {
  const env = makeEnv(); const t = await boot(env);
  // An edit not yet synced: the post-login load goes through pushNow, which handles a 401 itself.
  t.state.groups = [group([game('x')])]; t.save(t.state);
  assert.equal(t.pending, true);
  let logins = 0, releaseLogin;
  const loginGate = new Promise((r) => { releaseLogin = r; });
  env.ctx.fetch = async (path) => {
    if (path === '/api/auth/login') { logins++; await loginGate; return { ok: true, status: 200, json: async () => ({ email: 'a@b.co' }) }; }
    return { ok: false, status: 401, json: async () => ({ error: 'Not signed in' }) };
  };
  const field = (value) => ({ value, focus() {} });
  t.app.querySelector = (sel) => (sel === '[data-email]' ? field('a@b.co') : sel === '[data-password]' ? field('secret-pass') : null);
  const first = t.submitAuth();
  await tick();
  await t.submitAuth(); // Enter again while the first is still out: ignored
  releaseLogin();
  await first;
  assert.equal(logins, 1, 'only one sign-in sent');
  assert.match(t.app.innerHTML, /didn&#39;t keep the sign-in/);
  assert.doesNotMatch(t.app.innerHTML, /session expired/);
  // Still busy through the post-login load: a second press during it sends nothing.
  let releaseLoad;
  const loadGate = new Promise((r) => { releaseLoad = r; });
  env.ctx.fetch = async (path) => {
    if (path === '/api/auth/login') { logins++; return { ok: true, status: 200, json: async () => ({ email: 'a@b.co' }) }; }
    await loadGate;
    return { ok: false, status: 401, json: async () => ({ error: 'Not signed in' }) };
  };
  const again = t.submitAuth();
  for (let i = 0; i < 5; i++) await tick();
  await t.submitAuth();
  releaseLoad();
  await again;
  assert.equal(logins, 2, 'no extra sign-in while the account was loading');
  assert.match(t.app.innerHTML, /didn&#39;t keep the sign-in/);
});

test('opening the app with no connection shows the offline banner', async () => {
  const env = makeEnv();
  const appended = [];
  env.ctx.fetch = async () => { throw new TypeError('Load failed'); };
  env.ctx.navigator.onLine = false;
  env.ctx.document.getElementById = (id) => (id === 'net-banner' ? appended.find((b) => b.id === id) || null : el());
  env.ctx.document.body = Object.assign(el(), { appendChild: (n) => { appended.push(n); return n; } });
  const t = await boot(env);
  assert.equal(t.online, false);
  assert.equal(appended.filter((n) => n.id === 'net-banner').length, 1, 'banner added');
  assert.match(appended.find((n) => n.id === 'net-banner').textContent, /Offline/);
});

// Sitting out a game: the player has a null score for it, which counts for nothing anywhere.
// The review's repro: with nobody sitting out, a late joiner and a backdated game score as on
// main. A and B play g1; J is added; g2 is played; then g0 is added for an earlier date. J
// played g0 and g2 only, and leads with 5, as on main (an earlier draft of sitting out took the
// lead from J for having played fewer games).
test('with nobody sitting out, a late joiner and a backdated game score as they did before', async () => {
  const env = makeEnv(); const t = await boot(env);
  const T = Date.UTC(2026, 11, 20, 21);
  const grp = t.normalizeGroup({ id: 'g', name: 'G', target: 1000, members: [],
    players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'j', name: 'J', since: '2026-12-20', sinceAt: T }],
    games: [
      { id: 'g1', date: '2026-12-20', gameType: 'uno', at: T - 3600000, scores: { a: 10, b: 20 } },
      { id: 'g2', date: '2026-12-21', gameType: 'uno', at: T + 86400000, scores: { a: 30, b: 25, j: 0 } },
      { id: 'g0', date: '2026-12-19', gameType: 'uno', at: T + 2 * 86400000, scores: { a: 15, b: 15, j: 5 } },
    ] });
  assert.deepEqual(grp.games.map((x) => x.id), ['g0', 'g1', 'g2']);
  const bd = t.board(grp);
  assert.equal(bd.ended, null);
  assert.equal(bd.number, 1);
  assert.deepEqual(bd.rows.map((r) => [r.id, r.total]), [['j', 5], ['a', 55], ['b', 60]]);
  assert.deepEqual(bd.rows.map((_, i) => t.rankOf(bd.rows, i)), [1, 2, 3]);
  assert.deepEqual(t.leaderIds(bd.rows), ['j']);
  assert.deepEqual(t.standings(grp).map((r) => [r.id, r.total, r.wins]), [['j', 5, 2], ['a', 55, 1], ['b', 60, 0]]);
  t.state.groups = [grp]; t.renderGroup(grp);
  assert.equal((t.app.innerHTML.match(/class="crown"/g) || []).length, 1);
  assert.match(t.app.innerHTML, /Match 1 ends at 1,000 · B is 940 away/);
  assert.doesNotMatch(t.app.innerHTML, /sat out|Sitting out/);
  t.renderHome();
  assert.match(t.app.innerHTML, /J leads match 1 · 5/);
});

test('a player who sat out a game is charged its highest score, and is never its winner', async () => {
  const env = makeEnv(); const t = await boot(env);
  const players = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
  const g = (id, scores, date = '2026-12-01') => ({ id, date, gameType: 'uno', scores });
  const grp = t.normalizeGroup({ id: 'g', name: 'G', target: null, members: [], players,
    games: [g('1', { a: 0, b: 30, c: null }), g('2', { a: 20, b: 0, c: 10 }), g('3', { a: 5, b: 0, c: 40 })] });
  assert.equal(grp.games[0].scores.c, null, 'normalizing keeps the sat-out mark');

  // C sat out game 1, whose highest score was B's 30: C is charged 30.
  const rows = t.standings(grp);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.deepEqual([by.a.total, by.b.total, by.c.total], [25, 30, 80]);
  assert.deepEqual([by.a.wins, by.b.wins, by.c.wins], [1, 2, 0], 'C, who sat out game 1, did not win it');
  assert.deepEqual([by.a.played, by.b.played, by.c.played], [3, 3, 2]);
  assert.deepEqual([by.a.sat, by.b.sat, by.c.sat], [0, 0, 1]);
  assert.deepEqual(rows.map((r) => r.id), ['a', 'b', 'c']);

  // Entered as 0 instead, C would have tied A for game 1 and been in the lead.
  const asZero = t.normalizeGroup({ ...grp, games: [g('1', { a: 0, b: 30, c: 0 }), ...grp.games.slice(1)] });
  assert.equal(t.standings(asZero).find((r) => r.id === 'c').wins, 1, 'the old way: a 0 counts as a win');
  assert.equal(t.standings(asZero).find((r) => r.id === 'c').total, 50);

  // Even when the charge equals the winning score, the game isn't a win for the player who sat out.
  const flat = t.normalizeGroup({ ...grp, games: [g('1', { a: 0, b: 0, c: null })] });
  assert.deepEqual(t.standings(flat).map((r) => [r.id, r.total, r.wins]), [['a', 0, 1], ['b', 0, 1], ['c', 0, 0]]);

  // History shows "sat out", with no winner highlight, and so does the screen-reader label.
  // The board says in one line how sitting out scores.
  t.state.groups = [grp]; t.renderGroup(grp);
  assert.match(t.app.innerHTML, /<span class="sat-out">C <span class="pts">sat out \(30\)<\/span><\/span>/, 'the charge shows next to the mark');
  assert.doesNotMatch(t.app.innerHTML, /class="winner">C /);
  assert.match(t.gameLabel(grp, grp.games[0]), /: A 0, B 30, C sat out, charged 30$/);
  // Games won is all-time; the sit-out count has its own line.
  assert.match(t.app.innerHTML, /0 games won<\/div><div class="lb-wins lb-sat">Sat out 1 game<\/div>/);
  assert.match(t.app.innerHTML, /Anyone who sits out gets that game's highest score\./);
  assert.match(t.app.innerHTML, /<div class="lb-score">80<\/div>/);
  t.renderHome();
  assert.match(t.app.innerHTML, /A leads · 25/);

  // A game everyone but one sat out: the one who played wins it, the others are charged that score.
  const lone = t.normalizeGroup({ ...grp, games: [g('1', { a: 7, b: null, c: null })] });
  assert.deepEqual(t.standings(lone).map((r) => [r.id, r.total, r.wins]), [['a', 7, 1], ['b', 7, 0], ['c', 7, 0]]);
  // Nobody played: no winner, nothing charged.
  const none = t.normalizeGroup({ ...grp, games: [g('1', { a: null, b: null, c: null })] });
  assert.deepEqual(t.standings(none).map((r) => [r.total, r.wins]), [[0, 0], [0, 0], [0, 0]]);

  // A late joiner is told apart from someone who sat out: C, added on 12-02, has no score in
  // game 1 at all and isn't charged for it; C sat out game 2 and is charged its highest, 50.
  const late = t.normalizeGroup({ ...grp, players: [players[0], players[1], { id: 'c', name: 'C', since: '2026-12-02' }],
    games: [g('1', { a: 30, b: 40 }, '2026-12-01'), g('2', { a: 0, b: 50, c: null }, '2026-12-02')] });
  assert.equal(late.games[0].scores.c, 0, 'a missing score is filled in as 0, as before');
  assert.deepEqual(t.standings(late).map((r) => [r.id, r.total, r.sat, r.played]), [['a', 30, 0, 2], ['c', 50, 1, 0], ['b', 90, 0, 2]]);

  // Old games, with everyone scored, read exactly as before: a missing score is still 0, and
  // the board has no sitting-out line.
  const legacy = t.normalizeGroup({ id: 'old', name: 'Old', members: [], players: players.slice(0, 2),
    games: [g('1', { a: 10 }), g('2', { a: 0, b: 15 })] });
  assert.deepEqual(legacy.games[0].scores, { a: 10, b: 0 });
  assert.deepEqual(t.standings(legacy).map((r) => [r.id, r.total, r.wins, r.sat]), [['a', 10, 1, 0], ['b', 15, 1, 0]]);
  t.state.groups = [legacy]; t.renderGroup(legacy);
  assert.doesNotMatch(t.app.innerHTML, /Sitting out|sat out/);
});

test('ties count the charge: a player who sat out can share the lead and the rank', async () => {
  const env = makeEnv(); const t = await boot(env);
  const players = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
  const g = (id, scores) => ({ id, date: '2026-12-01', gameType: 'uno', scores });
  // C is charged 20 for game 1: A 30, B 30, C 30.
  const grp = t.normalizeGroup({ id: 'g', name: 'G', target: null, members: [], players,
    games: [g('1', { a: 10, b: 20, c: null }), g('2', { a: 20, b: 10, c: 10 })] });
  const rows = t.board(grp).rows;
  assert.deepEqual(rows.map((r) => r.total), [30, 30, 30]);
  assert.deepEqual(t.leaderIds(rows), ['a', 'b', 'c']);
  assert.deepEqual(rows.map((_, i) => t.rankOf(rows, i)), [1, 1, 1]);
  t.state.groups = [grp]; t.renderGroup(grp);
  assert.equal((t.app.innerHTML.match(/class="crown"/g) || []).length, 3);
  t.renderHome();
  assert.match(t.app.innerHTML, /A &amp; B &amp; C lead · 30/);

  // A tie at the end of a match is shared, charge included: C, charged 60, ties A at 70.
  const m = t.matches(t.normalizeGroup({ ...grp, target: 100, games: [g('1', { a: 10, b: 60, c: null }), g('2', { a: 60, b: 50, c: 10 })] }));
  assert.equal(m.done.length, 1);
  assert.deepEqual(m.done[0].rows.map((r) => [r.id, r.total]), [['a', 70], ['c', 70], ['b', 110]]);
  assert.deepEqual(m.done[0].winners, ['a', 'c']);
  assert.deepEqual(m.done[0].rows.map((_, i) => t.rankOf(m.done[0].rows, i)), [1, 1, 3]);
});

// One change from main even with nobody sitting out: main's matches() added a roster player's
// score for a game they weren't in the group for (playedIn false), while the totals left it out.
// Now the match totals leave it out too. The reviewer's repro: J joined on 12-10; game x, dated
// 12-05 but added on 12-11, counts for J; game y, dated 12-06 with no time added, doesn't. Main
// gave J 3 + 25 = 28 of 20 and ended match 1 ("A hit 20. B wins"); here J has 3 and the match
// goes on.
test('a game from before a player joined no longer counts toward their match total', async () => {
  const env = makeEnv(); const t = await boot(env);
  const sinceAt = Date.parse('2026-12-10T18:00:00Z');
  const grp = t.normalizeGroup({ id: 'g', name: 'G', target: 20, members: [],
    players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'j', name: 'J', since: '2026-12-10', sinceAt }],
    games: [
      { id: 'x', date: '2026-12-05', gameType: 'uno', at: Date.parse('2026-12-11T12:00:00Z'), scores: { a: 1, b: 2, j: 3 } },
      { id: 'y', date: '2026-12-06', gameType: 'uno', scores: { a: 4, b: 0, j: 25 } },
    ] });
  const m = t.matches(grp);
  assert.equal(m.done.length, 0, 'the match is still in play');
  assert.deepEqual(m.current.rows.map((r) => [r.id, r.total]), [['b', 2], ['j', 3], ['a', 5]]);
  assert.deepEqual(t.standings(grp).map((r) => [r.id, r.total]), [['b', 2], ['j', 3], ['a', 5]], 'the same as the all-time tally');
  t.state.groups = [grp]; t.renderGroup(grp);
  assert.doesNotMatch(t.app.innerHTML, /hit 20|wins match/);
  assert.match(t.app.innerHTML, /Match 1 ends at 20/);
});

// The game-over line names the player over the score. When that player sat out the game that
// ended the match, it was the charge that took them there, and the line says so.
test('a player id is escaped before it goes into a selector', async () => {
  const env = makeEnv(); const t = await boot(env);
  // The test VM has no CSS.escape, so this is the fallback: quotes and backslashes escaped.
  assert.equal(t.cssStr('p1'), 'p1');
  assert.equal(t.cssStr('a"b\\c'), 'a\\"b\\\\c');
});

test('the game-over line says when a sat-out game took the player over the score', async () => {
  const env = makeEnv(); const t = await boot(env);
  const players = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
  const g = (id, date, scores) => ({ id, date, gameType: 'uno', scores });
  const grp = t.normalizeGroup({ id: 'g', name: 'G', target: 20, members: [], players, games: [
    g('1', '2026-12-01', { a: 0, b: 0, c: 18 }),
    g('2', '2026-12-02', { a: 5, b: 0, c: null }),
  ] });
  const bd = t.board(grp);
  assert.ok(bd.ended);
  assert.deepEqual(bd.rows.map((r) => [r.id, r.total]), [['b', 0], ['a', 5], ['c', 23]]);
  t.state.groups = [grp]; t.renderGroup(grp);
  assert.match(t.app.innerHTML, /🏁 C passed 20 with a sat-out game\. B wins match 1 with the lowest score!/);
  assert.doesNotMatch(t.app.innerHTML, /C hit 20/);
  // C sat out an earlier game but played the one that ended it: "hit", as before.
  const played = t.normalizeGroup({ ...grp, games: [g('1', '2026-12-01', { a: 0, b: 0, c: null }), g('2', '2026-12-02', { a: 5, b: 0, c: 25 })] });
  t.state.groups = [played]; t.renderGroup(played);
  assert.match(t.app.innerHTML, /🏁 C hit 20\. B wins match 1/);
});

test('in a match, the charge counts toward the totals and the game-over score', async () => {
  const env = makeEnv(); const t = await boot(env);
  const players = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
  const g = (id, date, scores) => ({ id, date, gameType: 'uno', scores });

  // The review's second repro: B reaches 110 and ends the match. A is charged C's 3 for game 1
  // and C is charged B's 110 for game 2: A 8, B 110, C 113. Lowest total wins: A, not B.
  const rev = t.normalizeGroup({ id: 'g', name: 'G', target: 100, members: [], players, games: [
    g('1', '2026-12-01', { a: null, b: 0, c: 3 }),
    g('2', '2026-12-02', { a: 5, b: 110, c: null }),
  ] });
  let m = t.matches(rev);
  assert.equal(m.done.length, 1);
  assert.deepEqual(m.done[0].rows.map((r) => [r.id, r.total]), [['a', 8], ['b', 110], ['c', 113]]);
  assert.deepEqual(m.done[0].winners, ['a']);
  assert.deepEqual(m.matchWins, { a: 1 });
  assert.deepEqual(t.standings(rev).map((r) => [r.id, r.wins]), [['a', 1], ['b', 1], ['c', 0]]);
  t.state.groups = [rev]; t.renderGroup(rev);
  assert.match(t.app.innerHTML, /A wins match 1 with the lowest score!/);
  assert.equal((t.app.innerHTML.match(/class="crown"/g) || []).length, 1);
  assert.match(t.app.innerHTML, /<div class="lb-row leader">[\s\S]*?A <span class="crown">🏆/);
  assert.match(t.app.innerHTML, /Anyone who sits out gets that game's highest score\./);
  // C, highest at 113, got there by sitting out game 2, so the line says so.
  assert.match(t.app.innerHTML, /🏁 C passed 100 with a sat-out game\. A wins match 1/);
  t.renderHome();
  assert.match(t.app.innerHTML, /A won match 1/);

  // The charge alone can end a match: C (50) sits out game 2, whose highest is B's 15, and
  // reaches 65 of 60. A, at 10, wins it.
  const byCharge = t.normalizeGroup({ id: 'g', name: 'G', target: 60, members: [], players, games: [
    g('1', '2026-12-01', { a: 10, b: 20, c: 50 }),
    g('2', '2026-12-02', { a: 0, b: 15, c: null }),
    g('3', '2026-12-03', { a: 5, b: 5, c: 5 }),
  ] });
  m = t.matches(byCharge);
  assert.equal(m.done.length, 1);
  assert.deepEqual(m.done[0].games.map((x) => x.id), ['1', '2']);
  assert.deepEqual(m.done[0].rows.map((r) => [r.id, r.total]), [['a', 10], ['b', 35], ['c', 65]]);
  assert.deepEqual(m.done[0].winners, ['a']);
  assert.deepEqual(m.current.rows.map((r) => r.total), [5, 5, 5], 'match 2 starts from 0');

  // In the match in play, the charge counts toward the crown and the distance to the score.
  const live = t.normalizeGroup({ ...byCharge, target: 100 });
  const bd = t.board(live);
  assert.equal(bd.ended, null);
  assert.deepEqual(bd.rows.map((r) => [r.id, r.total]), [['a', 15], ['b', 40], ['c', 70]]);
  t.state.groups = [live]; t.renderGroup(live);
  assert.match(t.app.innerHTML, /C is 30 away/);
  assert.match(t.app.innerHTML, /Sat out 1 game this match/);
  t.renderHome();
  assert.match(t.app.innerHTML, /A leads match 1 · 15/);

  // Sitting out the first game of a match keeps the player in that match.
  const first = t.matches(t.normalizeGroup({ ...rev, games: [g('1', '2026-12-01', { a: 30, b: 40, c: null })] }));
  assert.deepEqual(first.current.rows.map((r) => [r.id, r.total]), [['a', 30], ['b', 40], ['c', 40]]);
  assert.deepEqual(first.current.waiting, []);

  // The charge is the game's own highest score, also when it was a player waiting to join the
  // next match: J, added during match 1, scores 80 in game 2, which B sat out.
  const T = Date.UTC(2026, 11, 1, 22);
  const waiting = t.normalizeGroup({ id: 'w', name: 'W', target: 500, members: [],
    players: [players[0], players[1], { id: 'j', name: 'J', since: '2026-12-01', sinceAt: T }], games: [
      { id: '1', date: '2026-12-01', gameType: 'uno', at: T - 1000, scores: { a: 10, b: 20 } },
      { id: '2', date: '2026-12-02', gameType: 'uno', at: T + 1000, scores: { a: 5, b: null, j: 80 } },
    ] });
  const wb = t.board(waiting);
  assert.deepEqual(wb.rows.map((r) => [r.id, r.total]), [['a', 15], ['b', 100]]);
  assert.deepEqual(wb.m.current.waiting.map((p) => p.id), ['j']);
  assert.equal(t.standings(waiting).find((r) => r.id === 'b').total, 100, 'the same charge in the all-time tally');
});

test('removing a player: a removed sitter leaves the others as they were, and a removed top score still sets the charge', async () => {
  const env = makeEnv(); const t = await boot(env);
  const players = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
  const g = (id, date, scores) => ({ id, date, gameType: 'uno', scores });
  const games = [g('1', '2026-12-01', { a: 0, b: 30, c: null }), g('2', '2026-12-02', { a: 20, b: 0, c: 50 })];
  const grp = t.normalizeGroup({ id: 'g', name: 'G', target: null, members: [], players, games });

  // C sat out game 1 and is then removed: A and B's totals and wins don't change, and the
  // sat-out mark stays with the game.
  const noC = t.normalizeGroup({ ...grp, players: players.slice(0, 2) });
  assert.deepEqual(t.standings(grp).filter((r) => r.id !== 'c').map((r) => [r.id, r.total, r.wins]), [['a', 20, 1], ['b', 30, 1]]);
  assert.deepEqual(t.standings(noC).map((r) => [r.id, r.total, r.wins]), [['a', 20, 1], ['b', 30, 1]]);
  assert.equal(noC.games[0].scores.c, null);
  t.state.groups = [noC]; t.renderGroup(noC);
  assert.doesNotMatch(t.app.innerHTML, /sat out|Sitting out/, 'nobody on the board sat out');
  // A player who only ever sat out has no scores to warn about on removal.
  const onlyOut = t.normalizeGroup({ ...grp, games: [games[0]] });
  assert.deepEqual(t.removedWithGames(onlyOut, onlyOut.players.filter((p) => p.id !== 'c')), []);

  // B sat out a game whose highest score was C's 50. Removing C keeps B's charge at 50, so
  // removing someone never changes anyone else's total.
  const bOut = t.normalizeGroup({ ...grp, games: [g('1', '2026-12-01', { a: 5, b: null, c: 50 })] });
  assert.equal(t.standings(bOut).find((r) => r.id === 'b').total, 50);
  const bOutNoC = t.normalizeGroup({ ...bOut, players: players.slice(0, 2) });
  assert.deepEqual(t.standings(bOutNoC).map((r) => [r.id, r.total, r.wins]), [['a', 5, 1], ['b', 50, 0]]);
  // And in a match, too.
  assert.deepEqual(t.matches(t.normalizeGroup({ ...bOutNoC, target: 40 })).done[0].winners, ['a']);
  // The confirm says so when it applies, and not otherwise.
  const keepTwo = players.slice(0, 2);
  assert.match(t.removalNote(bOut, [players[2]], keepTwo), /anyone who sat out a game they played is still charged that game's highest score, theirs included\. Adding the same name back later starts from 0\.$/);
  const nobodyOut = t.normalizeGroup({ ...grp, games: [games[1]] });
  assert.equal(t.removalNote(nobodyOut, [players[2]], keepTwo),
    'Their scores come off the leaderboard and the history, and past games and matches are worked out again without them. Adding the same name back later starts from 0.');
});

test('a sat-out mark survives sync, a two-device merge and a backup', async () => {
  const sat = (scores) => ({ id: 's', date: '2026-12-01', gameType: 'uno', at: 5000, scores });
  // Pushed and pulled back unchanged.
  { const env = makeEnv(); env.server.groups = [group([game('x')])]; const t = await boot(env);
    t.state.groups[0].games.push(sat({ p1: 12, p2: null })); t.save(); await t.pushNow(); for (let i = 0; i < 5; i++) await tick();
    assert.equal(env.server.groups[0].games.find((x) => x.id === 's').scores.p2, null, 'the server copy keeps null');
    assert.equal(env.server.lastBody.sitOut, true, 'the push says this app knows about sitting out, so the server keeps its nulls as sent');
    await t.pull();
    assert.deepEqual(t.state.groups[0].games.find((x) => x.id === 's').scores, { p1: 12, p2: null }); }
  // One device marks B as sitting out game x while the other adds a game: both edits are kept.
  { const shared = { groups: [{ ...group([game('x')]), version: 'v0' }], posts: 0, fail: false, delay: 0, clock: 0 };
    const a = makeEnv(shared), b = makeEnv(shared);
    const ta = await boot(a), tb = await boot(b);
    ta.state.groups[0].games.find((x) => x.id === 'x').scores.p2 = null; ta.save();
    tb.state.groups[0].games.push(game('y')); tb.save();
    await ta.pushNow(); await tb.pushNow();
    for (let i = 0; i < 3; i++) { await b.runTimers(); for (let j = 0; j < 5; j++) await tick(); }
    assert.equal(ids(shared), 'x,y');
    assert.equal(shared.groups[0].games.find((x) => x.id === 'x').scores.p2, null, 'the merge keeps the sat-out mark');
    assert.equal(tb.state.groups[0].games.find((x) => x.id === 'x').scores.p2, null); }
  // A backup restores it.
  { const env = makeEnv(); const t = await boot(env);
    const backup = JSON.parse(JSON.stringify({ groups: [group([sat({ p1: 3, p2: null })])] }));
    assert.equal(t.mergeImport({ groups: [] }, backup).groups[0].games[0].scores.p2, null); }
});

// A small stand-in for the sheet's DOM: enough elements, attributes and clicks to drive the
// Add/Edit game sheet the way a person would.
function fakeSheetRoot() {
  const make = (attrs) => {
    const node = {
      attrs, textContent: '', listeners: {}, focused: false,
      get value() { return this.attrs.value || ''; }, set value(v) { this.attrs.value = String(v); },
      get disabled() { return 'disabled' in this.attrs; }, set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; },
      get placeholder() { return this.attrs.placeholder; }, set placeholder(v) { this.attrs.placeholder = v; },
      get dataset() { const d = {}; for (const k in this.attrs) if (k.startsWith('data-')) d[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = this.attrs[k]; return d; },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, setAttribute(k, v) { this.attrs[k] = String(v); },
      classList: { toggle(c, on) { const set = new Set((attrs.class || '').split(/\s+/).filter(Boolean)); if (on) set.add(c); else set.delete(c); attrs.class = [...set].join(' '); } },
      addEventListener(type, f) { (this.listeners[type] ||= []).push(f); },
      click() { for (const f of this.listeners.click || []) f({ preventDefault() {} }); },
      focus() { node.focused = true; },
      querySelector: () => null,
    };
    return node;
  };
  let nodes = [];
  const matches = (n, sel) => {
    const notDisabled = sel.endsWith(':not([disabled])');
    if (notDisabled) sel = sel.slice(0, -':not([disabled])'.length);
    if (notDisabled && n.disabled) return false;
    let mm;
    if ((mm = sel.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/))) return mm[1] in n.attrs && (mm[2] == null || n.attrs[mm[1]] === mm[2]);
    if ((mm = sel.match(/^\.([\w-]+)$/))) return (n.attrs.class || '').split(/\s+/).includes(mm[1]);
    return n.tag === sel;
  };
  const sheet = { querySelector: (sel) => nodes.find((n) => matches(n, sel)) || null, querySelectorAll: (sel) => nodes.filter((n) => matches(n, sel)),
    setAttribute() {}, contains: () => true, focus() {} };
  const root = {
    get innerHTML() { return this._html || ''; },
    set innerHTML(html) {
      this._html = html;
      nodes = [...html.matchAll(/<(\w+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>/g)].map(([, tag, rest]) => {
        const attrs = {};
        for (const [, k, v] of rest.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[k] = v == null ? '' : v.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        return Object.assign(make(attrs), { tag });
      });
    },
    querySelector: (sel) => (sel === '.sheet' ? sheet : null),
  };
  return { root, sheet };
}

test('the Add game sheet: a labelled Sat out toggle, a null score, and a note when fewer than 2 played', async () => {
  const env = makeEnv(); const { root, sheet } = fakeSheetRoot();
  env.ctx.document.getElementById = (id) => (id === 'modal-root' ? root : el());
  const t = await boot(env);
  const grp = t.normalizeGroup({ id: 'g', name: 'G', members: [], players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }], games: [] });
  t.state.groups = [grp];

  t.gameSheet(grp);
  const toggles = sheet.querySelectorAll('[data-sit-out]');
  assert.equal(toggles.length, 3, 'one toggle per player');
  assert.ok(toggles.every((b) => b.tag === 'button' && b.attrs['aria-pressed'] === 'false'));
  assert.equal(toggles[2].attrs['aria-label'], 'C sat out this game');
  assert.match(root.innerHTML, />Sat out<\/button>/);

  // Mark C as sitting out: the score box empties and is disabled.
  sheet.querySelector('[data-score="c"]').value = '9';
  sheet.querySelector('[data-sit-out="c"]').click();
  assert.equal(sheet.querySelector('[data-sit-out="c"]').getAttribute('aria-pressed'), 'true');
  assert.equal(sheet.querySelector('[data-score="c"]').disabled, true);
  assert.equal(sheet.querySelector('[data-score="c"]').value, '');
  assert.match(sheet.querySelector('[data-row="c"]').attrs.class, /is-out/);
  assert.equal(sheet.querySelector('[data-need-two]').textContent, '');

  // Mark B too: only one player left, so the sheet says so and won't save.
  sheet.querySelector('[data-sit-out="b"]').click();
  assert.match(sheet.querySelector('[data-need-two]').textContent, /At least 2 players need to play/);
  sheet.querySelector('[data-score="a"]').value = '0';
  sheet.querySelector('[data-save-game]').click();
  assert.equal(grp.games.length, 0, 'nothing saved with one player');

  // Unmark B, fill in the scores and save: C has a null score.
  sheet.querySelector('[data-sit-out="b"]').click();
  assert.equal(sheet.querySelector('[data-need-two]').textContent, '');
  sheet.querySelector('[data-score="b"]').value = '25';
  sheet.querySelector('[data-save-game]').click();
  assert.equal(grp.games.length, 1);
  assert.deepEqual(grp.games[0].scores, { a: 0, b: 25, c: null });

  // Editing it opens with C still marked; unmarking C and saving gives C a score again.
  t.gameSheet(grp, grp.games[0]);
  assert.equal(sheet.querySelector('[data-sit-out="c"]').getAttribute('aria-pressed'), 'true');
  assert.equal(sheet.querySelector('[data-score="c"]').disabled, true);
  assert.equal(sheet.querySelector('[data-sit-out="a"]').getAttribute('aria-pressed'), 'false');
  assert.equal(sheet.querySelector('[data-score="b"]').value, '25');
  sheet.querySelector('[data-sit-out="c"]').click();
  sheet.querySelector('[data-score="c"]').value = '4';
  sheet.querySelector('[data-save-game]').click();
  assert.deepEqual(grp.games[0].scores, { a: 0, b: 25, c: 4 });

  // An old game opens with nobody marked, and saves with every score as before.
  const old = t.normalizeGroup({ id: 'o', name: 'O', members: [], players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    games: [{ id: 'x', date: '2026-07-04', gameType: 'uno', scores: { a: 0, b: 42 } }] });
  t.state.groups = [old];
  t.gameSheet(old, old.games[0]);
  assert.ok(sheet.querySelectorAll('[data-sit-out]').every((b) => b.getAttribute('aria-pressed') === 'false'));
  sheet.querySelector('[data-save-game]').click();
  assert.deepEqual(old.games[0].scores, { a: 0, b: 42 });
});

// Three players, so a game can have one player sit out and still have two who played.
const trio = (scores, extra = {}) => ({ id: 'g1', name: 'G', gameType: 'uno', target: null,
  players: [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }, { id: 'p3', name: 'C' }],
  games: [{ id: 'x', date: '2026-12-01', gameType: 'uno', scores }], members: [], ...extra });
const xScores = (groups) => groups[0].games.find((g) => g.id === 'x').scores;
const settle = async (env) => { for (let i = 0; i < 3; i++) { await env.runTimers(); for (let j = 0; j < 5; j++) await tick(); } };

test('an unsynced edit from the old app, pushed by the new one, keeps the sat-out marks', async () => {
  // The server has C sitting out game x. The old app read that null as 0 into its cache and its base,
  // then the group was renamed offline, so the edit is still waiting to go up.
  const env = makeEnv();
  env.server.groups = [trio({ p1: 0, p2: 30, p3: null }, { version: 'v1' })];
  env.server.clock = 1;
  const oldCopy = trio({ p1: 0, p2: 30, p3: 0 }, { version: 'v1' });
  env.store['unotracker.v1'] = JSON.stringify({ version: 2, groups: [{ ...oldCopy, name: 'Renamed' }] });
  env.store['unodostres.base'] = JSON.stringify({ g1: oldCopy });
  env.store['unodostres.pending'] = '1';
  env.store['unodostres.owner'] = 'a@b.co';
  const t = await boot(env);
  assert.notEqual(env.server.lastBody.sitOut, true, 'the first push from a cache the new app has not rebuilt goes through the guard');
  assert.equal(env.server.groups[0].name, 'Renamed', 'the rename still lands');
  assert.equal(xScores(env.server.groups).p3, null, 'the server keeps C sitting out');
  assert.equal(xScores(t.state.groups).p3, null, 'the reply puts the null back in this device\'s copy');
  assert.equal(env.store['unodostres.sitoutCache'], '1', 'now rebuilt from the server copy');
  assert.equal(t.pending, false);

  // From here on, the marker goes up, and a null sent on purpose is kept.
  t.state.groups[0].games.find((g) => g.id === 'x').scores.p1 = null; t.save(); await settle(env);
  assert.equal(env.server.lastBody.sitOut, true);
  assert.deepEqual(xScores(env.server.groups), { p1: null, p2: 30, p3: null });
});

test('an edit made before the first pull lands goes through the guard', async () => {
  const env = makeEnv();
  env.server.groups = [trio({ p1: 0, p2: 30, p3: null }, { version: 'v1' })];
  env.server.clock = 1;
  const oldCopy = trio({ p1: 0, p2: 30, p3: 0 }, { version: 'v1' });
  env.store['unotracker.v1'] = JSON.stringify({ version: 2, groups: [oldCopy] });
  env.store['unodostres.base'] = JSON.stringify({ g1: oldCopy });
  env.store['unodostres.owner'] = 'a@b.co';
  const realFetch = env.ctx.fetch; let failGet = true;
  env.ctx.fetch = async (p, o) => (p === '/api/groups' && failGet && ((o && o.method) || 'GET') === 'GET' ? Promise.reject(new Error('offline')) : realFetch(p, o));
  const t = await boot(env);
  assert.equal(env.store['unodostres.sitoutCache'], undefined, 'the first pull never landed');
  t.state.groups[0].name = 'Renamed'; t.save();
  failGet = false; await settle(env);
  assert.notEqual(env.server.lastBody.sitOut, true);
  assert.equal(env.server.groups[0].name, 'Renamed');
  assert.equal(xScores(env.server.groups).p3, null);
});

test('a fully synced new client sends the marker', async () => {
  const env = makeEnv();
  env.server.groups = [trio({ p1: 0, p2: 30, p3: null })];
  const t = await boot(env);
  assert.equal(env.store['unodostres.sitoutCache'], '1', 'the first pull rebuilt the cache');
  assert.equal(xScores(t.state.groups).p3, null);
  // Unmarking C to a real 0 on purpose: the marker tells the server to take it as sent.
  xScores(t.state.groups).p3 = 0; t.save(); await settle(env);
  assert.equal(env.server.lastBody.sitOut, true);
  assert.equal(xScores(env.server.groups).p3, 0);
  // A reload keeps the flag.
  const env2 = makeEnv(); Object.assign(env2.store, env.store); env2.server.groups = env.server.groups;
  const t2 = await boot(env2);
  t2.state.groups[0].name = 'Again'; t2.save(); await settle(env2);
  assert.equal(env2.server.lastBody.sitOut, true);
});

test('signing out or switching accounts clears the flag, so the next account starts guarded', async () => {
  // Sign out.
  { const env = makeEnv(); env.server.groups = [trio({ p1: 0, p2: 30, p3: null })]; const t = await boot(env);
    assert.equal(env.store['unodostres.sitoutCache'], '1');
    t.signOutLocal();
    assert.equal(env.store['unodostres.sitoutCache'], undefined); }
  // Switch account: another account's edits, set aside earlier, come back and go up through the guard.
  { const env = makeEnv(); env.server.groups = [trio({ p1: 0, p2: 30, p3: null }, { version: 'v1' })]; env.server.clock = 1;
    const setAside = trio({ p1: 0, p2: 30, p3: 0 }, { name: 'From before', version: 'v1' });
    Object.assign(env.store, {
      'unodostres.sitoutCache': '1', 'unodostres.owner': 'a@b.co', 'unodostres.email': 'other@b.co',
      'unotracker.v1': JSON.stringify({ version: 2, groups: [] }),
      'unodostres.unsynced:other@b.co': JSON.stringify({ state: { version: 2, groups: [setAside] }, deletedIds: [] }),
    });
    env.ctx.fetch = ((f) => async (p, o) => p === '/api/auth/me' ? ({ ok: true, status: 200, json: async () => ({ email: 'other@b.co' }) }) : f(p, o))(env.ctx.fetch);
    vm.createContext(env.ctx); vm.runInContext(src, env.ctx); for (let i = 0; i < 10; i++) await tick();
    assert.notEqual(env.server.lastBody.sitOut, true, 'the restored copy is pushed without the marker');
    assert.equal(env.server.groups[0].name, 'From before');
    assert.equal(xScores(env.server.groups).p3, null); }
});

test('restoring a backup from the old app pushes through the guard', async () => {
  const env = makeEnv();
  env.server.groups = [trio({ p1: 0, p2: 30, p3: null })];
  const t = await boot(env);
  assert.equal(env.store['unodostres.sitoutCache'], '1');
  // The old app's export has 0 where the server has null.
  const backup = { version: 2, groups: [trio({ p1: 0, p2: 30, p3: 0 }, { name: 'Restored' })] };
  t.importBackup(backup);
  assert.equal(env.store['unodostres.sitoutCache'], undefined, 'the import clears the flag');
  await settle(env);
  assert.notEqual(env.server.lastBody.sitOut, true);
  assert.equal(env.server.groups[0].name, 'Restored');
  assert.equal(xScores(env.server.groups).p3, null, 'the sat-out mark survives the import');
  assert.equal(env.store['unodostres.sitoutCache'], '1', 'and the reply rebuilds the cache');
});

test('rivalry: compares only games both played, by the lower score, and agrees with the leaderboard', async () => {
  const env = makeEnv(); const t = await boot(env);
  const g = (id, day, scores) => ({ id, date: `2026-12-${day}`, gameType: 'uno', scores });
  const players = [{ id: 'a', name: 'Ann' }, { id: 'b', name: 'Bo' }, { id: 'c', name: 'Cy', since: '2026-12-03' }];
  const grp = t.normalizeGroup({ id: 'g', name: 'G', target: null, members: [], players, games: [
    g('1', '01', { a: 0, b: 30 }),            // before Cy joined
    g('2', '03', { a: 20, b: 25, c: 0 }),     // Cy wins it, Ann is ahead of Bo
    g('3', '04', { a: 10, b: null, c: 0 }),   // Bo sat out
    g('4', '05', { a: 15, b: 15, c: 0 }),     // Ann and Bo tie
    g('5', '06', { a: 40, b: 0, c: 12 }),
    g('6', '07', { a: 9, b: 0, c: 12 }),
  ] });
  const [a, b, c] = grp.players;
  const r = t.rivalry(grp, a, b);
  assert.deepEqual(r.games.map((x) => x.id), ['1', '2', '4', '5', '6'], 'the game Bo sat out is not compared');
  assert.deepEqual([r.a.ahead, r.b.ahead, r.ties, r.sat], [2, 2, 1, 1]);
  assert.deepEqual([r.a.points, r.b.points], [84, 70], 'no sit-out charge in the points');
  assert.deepEqual([r.a.best, r.b.best, r.a.longest, r.b.longest], [30, 40, 2, 2]);
  assert.deepEqual([r.run.id, r.run.n], ['b', 2]);
  assert.deepEqual([r.a.wins, r.b.wins], [1, 2], 'Cy won game 2, so Ann being ahead of Bo is not a game won');

  // Swapping the sides swaps the figures and nothing else.
  const s = t.rivalry(grp, b, a);
  assert.deepEqual([s.a, s.b, s.ties, s.run], [r.b, r.a, r.ties, r.run]);

  // Games before Cy joined are neither compared nor called sat out.
  const late = t.rivalry(grp, a, c);
  assert.deepEqual(late.games.map((x) => x.id), ['2', '3', '4', '5', '6']);
  assert.equal(late.sat, 0);

  // Two players only: ahead plus ties is the leaderboard's games won, and matches won is its count.
  const two = t.normalizeGroup({ ...grp, players: players.slice(0, 2), target: 40 });
  const v = t.rivalry(two, a, b);
  const won = Object.fromEntries(t.standings({ ...two, games: v.games }).map((x) => [x.id, x.wins]));
  assert.deepEqual([v.a.ahead + v.ties, v.b.ahead + v.ties], [won.a, won.b]);
  const m = t.matches(two);
  assert.ok(m.done.length >= 2);
  assert.equal(v.matches, m.done.length);
  assert.deepEqual([v.a.matches, v.b.matches], [m.matchWins.a || 0, m.matchWins.b || 0]);

  // A match a late player wasn't in doesn't count for a pair with them.
  const three = t.normalizeGroup({ ...grp, target: 45 });
  const done = t.matches(three).done;
  assert.equal(done[0].rows.some((x) => x.id === 'c'), false);
  assert.equal(t.rivalry(three, a, c).matches, done.filter((x) => x.rows.some((y) => y.id === 'c')).length);
  assert.ok(t.rivalry(three, a, b).matches > t.rivalry(three, a, c).matches);
});

test('rivalry page: reached from the board, any pair, and plain about few or no games together', async () => {
  const env = makeEnv(); const t = await boot(env);
  const g = (id, scores) => ({ id, date: '2026-12-01', gameType: 'uno', scores });
  const players = [{ id: 'a', name: 'Ann' }, { id: 'b', name: '<b>Bo</b>' }, { id: 'c', name: 'Cy' }, { id: 'd', name: 'Di', since: '2026-12-02' }];
  const grp = t.normalizeGroup({ id: 'g/1', name: 'G', target: null, members: [], players,
    games: [g('1', { a: 0, b: 30, c: null }), g('2', { a: 5, b: 0, c: null })] });
  t.state.groups = [grp];
  const show = (hash) => { env.ctx.location.hash = hash; t.render(); return t.app.innerHTML; };

  assert.match(show('#/g/g%2F1'), /data-go="#\/g\/g%2F1\/vs"/, 'the board links to it');
  assert.match(show('#/g/g%2F1'), /History · 2 games/, 'an id with an encoded slash still opens its group');
  // With no pair in the address, the top two who have played each other.
  assert.deepEqual(t.rivalPair(grp, null, null).map((p) => p.id), ['a', 'b']);
  let html = show('#/g/g%2F1/vs');
  assert.match(html, />Rivalry</);
  assert.match(html, /All square/);
  assert.doesNotMatch(html, /<b>Bo<\/b>/, 'names are escaped');
  assert.match(html, /<option value="a" selected>Ann</);
  assert.doesNotMatch(html, /came out ahead in the last/, 'one game is not a run');
  assert.doesNotMatch(html, /Matches won/, 'no matches without a game-over score');

  // The pair goes into the address, so a sync that reorders the board doesn't change who's shown.
  assert.equal(env.ctx.location.hash, t.rivalryHash('g/1', 'a', 'b'));
  t.state.groups = [t.normalizeGroup({ ...grp, games: [...grp.games, g('3', { a: 90, b: 95, c: 0 })] })];
  assert.deepEqual(t.board(t.state.groups[0]).rows.map((r) => r.id).slice(0, 2), ['d', 'c']);
  t.render({ scroll: false });
  assert.match(t.app.innerHTML, /<option value="a" selected>Ann<[\s\S]*<option value="b" selected>/);
  assert.match(t.app.innerHTML, /<option value="b" disabled>/, 'the other side cannot be picked twice');
  t.state.groups = [grp];

  html = show(t.rivalryHash('g/1', 'a', 'c'));
  assert.match(html, /Ann and Cy haven't played the same game yet/);
  assert.match(html, /2 games left out because one or both of them sat out/);
  assert.match(show(t.rivalryHash('g/1', 'a', 'd')), /starts with the next game they both play/);
  // A pair that's gone, or the same player twice, falls back rather than failing.
  for (const [x, y] of [['a', 'gone'], ['a', 'a']]) assert.deepEqual(t.rivalPair(grp, x, y).map((p) => p.id), ['a', 'b']);

  // Two players: names, not pickers. One game, and a long history that lists its newest ten.
  const two = t.normalizeGroup({ ...grp, id: 'g2', players: players.slice(0, 2), games: [g('1', { a: 0, b: 30 })] });
  t.state.groups = [two];
  html = show('#/g/g2/vs');
  assert.doesNotMatch(html, /<select/);
  assert.match(html, /Ann leads by 1</);
  assert.match(html, /From the one game they both played/);
  assert.doesNotMatch(html, /Games won in the group/);
  t.state.groups = [t.normalizeGroup({ ...two, games: Array.from({ length: 12 }, (_, i) => ({ ...g('n' + i, { a: 0, b: i + 1 }), at: i + 1 })) })];
  html = show('#/g/g2/vs');
  assert.equal((html.match(/class="game-row still"/g) || []).length, 10);
  assert.match(html, /Last 10 games together/);
  assert.match(html, /Ann came out ahead in the last 12\./);
  assert.ok(html.indexOf('>12</span>') < html.indexOf('>11</span>'), 'newest first');

  // No games: the board has nothing to link to, and the address still opens.
  t.state.groups = [{ ...two, games: [] }];
  assert.doesNotMatch(show('#/g/g2'), /\/vs/);
  assert.match(show('#/g/g2/vs'), /haven't played the same game yet/);
});
