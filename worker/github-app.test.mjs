import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,verify} from 'node:crypto';
import {appJWT,installationToken,github} from './github-app.mjs';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const pem1=privateKey.export({format:'pem',type:'pkcs1'});
const pem8=privateKey.export({format:'pem',type:'pkcs8'});
const now=Date.now();
const env=(id,pem=pem1)=>({GITHUB_APP_ID:String(id),GITHUB_APP_PRIVATE_KEY:pem});
function checkJWT(token,id){
  const [head,body,sig]=token.split('.');
  const header=JSON.parse(Buffer.from(head,'base64url'));
  const payload=JSON.parse(Buffer.from(body,'base64url'));
  assert.equal(header.alg,'RS256');
  assert.equal(payload.iss,String(id));
  assert.ok(payload.iat<=Date.now()/1000);
  assert.ok(payload.exp<=Date.now()/1000+600);
  assert.equal(verify('RSA-SHA256',Buffer.from(head+'.'+body),publicKey,Buffer.from(sig,'base64url')),true);
}
test('GitHub RSA PEM and PKCS8 produce valid signed JWT',async()=>{
  for(const pem of [pem1,pem8,pem1.replace(/\n/g,'\r\n')])checkJWT(await appJWT('123',pem,now),'123');
  await assert.rejects(appJWT('123','invalid'),{status:503});
});
function fake(id,{short=false,rejectFirst=false,lookupStatus=200,permissions='write',repoStatus=200}={}){
  let count=0, repoCalls=0, lookups=0;
  const fetcher=async(url,options)=>{
    const token=options.headers.Authorization.replace('Bearer ','');
    if(url==='https://api.github.com/repos/JangSW52/intro_web/installation'){
      lookups++;checkJWT(token,id);
      return Response.json({id:42,app_id:id},{status:lookupStatus});
    }
    if(url==='https://api.github.com/app/installations/42/access_tokens'){
      checkJWT(token,id);assert.equal(options.method,'POST');
      assert.deepEqual(JSON.parse(options.body),{repositories:['intro_web'],permissions:{contents:'write'}});
      count++;
      return Response.json({token:'mock-token-'+count,expires_at:new Date(Date.now()+(short?30000:3600000)).toISOString(),permissions:{contents:permissions}});
    }
    assert.equal(url,'https://api.github.com/repos/JangSW52/intro_web/git/ref/heads/main');
    repoCalls++;
    if(rejectFirst&&repoCalls===1)return Response.json({},{status:401});
    assert.equal(token,'mock-token-'+count);
    return Response.json({ok:true},{status:repoStatus});
  };
  return {fetcher,counts:()=>({count,lookups,repoCalls})};
}
test('discovers fixed repository, requests restricted installation token, reuses it',async()=>{
  const {fetcher,counts}=fake(201);
  assert.equal(await installationToken(env(201),fetcher),'mock-token-1');
  assert.equal(await installationToken(env(201),fetcher),'mock-token-1');
  assert.deepEqual(counts(),{count:1,lookups:1,repoCalls:0});
});
test('automatically refreshes tokens near expiry',async()=>{
  const {fetcher,counts}=fake(202,{short:true});
  assert.equal(await installationToken(env(202),fetcher),'mock-token-1');
  assert.equal(await installationToken(env(202),fetcher),'mock-token-2');
  assert.equal(counts().count,2);
});
test('rejects absent keys, missing installation and insufficient permission',async()=>{
  await assert.rejects(installationToken({},()=>{throw Error('should not fetch');}),{status:503});
  await assert.rejects(installationToken(env(203),fake(203,{lookupStatus:404}).fetcher),{status:502});
  await assert.rejects(installationToken(env(204),fake(204,{permissions:'read'}).fetcher),{status:502});
});
test('refetches once on explicit GitHub 401 without exposing credentials',async()=>{
  const {fetcher,counts}=fake(205,{rejectFirst:true});
  const api=github(env(205),fetcher);
  assert.deepEqual(await api('/git/ref/heads/main'),{ok:true});
  assert.deepEqual(counts(),{count:2,lookups:2,repoCalls:2});
});
test('conflict is not retried',async()=>{
  const {fetcher,counts}=fake(206,{repoStatus:409});
  await assert.rejects(github(env(206),fetcher)('/git/ref/heads/main'),{status:409});
  assert.equal(counts().repoCalls,1);
});
