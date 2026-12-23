const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const path = require('node:path');
let playwright;
try { playwright = require('playwright'); } catch {}
const A = 'first@fixture.invalid', B = 'second@fixture.invalid';
const makeGroup = (id, name, ownerEmail, isOwner = true) => ({
  id, name, ownerEmail, isOwner, members: [], gameType: 'uno', target: 100,
  players: [{ id: 'p1', name: 'Orchid' }, { id: 'p2', name: 'Cedar' }, { id: 'p3', name: 'Maple' }],
  games: [], version: 'fixture-v1'
});
const clone = obj => JSON.parse(JSON.stringify(obj));
const bounded = (promise, label) => Promise.race([promise, new Promise((_,reject) => {
  const timer=setTimeout(()=>reject(new Error('Timed out: '+label)),8000); timer.unref();
})]);
async function fixture(t) {
  if (!playwright) {
    if (process.env.REQUIRE_BROWSER) assert.fail('Playwright required');
    t.skip('Install Playwright for browser coverage');
    return;
  }
  const groups = { [A]: [makeGroup('a-private','First private game', A)], [B]: [makeGroup('b-private','Second private game', B)] };
  groups[A].push(makeGroup('member','Shared game', 'host@fixture.invalid', false));
  const posts = [];
  const refused = [];
  const { accountMatches, ACCOUNT_CHANGED } = await import("../api/_lib/account-scope.js");
  const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const files = new Set(['index.html','app.js','styles.css','icon.svg','apple-touch-icon.png','icon-192.png','icon-512.png','manifest.webmanifest','sw.js']);
  const server = createServer(async (req,res) => {
    const url = new URL(req.url, 'http://localhost');
    const who = req.headers.cookie?.match(/fixture=(a|b)/)?.[1];
    const user = who === 'a' ? A : who === 'b' ? B : null;
    const send = (status,body) => { res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}); res.end(JSON.stringify(body)); };
    if (url.pathname === '/api/auth/login') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const { email } = JSON.parse(raw);
      if (![A,B].includes(email)) return send(401,{ error:'Synthetic login only' });
      res.setHeader('Set-Cookie','fixture='+(email===A?'a':'b')+'; HttpOnly; SameSite=Strict; Path=/');
      return send(200,{email});
    }
    if (url.pathname === '/api/auth/logout') {
      if (user && !accountMatches(req,user)) return send(409,ACCOUNT_CHANGED);
      res.setHeader('Set-Cookie','fixture=; Max-Age=0; HttpOnly; Path=/');
      return send(200,{ok:true});
    }
    if (url.pathname === '/api/auth/me') return user ? send(200,{email:user}) : send(401,{error:'Not signed in'});
    if (url.pathname === '/api/groups' && user) {
      if (!accountMatches(req,user)) {
        refused.push({ user, expected:req.headers['x-uno-account'], method:req.method });
        return send(409,ACCOUNT_CHANGED);
      }
      if (req.method === 'POST') {
        let raw=''; for await (const chunk of req) raw+=chunk;
        const body=JSON.parse(raw);
        posts.push({ user, body });
        // Model existing permissions: unknown group ids can be created, inaccessible known groups
        // are skipped. No real account, invitation, database or provider is involved.
        for (const g of body.groups) {
          const index=groups[user].findIndex(x=>x.id===g.id);
          if (index>=0) groups[user][index]=clone(g);
          else if (!Object.values(groups).flat().some(x=>x.id===g.id))
            groups[user].push({...clone(g),ownerEmail:user,isOwner:true,version:'fixture-v2'});
        }
        groups[user]=groups[user].filter(x=>!body.deletedIds.includes(x.id));
        return send(200,{groups:groups[user],conflicts:[]});
      }
      return send(200,{groups:clone(groups[user])});
    }
    if (url.pathname.startsWith('/api/')) return send(401,{error:'Not signed in'});
    const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
    if (!files.has(file)) {res.writeHead(404);return res.end();}
    res.writeHead(200,{'Content-Type':mime[path.extname(file)],'Cache-Control':'no-store'});
    res.end(readFileSync(path.join(__dirname,'..',file)));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  let browser;
  t.after(async()=>{await browser?.close(); server.closeAllConnections(); await new Promise(r=>server.close(r));});
  try { browser=await playwright[process.env.BROWSER || 'chromium'].launch(); }
  catch (err) {
    if (process.env.REQUIRE_BROWSER) throw err;
    t.skip('Browser not available'); return;
  }
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,serviceWorkers:'block',reducedMotion:'reduce'});
  context.setDefaultTimeout(8000);
  return {origin,context,groups,posts,refused};
}
async function login(page,user) {
  await page.locator('[data-email]').fill(user);
  await page.locator('[data-password]').fill('SyntheticFixturePassword');
  await page.locator('[data-password]').press('Enter');
  await page.locator('[data-action="new-group"]').waitFor();
}
async function logout(page) {
  await page.locator('[data-action="menu-home"]').tap();
  await page.locator('[data-mi="logout"]').tap();
  await page.getByRole('button',{name:'Log out',exact:true}).tap();
  await page.locator('[data-email]').waitFor();
}
for (const delayed of [false,true]) test('account-switch closes stale score sheet' + (delayed ? ' even if storage events were delayed' : ''),async t=>{
  const f=await fixture(t); if(!f) return;
  const first=await f.context.newPage();
  if (delayed) await first.addInitScript(() => window.addEventListener('storage',e=>e.stopImmediatePropagation(),true));
  await first.goto(f.origin); await login(first,A);
  const other=await f.context.newPage(); await other.goto(f.origin); await other.locator('[data-action="new-group"]').waitFor();
  await first.getByText('First private game',{exact:true}).tap();
  await first.locator('[data-action="add-game"]').tap();
  await first.getByRole('spinbutton',{name:'Cedar score'}).fill('35');
  await logout(other);
  assert.equal(await other.locator('.group-row').count(),0,'a signed-out tab does not show either account');
  await login(other,B);
  await other.getByText('Second private game',{exact:true}).waitFor();
  // Background or suspended browser delivery must not preserve a stale account's visible sheet.
  // If the old sheet is still there, attempt exactly the click a player would make on resuming.
  if (await first.locator('[data-save-game]').isVisible()) await first.locator('[data-save-game]').tap();
  await first.waitForTimeout(1100); // debounced sync
  assert.equal(await first.getByText('First private game',{exact:true}).count(),0);
  assert.equal(await first.locator('[data-score]').count(),0);
  await first.getByRole('heading',{name:'Account changed'}).waitFor();
  assert.equal(f.posts.filter(p=>p.user===B && p.body.groups.some(g=>g.name==='First private game')).length,0);
  assert.equal(await other.evaluate(()=>JSON.parse(localStorage.getItem('unotracker.v1')).groups.some(g=>g.name==='First private game')),false);
  await first.reload();
  await first.getByText('Second private game',{exact:true}).waitFor();
});


test('a changed cookie before a queued write is stopped at the server and A data stays with A',async t=>{
  const f=await fixture(t); if(!f) return;
  const p=await f.context.newPage(); await p.goto(f.origin); await login(p,A);
  await p.getByText('First private game',{exact:true}).tap();
  await p.locator('[data-action="add-game"]').tap();
  await p.getByRole('spinbutton',{name:'Cedar score'}).fill('35');
  await p.locator('[data-save-game]').tap();
  // Models the interval between another tab’s signed-in cookie and the
  // corresponding storage event; the original tab’s local guard still passes.
  await f.context.addCookies([{name:'fixture',value:'b',url:f.origin,httpOnly:true}]);
  await p.getByRole('heading',{name:'Account changed'}).waitFor();
  assert.equal(f.refused.some(x=>x.user===B && x.method==='POST' && decodeURIComponent(x.expected)===A),true);
  assert.equal(f.posts.length,0);
  await p.reload();
  await p.getByText('Second private game',{exact:true}).waitFor();
  assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('unotracker.v1')).groups.some(g=>g.id==='a-private')),false);
  await logout(p); await login(p,A);
  await p.getByText('First private game',{exact:true}).tap();
  await p.getByText('History · 1 game',{exact:true}).waitFor();
  assert.equal(f.groups[A][0].games.length,1);
  assert.equal(f.groups[A][0].games[0].scores.p2,35);
  assert.equal(f.groups[B][0].games.length,0);
});

test('an offline edit saved in another tab survives logout and account changes',async t=>{
  const f=await fixture(t); if(!f) return;
  const first=await f.context.newPage(); await first.goto(f.origin); await login(first,A);
  const other=await f.context.newPage(); await other.goto(f.origin); await other.locator('[data-action="new-group"]').waitFor();
  await first.route('**/api/groups', route=>route.abort());
  await first.getByText('First private game',{exact:true}).tap();
  await first.locator('[data-action="add-game"]').tap();
  await first.getByRole('spinbutton',{name:'Maple score'}).fill('42');
  await first.locator('[data-save-game]').tap();
  await first.getByText('History · 1 game',{exact:true}).waitFor();
  await first.locator('#net-banner').waitFor();
  await logout(other); await login(other,B);
  await other.getByText('Second private game',{exact:true}).waitFor();
  assert.equal(await other.evaluate(()=>JSON.parse(localStorage.getItem('unotracker.v1')).groups.some(g=>g.id==='a-private')),false);
  await logout(other); await login(other,A);
  await other.getByText('First private game',{exact:true}).tap();
  await other.getByText('History · 1 game',{exact:true}).waitFor();
  assert.equal(f.groups[A][0].games[0].scores.p3,42);
  assert.equal(f.groups[B][0].games.length,0);
});

test('phone scoring submits once, keyboard edits can be cancelled, and a member sees shared history',async t=>{
  const f=await fixture(t); if(!f) return;
  const p=await f.context.newPage(); await p.goto(f.origin); await login(p,A);
  await p.locator('[data-go="#/g/member"]').tap();
  await p.locator('[data-action="add-game"]').tap();
  await p.getByRole('spinbutton',{name:'Cedar score'}).fill('27');
  await p.getByRole('button',{name:'Maple sat out this game'}).tap();
  const save = p.locator('[data-save-game]');
  await save.scrollIntoViewIfNeeded();
  const box = await save.boundingBox();
  await p.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await p.getByText('History · 1 game',{exact:true}).waitFor();
  await p.waitForTimeout(1100);
  assert.equal(f.groups[A].find(g=>g.id==='member').games.length,1);
  assert.deepEqual(f.groups[A].find(g=>g.id==='member').games[0].scores,{p1:0,p2:27,p3:null});
  const row=p.locator('[data-edit-game]').first();
  await row.press('Enter');
  await p.getByRole('spinbutton',{name:'Cedar score'}).fill('99');
  await p.keyboard.press('Escape');
  await p.reload();
  await p.locator('[data-edit-game]').waitFor();
  assert.equal(f.groups[A].find(g=>g.id==='member').games[0].scores.p2,27);
  await p.locator('[data-action="menu-group"]').tap();
  await p.getByText('Leave group',{exact:false}).waitFor();
  assert.equal(await p.getByText('Delete group',{exact:false}).count(),0);
});

test('an A response that arrives after logout and B login cannot repaint or overwrite B',async t=>{
  const f=await fixture(t); if(!f) return;
  const first=await f.context.newPage(); await first.goto(f.origin); await login(first,A);
  const other=await f.context.newPage(); await other.goto(f.origin); await other.locator('[data-action="new-group"]').waitFor();
  let started, release, completed;
  const waiting=new Promise(r=>{started=r}), hold=new Promise(r=>{release=r}), finished=new Promise(r=>{completed=r});
  t.after(()=>release());
  await first.route('**/api/groups',async route=>{
    const reply=await route.fetch();
    started();
    await hold;
    await route.fulfill({response:reply});
    completed();
  });
  await first.bringToFront();
  await first.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await bounded(waiting, 'held A response');
  await logout(other); await login(other,B);
  release();
  await bounded(finished, 'released A response');
  await first.getByRole('heading',{name:'Account changed'}).waitFor();
  assert.equal(await first.getByText('First private game',{exact:true}).count(),0);
  assert.equal(await other.evaluate(()=>JSON.parse(localStorage.getItem('unotracker.v1')).groups.some(g=>g.id==='a-private')),false);
});

test('legacy known-account cache cannot be mistaken for unclaimed guest scores',async t=>{
  const f=await fixture(t); if(!f) return;
  const p=await f.context.newPage();
  const legacy=makeGroup('local-legacy','First legacy private game',A);
  legacy.games=[{id:'legacy-round',date:'2027-01-01',gameType:'uno',scores:{p1:0,p2:15,p3:22}}];
  await f.context.addCookies([{name:'fixture',value:'b',url:f.origin,httpOnly:true}]);
  await p.addInitScript(({email,group})=>{
    if(sessionStorage.getItem('legacy-seeded')) return;
    sessionStorage.setItem('legacy-seeded','1');
    localStorage.setItem('unodostres.email',email);
    localStorage.setItem('unodostres.pending','1');
    localStorage.setItem('unotracker.v1',JSON.stringify({version:2,groups:[group]}));
  },{email:A,group:legacy});
  await p.goto(f.origin);
  await p.getByText('Second private game',{exact:true}).waitFor();
  assert.equal(f.posts.some(x=>x.user===B && x.body.groups.some(g=>g.id==='local-legacy')),false);
  await logout(p); await login(p,A);
  await p.getByText('First legacy private game',{exact:true}).waitFor();
  assert.equal(f.groups[A].find(g=>g.id==='local-legacy').games[0].scores.p2,15);
});


test('an unclaimed old local tally is still migrated into the first signed-in empty account',async t=>{
  const f=await fixture(t); if(!f) return;
  f.groups[A]=[];
  const legacy=makeGroup('unclaimed','Unclaimed fixture game',A);
  delete legacy.ownerEmail; delete legacy.isOwner; delete legacy.version;
  const p=await f.context.newPage();
  await p.addInitScript(group=>{
    if(sessionStorage.getItem('legacy-seeded')) return;
    sessionStorage.setItem('legacy-seeded','1');
    localStorage.setItem('unotracker.v1',JSON.stringify({version:2,groups:[group]}));
  },legacy);
  await p.goto(f.origin);
  await login(p,A);
  await p.getByText('Unclaimed fixture game',{exact:true}).waitFor();
  assert.equal(f.groups[A][0].id,'unclaimed');
  assert.equal(f.groups[A][0].ownerEmail,A);
  assert.equal(f.groups[B].length,1);
});

test('rivalry page opens from the board, swaps players, and Back returns to the group',async t=>{
  const f=await fixture(t); if(!f) return;
  const g=f.groups[A][0];
  g.games=[['r1',{p1:0,p2:30,p3:12}],['r2',{p1:22,p2:0,p3:5}],['r3',{p1:0,p2:8,p3:null}]].map(([id,scores],i)=>({id,date:'2026-12-0'+(i+1),gameType:'uno',scores}));
  const p=await f.context.newPage(); await p.goto(f.origin); await login(p,A);
  await p.getByText('First private game',{exact:true}).tap();
  await p.locator('.rivalry-link').tap();
  await p.getByRole('heading',{name:'Rivalry',exact:true}).waitFor();
  const first=p.getByRole('combobox',{name:'First player'}), second=p.getByRole('combobox',{name:'Second player'});
  await first.selectOption('p1'); await second.selectOption('p3');
  await p.getByText('From the 2 games they both played.',{exact:false}).waitFor();
  assert.equal(await second.evaluate(el=>el===document.activeElement),true,'focus stays on the picker');
  // Picking the player on the other side swaps the two.
  await first.selectOption('p3');
  assert.deepEqual([await first.inputValue(),await second.inputValue()],['p3','p1']);
  for (const width of [320,390]) {
    await p.setViewportSize({width,height:700});
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no sideways scroll at '+width);
  }
  await p.goBack();
  await p.getByText('History · 3 games',{exact:true}).waitFor();
  assert.equal(f.posts.length,0,'looking at a rivalry saves nothing');
});
