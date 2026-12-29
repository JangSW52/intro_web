import { github } from './github-app.mjs';
import {authConfig, login, authenticated, logout, sessionCookie, clearedCookie} from './auth.mjs';
const BRANCH = 'main';
const MAX_CONTENT = 200000;
const err = (status, message) => Object.assign(new Error(message), { status });
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const decode = s => dec.decode(b64(s));
const shaOk = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
const security = {
  'Cache-Control': 'no-store', 'Pragma':'no-cache', 'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
};
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...security, 'Content-Type': 'application/json; charset=utf-8' } });
}
export function validName(name) {
  return typeof name === 'string' && name.length <= 180 && name !== 'index.md' &&
    /^[\p{L}\p{N}_& .–—-]+\.md$/u.test(name) && !name.startsWith('.') && !name.includes('..');
}
export function contentPath(kind, name) {
  if (['cv','about'].includes(kind)) {
    if (!['ko.md','en.md'].includes(name)) throw err(400,'Invalid language');
    return (kind === 'cv' ? 'data/resume/' : 'data/about/') + name;
  }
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
  const required = {post:['title','date'],spec:['title','organization','category','date','status','updated'],translation:['title','category'],cv:['name','role'],about:['name','role','headline']}[kind];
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
  return {revision:snap.head,posts,specs,cv:[{name:'ko.md',title:'한국어 CV'},{name:'en.md',title:'English CV'}],about:[{name:'ko.md',title:'한국어 About'},{name:'en.md',title:'English About'}]};
}
export async function mutate(api, snap, input) {
  const {kind,name,action,revision,content} = input || {};
  if (!shaOk(revision) || revision !== snap.head) throw err(409,'Repository changed. Reload before saving.');
  const path = contentPath(kind,name);
  const exists = snap.paths.has(path);
  if (!['save','delete'].includes(action)) throw err(400,'Invalid action');
  if (['cv','about'].includes(kind) && action === 'delete') throw err(400,'Keep the language file; remove optional sections in the editor.');
  if (kind === 'translation' && !snap.paths.has(contentPath('spec',name))) throw err(400,'Create Korean entry first');
  if (!exists && !['cv','about','translation'].includes(kind) && !/^[a-z0-9][a-z0-9_-]{0,79}\.md$/.test(name)) throw err(400,'New filename must be an ASCII slug');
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
function checkMutation(request, url) {
  if (request.headers.get('Origin') !== url.origin ||
      !/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '') ||
      request.headers.get('X-Admin-Request') !== '1') throw err(403, 'Invalid request origin or headers');
}
async function bodyJson(request, maxSize = 500000) {
  const declared = request.headers.get('Content-Length');
  if (declared && Number(declared) > maxSize) throw err(413, 'Request too large');
  const raw = await request.text();
  if (enc.encode(raw).length > maxSize) throw err(413, 'Request too large');
  try { return JSON.parse(raw); } catch { throw err(400, 'Invalid JSON'); }
}
async function assetResponse(request, env, url, file) {
  const response = await env.ASSETS.fetch(new Request(new URL(file, url), {method:request.method}));
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(security)) headers.set(key, value);
  return new Response(response.body, {status:response.status, headers});
}
export async function handle(request, env, fetcher = fetch) {
  try {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || url.host !== 'www.jangsw.com' ||
        !(url.pathname === '/admin' || url.pathname.startsWith('/admin/'))) throw err(404, 'Not found');
    if (url.pathname === '/admin') {
      if (request.method !== 'GET' && request.method !== 'HEAD') throw err(405, 'Method not allowed');
      return new Response(null, {status:308, headers:{...security, Location:'/admin/'}});
    }
    // Missing secrets or Durable Object configuration must never permit login.
    authConfig(env);
    if (url.pathname === '/admin/api/login') {
      if (request.method !== 'POST') throw err(405, 'Method not allowed');
      checkMutation(request, url);
      const input = await bodyJson(request, 8192);
      const result = await login(env, input?.password);
      if (!result.ok) {
        const response = json({error:result.status === 429 ? '로그인 시도가 제한되었습니다. 15분 후 다시 시도하세요.' : '비밀번호가 올바르지 않습니다.'}, result.status);
        if (result.retryAfter) response.headers.set('Retry-After', String(result.retryAfter));
        return response;
      }
      const response = json({ok:true});
      response.headers.set('Set-Cookie', sessionCookie(result.token));
      return response;
    }
    if (url.pathname === '/admin/api/logout') {
      if (request.method !== 'POST') throw err(405, 'Method not allowed');
      checkMutation(request, url);
      await logout(request, env);
      const response = json({ok:true});
      response.headers.set('Set-Cookie', clearedCookie());
      return response;
    }
    if (url.pathname.startsWith('/admin/api/')) {
      if (!await authenticated(request, env)) throw err(401, 'Administrator login required');
      if (request.method === 'POST') {
        checkMutation(request, url);
        if (url.pathname !== '/admin/api/change') throw err(404,'Not found');
        const input = await bodyJson(request);
        const api = github(env, fetcher);
        return json(await mutate(api, await snapshot(api), input));
      }
      if (request.method !== 'GET') throw err(405, 'Method not allowed');
      const api = github(env, fetcher);
      if (url.pathname === '/admin/api/list') return json(await list(api, await snapshot(api)));
      if (url.pathname === '/admin/api/file') {
        const snap = await snapshot(api), kind = url.searchParams.get('kind'), name = url.searchParams.get('name');
        return json({revision:snap.head, content:await read(api, snap, contentPath(kind, name), true)});
      }
      throw err(404, 'Not found');
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') throw err(405, 'Method not allowed');
    const publicAssets = {'/admin/admin.css':'/admin.css', '/admin/login.js':'/login.js'};
    if (publicAssets[url.pathname]) return assetResponse(request, env, url, publicAssets[url.pathname]);
    const protectedAssets = {'/admin/admin.js':'/admin.js'};
    if (url.pathname === '/admin/') {
      return assetResponse(request, env, url, await authenticated(request, env) ? '/index.html' : '/login.html');
    }
    if (!protectedAssets[url.pathname]) throw err(404, 'Not found');
    if (!await authenticated(request, env)) throw err(401, 'Administrator login required');
    return assetResponse(request, env, url, protectedAssets[url.pathname]);
  } catch (e) {
    return json({error:e.status ? e.message : 'Unexpected server error'}, e.status || 500);
  }
}
export { AdminAuth } from './auth.mjs';
export default {fetch(request, env) { return handle(request, env); }};
