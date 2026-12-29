const REPO = 'https://api.github.com/repos/JangSW52/intro_web';
const BRANCH = 'main';
const MAX_CONTENT = 200000;
const err = (status, message) => Object.assign(new Error(message), { status });
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const decode = s => dec.decode(b64(s));
const shaOk = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
const security = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
};
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...security, 'Content-Type': 'application/json; charset=utf-8' } });
}
export async function authorize(request, env, fetcher = fetch) {
  const issuer = env.ACCESS_ISSUER;
  const audience = env.ACCESS_AUD;
  const email = env.ADMIN_EMAIL;
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/i.test(issuer || '') || !audience || !email)
    throw err(503, 'Access configuration missing');
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token || token.length > 16000) throw err(401, 'Cloudflare Access authentication required');
  try {
    const [h, p, s, extra] = token.split('.');
    if (!h || !p || !s || extra !== undefined) throw Error();
    const header = JSON.parse(decode(h)), claims = JSON.parse(decode(p));
    if (header.alg !== 'RS256' || !header.kid) throw Error();
    const keys = await fetcher(issuer + '/cdn-cgi/access/certs');
    if (!keys.ok) throw Error();
    const jwk = (await keys.json()).keys?.find(k => k.kid === header.kid && k.kty === 'RSA');
    if (!jwk) throw Error();
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(s), enc.encode(h + '.' + p))) throw Error();
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== issuer || !Array.isArray(claims.aud) || !claims.aud.includes(audience) ||
        !Number.isFinite(claims.exp) || claims.exp <= now ||
        (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now)) ||
        typeof claims.email !== 'string' || claims.email.toLowerCase() !== email.toLowerCase()) throw Error();
    return claims.email;
  } catch { throw err(403, 'Access token rejected'); }
}
export function validName(name) {
  return typeof name === 'string' && name.length <= 180 && name !== 'index.md' &&
    /^[\p{L}\p{N}_& .–—-]+\.md$/u.test(name) && !name.startsWith('.') && !name.includes('..');
}
export function contentPath(kind, name) {
  if (kind === 'cv' && ['ko.md','en.md'].includes(name)) return 'data/resume/' + name;
  if (!validName(name)) throw err(400, 'Invalid Markdown filename');
  if (kind === 'post') return 'data/posts/' + name;
  if (kind === 'spec') return 'data/specs/' + name;
  if (kind === 'translation') return 'data/specs/en/' + name;
  throw err(400, 'Invalid content type');
}
export function metadata(content) {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) throw err(400, 'Markdown requires frontmatter');
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^['"]|['"]$/g, '');
  }
  return fields;
}
export function validateContent(kind, content) {
  if (typeof content !== 'string' || enc.encode(content).length > MAX_CONTENT) throw err(400, 'Invalid or oversized content');
  const m = metadata(content);
  const required = {post:['title','date'],spec:['title','organization','category','date','status','updated'],translation:['title','category'],cv:['name','role']}[kind];
  if (!required || required.some(k => !m[k])) throw err(400, 'Missing required fields: ' + (required || []).join(', '));
  if (['post','spec'].includes(kind) && (!/^\d{4}-\d{2}-\d{2}$/.test(m.date) || /[\[\]\r\n]/.test(m.title))) throw err(400, 'Invalid date or title');
  if (kind === 'spec' && (!/^\d{4}-\d{2}-\d{2}$/.test(m.updated) || !['completed','development','operating'].includes(m.status))) throw err(400, 'Invalid status or updated date');
  return m;
}
export function readIndex(text) {
  return [...text.matchAll(/\[([^\]]*)\]\(([^)]+)\)/g)].map(m => {
    let name;
    try { name = decodeURIComponent(m[2]); } catch { throw err(502, 'Existing index has invalid filename'); }
    if (!validName(name)) throw err(502, 'Existing index has unsupported filename');
    return {title:m[1], name};
  });
}
export function changeIndex(text, name, title) {
  const entries = readIndex(text);
  const found = entries.some(e => e.name === name);
  const updated = entries.flatMap(e => e.name === name ? title === null ? [] : [{name,title}] : [e]);
  if (!found && title !== null) updated.unshift({name,title});
  return updated.map(e => '- [' + e.title + '](' + encodeURIComponent(e.name) + ')').join('\n') + '\n';
}
export function github(env, fetcher = fetch) {
  if (!env.GITHUB_TOKEN) throw err(503, 'GitHub secret missing');
  return async (path, method = 'GET', body) => {
    const r = await fetcher(REPO + path, { method, headers: {
      Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28', 'User-Agent':'intro-web-admin',
      'Content-Type':'application/json'
    }, ...(body === undefined ? {} : {body:JSON.stringify(body)}) });
    if (!r.ok) throw err([409,422].includes(r.status) ? 409 : 502, 'GitHub request failed (' + r.status + ')');
    return r.json();
  };
}
export async function snapshot(api) {
  const ref = await api('/git/ref/heads/' + BRANCH);
  const head = ref.object.sha;
  const commit = await api('/git/commits/' + head);
  const tree = await api('/git/trees/' + commit.tree.sha + '?recursive=1');
  if (tree.truncated) throw err(502, 'Repository tree too large');
  return {head, tree:commit.tree.sha, paths:new Map(tree.tree.filter(e => e.type === 'blob').map(e => [e.path,e.sha]))};
}
async function read(api, snap, path, optional = false) {
  const sha = snap.paths.get(path);
  if (!sha) { if (optional) return null; throw err(404, 'File not found'); }
  const blob = await api('/git/blobs/' + sha);
  if (blob.encoding !== 'base64' || blob.size > MAX_CONTENT) throw err(502, 'Unsupported file');
  return decode(blob.content.replace(/\s/g,''));
}
const indexPath = kind => kind === 'post' ? 'data/posts/index.md' : 'data/specs/index.md';
export async function list(api, snap) {
  const posts = readIndex(await read(api,snap,indexPath('post')));
  const specs = readIndex(await read(api,snap,indexPath('spec'))).map(x => ({...x,translation:snap.paths.has(contentPath('translation',x.name))}));
  return {revision:snap.head,posts,specs,cv:[{name:'ko.md',title:'한국어 CV'},{name:'en.md',title:'English CV'}]};
}
export async function mutate(api, snap, input) {
  const {kind,name,action,revision,content} = input || {};
  if (!shaOk(revision) || revision !== snap.head) throw err(409,'Repository changed. Reload before saving.');
  const path = contentPath(kind,name);
  const exists = snap.paths.has(path);
  if (!['save','delete'].includes(action)) throw err(400,'Invalid action');
  if (kind === 'cv' && action === 'delete') throw err(400,'Keep CV file; remove sections in the editor.');
  if (kind === 'translation' && !snap.paths.has(contentPath('spec',name))) throw err(400,'Create Korean entry first');
  if (!exists && kind !== 'cv' && kind !== 'translation' && !/^[a-z0-9][a-z0-9_-]{0,79}\.md$/.test(name)) throw err(400,'New filename must be an ASCII slug');
  if (action === 'delete' && !exists) throw err(404,'File not found');
  const entry = (path, value) => ({path,mode:'100644',type:'blob',...(value === null ? {sha:null} : {content:value})});
  const meta = action === 'save' ? validateContent(kind,content) : null;
  const changes = [entry(path, action === 'save' ? content : null)];
  if (kind === 'post' || kind === 'spec') {
    const idx = indexPath(kind);
    changes.push(entry(idx,changeIndex(await read(api,snap,idx),name,meta?.title ?? null)));
  }
  if (kind === 'spec' && action === 'delete') {
    const tr = contentPath('translation',name);
    if (snap.paths.has(tr)) changes.push(entry(tr,null));
  }
  const tree = await api('/git/trees','POST',{base_tree:snap.tree,tree:changes});
  const commit = await api('/git/commits','POST',{message:'Admin: ' + action + ' ' + path,tree:tree.sha,parents:[snap.head]});
  await api('/git/refs/heads/' + BRANCH,'PATCH',{sha:commit.sha,force:false});
  return {revision:commit.sha,commitUrl:'https://github.com/JangSW52/intro_web/commit/' + commit.sha};
}
export async function handle(request, env, fetcher = fetch) {
  try {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || url.hostname !== 'www.jangsw.com') throw err(404,'Not found');
    await authorize(request,env,fetcher);
    if (url.pathname === '/admin') return new Response(null,{status:308,headers:{...security,Location:'/admin/'}});
    if (url.pathname.startsWith('/admin/api/')) {
      const api = github(env,fetcher);
      if (request.method === 'POST') {
        if (request.headers.get('Origin') !== url.origin || !/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '') || request.headers.get('X-Admin-Request') !== '1')
          throw err(403,'Invalid request origin or headers');
        if (url.pathname !== '/admin/api/change') throw err(404,'Not found');
        if (Number(request.headers.get('Content-Length')) > 500000) throw err(413,'Request too large');
        const raw = await request.text();
        if (enc.encode(raw).length > 500000) throw err(413,'Request too large');
        let input;
        try { input = JSON.parse(raw); } catch { throw err(400,'Invalid JSON'); }
        return json(await mutate(api,await snapshot(api),input));
      }
      if (request.method !== 'GET') throw err(405,'Method not allowed');
      if (url.pathname === '/admin/api/list') return json(await list(api,await snapshot(api)));
      if (url.pathname === '/admin/api/file') {
        const snap = await snapshot(api), kind = url.searchParams.get('kind'), name = url.searchParams.get('name');
        return json({revision:snap.head,content:await read(api,snap,contentPath(kind,name),true)});
      }
      throw err(404,'Not found');
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') throw err(405,'Method not allowed');
    const assets = {'/admin/':'/index.html','/admin/admin.js':'/admin.js','/admin/admin.css':'/admin.css'};
    const asset = assets[url.pathname]; if (!asset) throw err(404,'Not found');
    const response = await env.ASSETS.fetch(new Request(new URL(asset,url),{method:request.method}));
    const headers = new Headers(response.headers);
    for (const [k,v] of Object.entries(security)) headers.set(k,v);
    return new Response(response.body,{status:response.status,headers});
  } catch(e) {
    return json({error:e.status ? e.message : 'Unexpected server error'},e.status || 500);
  }
}
export default {fetch(request, env) { return handle(request, env); }};
