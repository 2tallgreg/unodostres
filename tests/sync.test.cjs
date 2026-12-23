// Drives app.js's sync code in a bare VM with a fake DOM and an in-memory server.
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path'), test = require('node:test');
const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\n  boot\(\);\n\}\)\(\);\s*$/, `
  globalThis.__t = { get state(){return state}, set state(v){state=v}, save, pushNow, pull, get pending(){return pending}, loadAccountData, matches, board, renderGroup, renderHome, normalizeGroup, mergeGroup, get app(){return app}, get online(){return online}, authErrorMessage, leaderIds, rankOf, gameLabel, mergeImport, withTyped, removedWithGames, MAX_PLAYERS, submitAuth };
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
