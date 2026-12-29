// Server-only GitHub App authentication. No PAT or browser token required.
const API = 'https://api.github.com';
const REPOSITORY = 'JangSW52/intro_web';
const enc = new TextEncoder();
const fail = (status, message) => Object.assign(new Error(message), {status});
const b64url = bytes => btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n,p) => n+p.length,0));
  let i=0; for(const p of parts) {out.set(p,i); i+=p.length;} return out;
};
function der(tag, bytes) {
  let n=bytes.length, length;
  if(n<128) length=[n];
  else {
    const octets=[]; while(n>0){octets.unshift(n%256);n=Math.floor(n/256);}
    length=[128+octets.length,...octets];
  }
  return join(Uint8Array.of(tag,...length),bytes);
}
export function privateKeyDER(pem) {
  // GitHub downloads RSA PKCS#1 PEM. WebCrypto expects PKCS#8, so wrap it
  // in a PrivateKeyInfo sequence (rsaEncryption OID + NULL).
  const m=String(pem).trim().match(/^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----\s*([A-Za-z0-9+/=\s]+?)\s*-----END \1-----$/);
  if(!m) throw fail(503,'Invalid GitHub App private key format');
  let bytes;
  try{bytes=Uint8Array.from(atob(m[2].replace(/\s/g,'')),c=>c.charCodeAt(0));}
  catch{throw fail(503,'Invalid GitHub App private key format');}
  if(m[1]==='PRIVATE KEY')return bytes;
  const version=Uint8Array.of(2,1,0);
  const algorithm=Uint8Array.of(0x30,0x0d,0x06,0x09,0x2a,0x86,0x48,0x86,0xf7,0x0d,0x01,0x01,0x01,0x05,0x00);
  return der(0x30,join(version,algorithm,der(0x04,bytes)));
}
export async function appJWT(appId, pem, now=Date.now()) {
  let key;
  try{key=await crypto.subtle.importKey('pkcs8',privateKeyDER(pem),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);}
  catch{throw fail(503,'Invalid GitHub App private key');}
  const seconds=Math.floor(now/1000);
  const head=b64url(enc.encode(JSON.stringify({alg:'RS256',typ:'JWT'})));
  const body=b64url(enc.encode(JSON.stringify({iat:seconds-60,exp:seconds+540,iss:appId})));
  const message=head+'.'+body;
  const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,enc.encode(message));
  return message+'.'+b64url(new Uint8Array(signature));
}
function headers(token) {
  return {Authorization:'Bearer '+token,Accept:'application/vnd.github+json',
    'X-GitHub-Api-Version':'2022-11-28','User-Agent':'intro-web-admin','Content-Type':'application/json'};
}
// Cache only a completed token in the Worker isolate, not an in-flight promise.
// The configuration fingerprint prevents reuse after key/app rotation.
let cached;
export async function installationToken(env, fetcher=fetch, rejectedToken=null) {
  const appId=String(env.GITHUB_APP_ID||'').trim(), pem=env.GITHUB_APP_PRIVATE_KEY;
  if(!/^\d+$/.test(appId)||typeof pem!=='string'||!pem.trim())throw fail(503,'GitHub App configuration missing');
  const fingerprint=b64url(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(appId+'\n'+pem))));
  if(cached?.fingerprint===fingerprint && cached.token!==rejectedToken && cached.expiresAt>Date.now()+60000)return cached.token;
  const jwt=await appJWT(appId,pem);
  // Resolve the installation from the fixed repository; no manual ID or broad
  // account discovery is needed.
  const install=await fetcher(API+'/repos/'+REPOSITORY+'/installation',{headers:headers(jwt),redirect:'error'});
  if(!install.ok)throw fail(502,'GitHub App installation lookup failed ('+install.status+')');
  const info=await install.json();
  if(!Number.isSafeInteger(info.id)||info.id<=0||(info.app_id!=null&&String(info.app_id)!==appId))throw fail(502,'Unexpected GitHub App installation');
  const result=await fetcher(API+'/app/installations/'+info.id+'/access_tokens',{
    method:'POST',headers:headers(jwt),redirect:'error',
    body:JSON.stringify({repositories:['intro_web'],permissions:{contents:'write'}})
  });
  if(!result.ok)throw fail(502,'GitHub App token request failed ('+result.status+')');
  const data=await result.json(), expiresAt=Date.parse(data.expires_at);
  if(typeof data.token!=='string'||!data.token||!Number.isFinite(expiresAt)||expiresAt<=Date.now()||data.permissions?.contents!=='write')
    throw fail(502,'GitHub App returned an invalid or insufficient token');
  cached={fingerprint,token:data.token,expiresAt};
  return data.token;
}
export function github(env, fetcher=fetch) {
  return async (path, method='GET', body) => {
    let token=await installationToken(env,fetcher);
    const send=()=>fetcher(API+'/repos/'+REPOSITORY+path,{method,headers:headers(token),redirect:'error',
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    let response=await send();
    // GitHub explicitly rejected the credential; mint once and retry. No retry
    // on ambiguous network errors or conflicts.
    if(response.status===401){
      token=await installationToken(env,fetcher,token);
      response=await send();
    }
    if(!response.ok)throw fail([409,422].includes(response.status)?409:502,'GitHub request failed ('+response.status+')');
    return response.json();
  };
}
