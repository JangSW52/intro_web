import test from 'node:test';
import assert from 'node:assert/strict';
import {AdminAuth, login, authenticated, logout, sessionToken, passwordVersion} from './auth.mjs';
import {handle} from './admin.mjs';

function mockEnv(password='a-long-test-password') {
  const store = new Map();
  const storage = {
    async get(k) { return store.get(k); },
    async put(k,v) { store.set(k,v); },
    async delete(k) { store.delete(k); },
    async transaction(fn) { return fn(this); }
  };
  const durable = new AdminAuth({storage});
  const assetCalls = [];
  const env = {
    ADMIN_PASSWORD:password,
    SESSION_SECRET:'test-only-session-key-material-at-least-32-bytes',
    ADMIN_AUTH:{idFromName:()=>({}),get:()=>({fetch:(url, init)=>durable.fetch(new Request(url, init))})},
    ASSETS:{fetch:async r=>{assetCalls.push(new URL(r.url).pathname);return new Response('ASSET '+new URL(r.url).pathname,{headers:{'Cache-Control':'public,max-age=100000'}});}}
  };
  return {env,store,assetCalls};
}
const req=(path='/admin/',opts={})=>new Request('https://www.jangsw.com'+path,opts);
const post=(path, body, headers={})=>req(path,{method:'POST',headers:{Origin:'https://www.jangsw.com','Content-Type':'application/json','X-Admin-Request':'1',...headers},body:JSON.stringify(body)});
async function signIn(env,password=env.ADMIN_PASSWORD){return handle(post('/admin/api/login',{password}),env,()=>{throw Error('GitHub must not be called');});}
function sessionFrom(response){return response.headers.get('Set-Cookie')?.split(';')[0];}

// All tests use isolated Durable Object state; no real Cloudflare secrets or GitHub credentials.
test('valid password logs in, returns opaque 24-hour secure cookie, serves editor',async()=>{
  const {env,assetCalls}=mockEnv();
  const before=await handle(req(),env);
  assert.equal(before.status,200);
  assert.equal(await before.text(),'ASSET /login.html');
  assert.equal(before.headers.get('Cache-Control'),'no-store');
  const loginResponse=await signIn(env);
  assert.equal(loginResponse.status,200);
  assert.deepEqual(await loginResponse.json(),{ok:true});
  const setCookie=loginResponse.headers.get('Set-Cookie');
  for(const flag of ['Path=/admin','HttpOnly','Secure','SameSite=Strict','Max-Age=86400'])assert.match(setCookie,new RegExp(flag));
  assert.doesNotMatch(JSON.stringify(Object.fromEntries(loginResponse.headers)),new RegExp(env.ADMIN_PASSWORD));
  assert.ok(sessionFrom(loginResponse));
  const authenticatedRequest=req('/',{headers:{Cookie:sessionFrom(loginResponse)}});
  assert.equal(sessionToken(authenticatedRequest),sessionFrom(loginResponse).split('=')[1]);
  assert.equal((await handle(req('/admin/',{headers:{Cookie:sessionFrom(loginResponse)}}),env)).status,200);
  assert.equal(assetCalls.at(-1),'/index.html');
  assert.equal((await handle(req('/admin/admin.js',{headers:{Cookie:sessionFrom(loginResponse)}}),env)).status,200);
});
test('incorrect password rejects without issuing a cookie',async()=>{
  const {env}=mockEnv();
  const response=await signIn(env,'nope');
  assert.equal(response.status,401);
  assert.equal(response.headers.get('Set-Cookie'),null);
  assert.doesNotMatch(await response.text(),/a-long-test-password/);
});
test('missing configuration denies login and content, even with an otherwise valid cookie',async()=>{
  const {env}=mockEnv();
  const good=await signIn(env);
  for(const name of ['ADMIN_PASSWORD','SESSION_SECRET','ADMIN_AUTH']){
    const broken={...env};delete broken[name];
    assert.equal((await signIn(broken)).status,503);
    assert.equal((await handle(req('/admin/',{headers:{Cookie:sessionFrom(good)}}),broken)).status,503);
  }
});
test('five unsuccessful attempts lock the account for fifteen minutes globally',async()=>{
  const {env}=mockEnv();
  const original=Date.now; let clock=1_800_000_000_000;Date.now=()=>clock;
  try {
    for(let i=0;i<4;i++) assert.equal((await signIn(env,'bad')).status,401);
    const fifth=await signIn(env,'bad');
    assert.equal(fifth.status,429);
    assert.equal(Number(fifth.headers.get('Retry-After')),900);
    assert.equal((await signIn(env)).status,429);
    clock+=14*60*1000;
    const delayed=await signIn(env);
    assert.equal(delayed.status,429);
    assert.ok(Number(delayed.headers.get('Retry-After'))<=60);
    clock+=61*1000;
    assert.equal((await signIn(env)).status,200);
  }finally{Date.now=original;}
});
test('forged and malformed sessions are rejected; expired sessions are removed',async()=>{
  const {env,store}=mockEnv();
  const original=Date.now;let clock=1_800_000_000_000;Date.now=()=>clock;
  try{
    const signed=await signIn(env);
    const cookie=sessionFrom(signed);
    assert.equal(await authenticated(req('/admin/api/list',{headers:{Cookie:cookie}}),env),true);
    const forged=cookie.slice(0,-1)+(cookie.at(-1)==='a'?'b':'a');
    assert.equal(await authenticated(req('/admin/api/list',{headers:{Cookie:forged}}),env),false);
    assert.equal(await authenticated(req('/admin/api/list',{headers:{Cookie:cookie+'; '+cookie}}),env),false);
    clock+=86400*1000+1;
    assert.equal(await authenticated(req('/admin/api/list',{headers:{Cookie:cookie}}),env),false);
    assert.equal([...store.keys()].filter(k=>k.startsWith('session:')).length,0);
  }finally{Date.now=original;}
});
test('logout clears cookie and invalidates server-side session immediately',async()=>{
  const {env}=mockEnv();
  const signed=await signIn(env);const cookie=sessionFrom(signed);
  const out=await handle(post('/admin/api/logout',{}, {Cookie:cookie}),env);
  assert.equal(out.status,200);
  assert.match(out.headers.get('Set-Cookie'),/Max-Age=0/);
  assert.equal(await authenticated(req('/admin/',{headers:{Cookie:cookie}}),env),false);
});
test('password or session secret rotation invalidates existing sessions',async()=>{
  const {env}=mockEnv();const signed=await signIn(env);const cookie=sessionFrom(signed);
  assert.equal(await authenticated(req('/admin/',{headers:{Cookie:cookie}}),env),true);
  const before=await passwordVersion(env);
  const changed={...env,ADMIN_PASSWORD:'replacement-password'};
  assert.notEqual(await passwordVersion(changed),before);
  assert.equal(await authenticated(req('/admin/',{headers:{Cookie:cookie}}),changed),false);
  assert.equal(await authenticated(req('/admin/',{headers:{Cookie:cookie}}),env),false);
});
test('all content API calls require a session before a GitHub request',async()=>{
  const {env}=mockEnv();let upstream=0;
  const fetcher=async()=>{upstream++;throw Error('Unexpected GitHub fetch');};
  for(const route of ['/admin/api/list','/admin/api/file?kind=cv&name=ko.md']){
    assert.equal((await handle(req(route),env,fetcher)).status,401);
  }
  assert.equal((await handle(post('/admin/api/change',{action:'delete'}),env,fetcher)).status,401);
  assert.equal((await handle(req('/admin/admin.js'),env,fetcher)).status,401);
  assert.equal(upstream,0);
});
test('Origin, JSON content type and CSRF header enforced for login, logout, and change',async()=>{
  const {env}=mockEnv();
  assert.equal((await handle(post('/admin/api/login',{password:env.ADMIN_PASSWORD},{Origin:'https://evil.test'}),env)).status,403);
  assert.equal((await handle(post('/admin/api/login',{password:env.ADMIN_PASSWORD},{'X-Admin-Request':'0'}),env)).status,403);
  const signed=await signIn(env);const cookie=sessionFrom(signed);
  for(const route of ['/admin/api/change','/admin/api/logout']){
    assert.equal((await handle(post(route,{}, {Cookie:cookie,Origin:'https://evil.test'}),env)).status,403);
  }
  assert.equal((await handle(req('/admin/api/login'),env)).status,405);
  assert.equal((await handle(post('/admin/api/change',{}, {Cookie:cookie,'Content-Type':'text/plain'}),env)).status,403);
});
test('only HTTPS and the exact www host /admin routes are available',async()=>{
  const {env}=mockEnv();
  for(const url of ['https://evil.test/admin/','http://www.jangsw.com/admin/','https://www.jangsw.com/','https://www.jangsw.com/adminx','https://www.jangsw.com:444/admin/']){
    assert.equal((await handle(new Request(url),env)).status,404,url);
  }
  assert.equal((await handle(req('/admin'),env)).status,308);
  assert.equal((await handle(req('/admin/login.js'),env)).status,200);
  assert.equal((await handle(req('/admin/admin.css'),env)).status,200);
});
