// Drives app.js's sync code in a bare VM with a fake DOM and an in-memory server.
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path'), test = require('node:test');
const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\n  boot\(\);\n\}\)\(\);\s*$/, `
  globalThis.__t = { get state(){return state}, set state(v){state=v}, save, pushNow, pull, get pending(){return pending}, loadAccountData, matches, board, renderGroup, renderHome, normalizeGroup, mergeGroup, get app(){return app}, get online(){return online}, authErrorMessage, leaderIds, rankOf, gameLabel, mergeImport, withTyped, removedWithGames, MAX_PLAYERS, submitAuth, standings, gameSheet };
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
        // Like api/groups.js: a group pushed from an older version is a conflict, not an overwrite.
        const conflicts = [];
        const strip = ({ version, ownerEmail, isOwner, ...rest }) => rest;
        for (const g of body.groups) {
          const i = server.groups.findIndex(x => x.id === g.id);
          if (i < 0) { server.groups.push({ ...strip(g), version: 'v' + (++server.clock || (server.clock = 1)) }); continue; }
          const stored = server.groups[i];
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
test('a player who sat out a game is not its winner and adds nothing to totals, ties or crowns', async () => {
  const env = makeEnv(); const t = await boot(env);
  const players = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
  const g = (id, scores, date = '2026-12-01') => ({ id, date, gameType: 'uno', scores });
  const grp = t.normalizeGroup({ id: 'g', name: 'G', target: null, members: [], players,
    games: [g('1', { a: 0, b: 30, c: null }), g('2', { a: 20, b: 0, c: 10 }), g('3', { a: 5, b: 0, c: 40 })] });
  assert.equal(grp.games[0].scores.c, null, 'normalizing keeps the sat-out mark');

  const rows = t.standings(grp);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.deepEqual([by.a.total, by.b.total, by.c.total], [25, 30, 50]);
  assert.deepEqual([by.a.wins, by.b.wins, by.c.wins], [1, 2, 0], 'C, who sat out game 1, did not win it at 0');
  assert.deepEqual([by.a.played, by.b.played, by.c.played], [3, 3, 2]);
  assert.deepEqual([by.a.sat, by.b.sat, by.c.sat], [0, 0, 1]);

  // Entered as 0 instead, C would have tied A for game 1 and shared the crown.
  const asZero = t.normalizeGroup({ ...grp, games: [g('1', { a: 0, b: 30, c: 0 }), ...grp.games.slice(1)] });
  assert.equal(t.standings(asZero).find((r) => r.id === 'c').wins, 1, 'the old way: a 0 counts as a win');

  // History shows "sat out", with no winner highlight, and so does the screen-reader label.
  t.state.groups = [grp]; t.renderGroup(grp);
  assert.match(t.app.innerHTML, /<span class="sat-out">C <span class="pts">sat out<\/span><\/span>/);
  assert.doesNotMatch(t.app.innerHTML, /class="winner">C /);
  assert.match(t.gameLabel(grp, grp.games[0]), /: A 0, B 30, C sat out$/);
  assert.match(t.app.innerHTML, /0 games won · sat out 1/);
  t.renderHome();
  assert.match(t.app.innerHTML, /A leads · 25/);

  // A game everyone but one sat out has no winner.
  const lone = t.normalizeGroup({ ...grp, games: [g('1', { a: 7, b: null, c: null })] });
  assert.equal(t.standings(lone).find((r) => r.id === 'a').wins, 1);
  const none = t.normalizeGroup({ ...grp, games: [g('1', { a: null, b: null, c: null })] });
  assert.deepEqual(t.standings(none).map((r) => r.wins), [0, 0, 0]);

  // Removing a player who only ever sat out has no scores to warn about.
  const onlyOut = t.normalizeGroup({ ...grp, games: [g('1', { a: 0, b: 30, c: null })] });
  assert.deepEqual(t.removedWithGames(onlyOut, onlyOut.players.filter((p) => p.id !== 'c')), []);

  // Old games, with everyone scored, read exactly as before: a missing score is still 0.
  const legacy = t.normalizeGroup({ id: 'old', name: 'Old', members: [], players: players.slice(0, 2),
    games: [g('1', { a: 10 }), g('2', { a: 0, b: 15 })] });
  assert.deepEqual(legacy.games[0].scores, { a: 10, b: 0 });
  assert.deepEqual(t.standings(legacy).map((r) => [r.id, r.total, r.wins, r.sat]), [['a', 10, 1, 0], ['b', 15, 1, 0]]);
});

test('in a match, a sat-out game adds nothing to the game-over score and the player who sat out cannot win it', async () => {
  const env = makeEnv(); const t = await boot(env);
  const players = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
  const g = (id, date, scores) => ({ id, date, gameType: 'uno', scores });
  // C sits out game 2. Game 3 takes B to 100 and ends match 1: A 60, B 100, C 30.
  const grp = t.normalizeGroup({ id: 'g', name: 'G', target: 100, members: [], players, games: [
    g('1', '2026-12-01', { a: 30, b: 40, c: 0 }),
    g('2', '2026-12-02', { a: 0, b: 50, c: null }),
    g('3', '2026-12-03', { a: 30, b: 10, c: 30 }),
    g('4', '2026-12-04', { a: 5, b: 0, c: 10 }),
  ] });
  let m = t.matches(grp);
  assert.equal(m.done.length, 1);
  assert.deepEqual(m.done[0].games.map((x) => x.id), ['1', '2', '3']);
  assert.deepEqual(m.done[0].winners, ['a'], 'C has the lowest total only because C sat out a game');
  assert.deepEqual(m.done[0].rows.map((r) => [r.id, r.total, !!r.behind]), [['a', 60, false], ['b', 100, false], ['c', 30, true]]);
  assert.deepEqual(m.done[0].rows.map((_, i) => t.rankOf(m.done[0].rows, i)), [1, 2, 3]);
  assert.deepEqual(m.matchWins, { a: 1 });
  assert.deepEqual(m.current.rows.map((r) => r.id), ['b', 'a', 'c'], 'C plays match 2 as usual');
  assert.ok(m.current.rows.every((r) => !r.behind));

  // A sat-out game never counts toward the game-over score. Entered as 0, C would have won match 1.
  const asZero = t.normalizeGroup({ ...grp, games: grp.games.map((x) => (x.id === '2' ? { ...x, scores: { ...x.scores, c: 0 } } : x)) });
  assert.deepEqual(t.matches(asZero).done[0].winners, ['c'], 'the old way: the 0 wins the match');

  // The game that ends a match can be one a player sat out: B reaches 61 in game 2, which C
  // sat out, so C (at 0) can't win match 1.
  const near = t.normalizeGroup({ ...grp, target: 61, games: grp.games.slice(0, 2) });
  assert.equal(t.matches(near).done.length, 1, 'B (90) ends it');
  assert.deepEqual(t.matches(near).done[0].winners, ['a']);

  // In the match in play, the crown goes to the lowest total among those who played every game.
  const live = t.normalizeGroup({ ...grp, games: grp.games.slice(0, 2) });
  let bd = t.board(live);
  assert.equal(bd.ended, null);
  assert.deepEqual(t.leaderIds(bd.rows), ['a']);
  t.state.groups = [live]; t.renderGroup(live);
  assert.match(t.app.innerHTML, /C sat out a game of this match, so can't win it/);
  assert.match(t.app.innerHTML, /sat out 1 this match/);
  assert.equal((t.app.innerHTML.match(/class="crown"/g) || []).length, 1);
  // The note names the player closest to the score by total, not by row order.
  assert.match(t.app.innerHTML, /B is 10 away/);
  t.renderHome();
  assert.match(t.app.innerHTML, /A leads match 1 · 30/);

  // When everyone sat out the same number of games, everyone can win, lowest total first.
  const even = t.normalizeGroup({ ...grp, games: [g('1', '2026-12-01', { a: null, b: 40, c: 0 }), g('2', '2026-12-02', { a: 20, b: null, c: 70 }), g('3', '2026-12-03', { a: 90, b: 70, c: null })] });
  assert.deepEqual(t.matches(even).done[0].winners, ['c']);

  // Sitting out the first game of a match keeps the player in that match's roster.
  const first = t.normalizeGroup({ ...grp, games: [g('1', '2026-12-01', { a: 30, b: 40, c: null })] });
  assert.deepEqual(t.matches(first).current.rows.map((r) => r.id).sort(), ['a', 'b', 'c']);
  assert.deepEqual(t.matches(first).current.waiting, []);

  // A late joiner is still told apart from someone who sat out: C, added on 12-02, has no
  // score in game 1 at all, and isn't counted as having sat it out.
  const late = t.normalizeGroup({ ...grp, players: [players[0], players[1], { id: 'c', name: 'C', since: '2026-12-02' }],
    games: [g('1', '2026-12-01', { a: 30, b: 40 }), g('2', '2026-12-02', { a: 0, b: 50, c: null })] });
  assert.equal(late.games[0].scores.c, 0, 'a missing score is filled in as 0, as before');
  assert.deepEqual(t.standings(late).map((r) => [r.id, r.sat, r.played]).sort(), [['a', 0, 2], ['b', 0, 2], ['c', 1, 0]]);
});

test('a sat-out mark survives sync, a two-device merge and a backup', async () => {
  const sat = (scores) => ({ id: 's', date: '2026-12-01', gameType: 'uno', at: 5000, scores });
  // Pushed and pulled back unchanged.
  { const env = makeEnv(); env.server.groups = [group([game('x')])]; const t = await boot(env);
    t.state.groups[0].games.push(sat({ p1: 12, p2: null })); t.save(); await t.pushNow(); for (let i = 0; i < 5; i++) await tick();
    assert.equal(env.server.groups[0].games.find((x) => x.id === 's').scores.p2, null, 'the server copy keeps null');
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
