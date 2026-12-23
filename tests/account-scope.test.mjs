import test from 'node:test';
import assert from 'node:assert/strict';
import { accountMatches, ACCOUNT_CHANGED } from '../api/_lib/account-scope.js';

test('the account precondition rejects a stale or malformed identity, never authenticates a request', () => {
  const req = value => ({ headers: value === undefined ? {} : { 'x-uno-account': value } });
  const user = 'fixture+cards@fixture.invalid';
  assert.equal(accountMatches(req(undefined), user), true, 'old cached app is compatible');
  assert.equal(accountMatches(req(encodeURIComponent(user)), user), true);
  for (const bad of ['first%40fixture.invalid', '%', '', null, ['one','two']]) {
    assert.equal(accountMatches(req(bad), user), false);
  }
  assert.equal(ACCOUNT_CHANGED.code, 'account_changed');
});

// Exercise real route handlers with a signed fixture cookie. No database URL is
// supplied, so reaching any DB work would fail rather than touching a service.
test('mismatched signed cookie stops group reads, writes and stale logout before side effects', async t => {
  const keys = ['AUTH_SECRET','DATABASE_URL','POSTGRES_URL','POSTGRES_PRISMA_URL'];
  const old = Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  t.after(()=>{for(const k of keys) if(old[k]===undefined) delete process.env[k]; else process.env[k]=old[k];});
  process.env.AUTH_SECRET = 'synthetic-local-verifier-only-1234567890';
  for(const k of keys.slice(1)) delete process.env[k];
  const {makeToken} = await import('../api/_lib/auth.js');
  const {default: groups} = await import('../api/groups.js');
  const {default: logout} = await import('../api/auth/logout.js');
  const cookie = 'uds_session='+await makeToken('second@fixture.invalid');
  for (const [handler,method] of [[groups,'GET'],[groups,'POST'],[logout,'POST']]) {
    const headers = {};
    const request = {method,headers:{cookie,'x-uno-account':encodeURIComponent('first@fixture.invalid')},
      on(){assert.fail('mismatch should not consume the body');}};
    const reply = {setHeader(key,value){headers[key.toLowerCase()]=value;},end(raw){this.data=JSON.parse(raw);}};
    await handler(request,reply);
    assert.equal(reply.statusCode,409);
    assert.equal(reply.data.code,'account_changed');
    assert.equal(headers['set-cookie'],undefined);
    assert.equal(headers['cache-control'],'no-store');
  }
});
