import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source = readFileSync(new URL('../sw.js',import.meta.url),'utf8');
const base='https://fixture.invalid/';
function fixture() {
  const listeners={}, deleted=[], puts=[];
  const files=new Map([[base+'index.html',new Response('local page')]]);
  const cache={match:async key=>files.get(key)?.clone(),put:async(key)=>puts.push(key)};
  const self={registration:{scope:base}, location:new URL(base),clients:{claim:async()=>{}},
    addEventListener(name,listener){listeners[name]=listener;}};
  runInNewContext(source,{URL,self,setTimeout(){},caches:{
    keys:async()=>['other-app-v1','uno-tracker-v5','uno-tracker-v6','uno-tracker-vault'],
    delete:async(key)=>deleted.push(key),open:async key=>{assert.equal(key,'uno-tracker-v6');return cache;}
  },fetch:async()=>{throw Error('offline')}});
  return {deleted,puts,async activate(){let p;listeners.activate({waitUntil(q){p=q;}});await p;},
    req(path,mode){let result;listeners.fetch({request:{url:new URL(path,base).href,method:'GET',mode},
      respondWith(p){result=p;},waitUntil(){}});return result;}};
}
test('activating removes only earlier Uno Tracker cache versions',async()=>{
 const w=fixture();await w.activate();assert.deepEqual(w.deleted,['uno-tracker-v5']);
});
test('offline known navigation gets local shell; missing scripts never receive HTML',async()=>{
 const w=fixture();assert.equal(await (await w.req('/?from=home','navigate')).text(),'local page');
 await assert.rejects(w.req('/app.js','cors'),/offline/);
 assert.equal(w.req('/api/groups','cors'),undefined);assert.equal(w.req('/other-tool','navigate'),undefined);
 assert.deepEqual(w.puts,[]);
});
