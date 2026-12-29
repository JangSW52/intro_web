import test from 'node:test';
import assert from 'node:assert/strict';
import { authorize, handle, validName, contentPath, validateContent, readIndex, changeIndex, mutate, list } from './admin.mjs';
const revision='a'.repeat(40), next='b'.repeat(40);
const post='---\ntitle: 새 글\ndate: 2026-12-29\n---\n\n내용\n';
const env={ACCESS_ISSUER:'https://test-team.cloudflareaccess.com',ACCESS_AUD:'test-audience',ADMIN_EMAIL:'admin@example.org'};
const req=(path='/admin/',options={})=>new Request('https://www.jangsw.com'+path,options);
const keyPair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',keyPair.publicKey),kid:'test'};
const certs=async url=>{assert.equal(url,env.ACCESS_ISSUER+'/cdn-cgi/access/certs');return Response.json({keys:[jwk]});};
const b64=x=>Buffer.from(x).toString('base64url');
const jwt=async(overrides={})=>{
 const h=b64(JSON.stringify({alg:'RS256',kid:'test'}));
 const p=b64(JSON.stringify({iss:env.ACCESS_ISSUER,aud:[env.ACCESS_AUD],email:env.ADMIN_EMAIL,exp:Date.now()/1000+60,...overrides}));
 const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keyPair.privateKey,new TextEncoder().encode(h+'.'+p));
 return h+'.'+p+'.'+b64(sig);
};
test('Access verifies signature and exact issuer, audience, expiry and email',async()=>{
 const token=await jwt();
 assert.equal(await authorize(req('/admin/',{headers:{'Cf-Access-Jwt-Assertion':token}}),env,certs),env.ADMIN_EMAIL);
 for(const bad of [await jwt({aud:['wrong']}),await jwt({email:'other@example.org'}),await jwt({exp:0}),await jwt({iss:'https://wrong.cloudflareaccess.com'}),token.slice(0,-6)+'aaaaaa']){
  await assert.rejects(authorize(req('/admin/',{headers:{'Cf-Access-Jwt-Assertion':bad}}),env,certs),{status:403});
 }
 await assert.rejects(authorize(req(),env,certs),{status:401});
 await assert.rejects(authorize(req(),{},certs),{status:503});
});
test('API fails closed, disallows alternate hostname and CSRF',async()=>{
 assert.equal((await handle(req('/admin/api/list'),env,certs)).status,401);
 assert.equal((await handle(new Request('https://other.com/admin/api/list'),env,certs)).status,404);
 const token=await jwt();
 const r=await handle(req('/admin/api/change',{method:'POST',headers:{'Cf-Access-Jwt-Assertion':token,Origin:'https://evil.example','Content-Type':'application/json','X-Admin-Request':'1'},body:'{}'}),{...env,GITHUB_TOKEN:'not-real'},certs);
 assert.equal(r.status,403);
});
test('paths allow existing Unicode filenames and reject traversal, index, and code',()=>{
 assert.equal(contentPath('spec','06_CSG_AI&IOT_대회.md'),'data/specs/06_CSG_AI&IOT_대회.md');
 for(const name of ['../index.md','index.md','x/y.md','x.js','%2f.md','.x.md'])assert.equal(validName(name),false);
 assert.throws(()=>contentPath('cv','other.md'));
 assert.throws(()=>contentPath('unknown','hello.md'));
});
test('index changes preserve other entries and encoding',()=>{
 const text='- [기존](old.md)\n- [수상](06_CSG_AI&IOT_%EB%8C%80%ED%9A%8C.md)\n';
 const changed=changeIndex(text,'new.md','새 글');
 assert.deepEqual(readIndex(changed).map(e=>e.name),['new.md','old.md','06_CSG_AI&IOT_대회.md']);
 assert.equal(readIndex(changeIndex(changed,'old.md','변경'))[1].title,'변경');
 assert.equal(readIndex(changeIndex(changed,'old.md',null)).length,2);
});
test('frontmatter constraints',()=>{
 assert.equal(validateContent('post',post).title,'새 글');
 assert.throws(()=>validateContent('post','no frontmatter'));
 assert.throws(()=>validateContent('post',post.replace('새 글','[broken]')));
 assert.throws(()=>validateContent('spec',post));
});
function fake() {
 const calls=[];
 const paths=new Map([['data/posts/index.md','idx'],['data/specs/index.md','specidx'],['data/specs/old.md','ko'],['data/specs/en/old.md','en']]);
 const blobs={idx:'- [기존](old.md)\n',specidx:'- [수상](old.md)\n'};
 const api=async(path,method='GET',body)=>{
  calls.push({path,method,body});
  if(path.startsWith('/git/blobs/')){const val=blobs[path.split('/').pop()];return{encoding:'base64',content:Buffer.from(val).toString('base64'),size:Buffer.byteLength(val)};}
  if(path==='/git/trees')return{sha:'tree2'};
  if(path==='/git/commits')return{sha:next};
  if(path==='/git/refs/heads/main')return{};
  throw Error(path);
 };
 return{api,calls,snap:{head:revision,tree:'tree1',paths}};
}
test('create post and index atomically, use non-force push',async()=>{
 const {api,calls,snap}=fake();
 const result=await mutate(api,snap,{kind:'post',name:'new.md',action:'save',revision,content:post});
 assert.equal(result.revision,next);
 const entries=calls.find(c=>c.path==='/git/trees').body.tree;
 assert.deepEqual(entries.map(e=>e.path),['data/posts/new.md','data/posts/index.md']);
 assert.equal(readIndex(entries[1].content)[0].name,'new.md');
 assert.equal(calls.at(-1).body.force,false);
 assert.deepEqual(calls.find(c=>c.path==='/git/commits').body.parents,[revision]);
});
test('delete Korean award also deletes its translation and updates index',async()=>{
 const {api,calls,snap}=fake();
 await mutate(api,snap,{kind:'spec',name:'old.md',action:'delete',revision});
 const entries=calls.find(c=>c.path==='/git/trees').body.tree;
 assert.equal(entries.find(e=>e.path==='data/specs/en/old.md').sha,null);
 assert.equal(entries.find(e=>e.path==='data/specs/old.md').sha,null);
 assert.equal(readIndex(entries.find(e=>e.path.endsWith('index.md')).content).length,0);
});
test('CV file cannot be deleted; stale revision cannot commit; orphan translations denied',async()=>{
 const {api,calls,snap}=fake();
 await assert.rejects(mutate(api,snap,{kind:'post',name:'new.md',action:'save',revision:next,content:post}),{status:409});
 await assert.rejects(mutate(api,snap,{kind:'cv',name:'ko.md',action:'delete',revision}),{status:400});
 await assert.rejects(mutate(api,snap,{kind:'translation',name:'missing.md',action:'save',revision,content:post}),{status:400});
 assert.equal(calls.length,0);
});
test('list reports existing translation',async()=>{
 const {api,snap}=fake();
 const result=await list(api,snap);
 assert.equal(result.specs[0].translation,true);
});
