// Stateful admin sessions and globally consistent login throttling.
// The sole Durable Object instance uses SQLite-backed storage (Workers Free).
const encoder = new TextEncoder();
const fail = (status, message) => Object.assign(new Error(message), { status });
const WINDOW_MS = 15 * 60 * 1000;
const SESSION_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const COOKIE_NAME = '__Secure-admin_session';
const cookieAttributes = 'Path=/admin; HttpOnly; Secure; SameSite=Strict';
const base64url = bytes => btoa(Array.from(bytes, x => String.fromCharCode(x)).join('')).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
export const sessionCookie = token => `${COOKIE_NAME}=${token}; ${cookieAttributes}; Max-Age=${SESSION_MS / 1000}`;
export const clearedCookie = () => `${COOKIE_NAME}=; ${cookieAttributes}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
export function sessionToken(request) {
  const found = (request.headers.get('Cookie') || '').split(';').map(x => x.trim()).filter(x => x.startsWith(COOKIE_NAME + '='));
  if (found.length !== 1) return null;
  const token = found[0].slice(COOKIE_NAME.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}
export function authConfig(env) {
  if (typeof env?.ADMIN_PASSWORD !== 'string' || !env.ADMIN_PASSWORD ||
      typeof env?.SESSION_SECRET !== 'string' || encoder.encode(env.SESSION_SECRET).length < 32 ||
      !env.ADMIN_AUTH || typeof env.ADMIN_AUTH.idFromName !== 'function' || typeof env.ADMIN_AUTH.get !== 'function') {
    throw fail(503, 'Administrator authentication is not configured');
  }
  return env;
}
export async function passwordMatches(given, expected) {
  if (typeof given !== 'string' || given.length > 4096) return false;
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
export async function passwordVersion(env) {
  authConfig(env);
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode('admin-password-version\u0000' + env.ADMIN_PASSWORD));
  return hex(new Uint8Array(signature));
}
async function action(env, name, data) {
  const stub = env.ADMIN_AUTH.get(env.ADMIN_AUTH.idFromName('single-portfolio-admin'));
  const response = await stub.fetch('https://auth.internal/' + name, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  if (!response.ok) throw fail(503, 'Authentication storage unavailable');
  return response.json();
}
export async function login(env, password) {
  authConfig(env);
  const [correct, version] = await Promise.all([
    passwordMatches(password, env.ADMIN_PASSWORD), passwordVersion(env)
  ]);
  return action(env, 'login', { correct, version });
}
export async function authenticated(request, env) {
  authConfig(env);
  const token = sessionToken(request);
  if (!token) return false;
  const version = await passwordVersion(env);
  return (await action(env, 'check', { token, version })).valid === true;
}
export async function logout(request, env) {
  authConfig(env);
  const token = sessionToken(request);
  if (token) await action(env, 'logout', { token });
}
export class AdminAuth {
  constructor(ctx) { this.ctx = ctx; }
  async fetch(request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    let input;
    try { input = await request.json(); } catch { return new Response(null, { status: 400 }); }
    const path = new URL(request.url).pathname;
    const storage = this.ctx.storage;
    const now = Date.now();
    if (path === '/login') {
      if (typeof input.correct !== 'boolean' || !/^[a-f0-9]{64}$/.test(input.version || '')) return new Response(null, {status:400});
      const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const tokenKey = 'session:' + hex(await digest(token));
      const result = await storage.transaction(async tx => {
        const old = await tx.get('failures');
        const state = old && now < old.windowEnd ? old : { count: 0, windowEnd: now + WINDOW_MS };
        if (state.lockedUntil && now < state.lockedUntil) {
          return {ok:false, status:429, retryAfter:Math.ceil((state.lockedUntil - now) / 1000)};
        }
        if (!input.correct) {
          state.count++;
          if (state.count >= MAX_ATTEMPTS) {
            state.lockedUntil = now + WINDOW_MS;
            state.windowEnd = state.lockedUntil;
          }
          await tx.put('failures', state);
          return {ok:false, status:state.lockedUntil ? 429 : 401,
            retryAfter:state.lockedUntil ? Math.ceil((state.lockedUntil - now) / 1000) : undefined};
        }
        await tx.delete('failures');
        await tx.put(tokenKey, {version:input.version, expiresAt:now + SESSION_MS});
        return {ok:true, token, expiresAt:now + SESSION_MS};
      });
      return Response.json(result);
    }
    if (path === '/check') {
      if (typeof input.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.token) ||
          !/^[a-f0-9]{64}$/.test(input.version || '')) return Response.json({valid:false});
      const key = 'session:' + hex(await digest(input.token));
      const record = await storage.get(key);
      if (!record) return Response.json({valid:false});
      if (record.expiresAt <= now || record.version !== input.version) {
        await storage.delete(key);
        return Response.json({valid:false});
      }
      return Response.json({valid:true});
    }
    if (path === '/logout') {
      if (typeof input.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(input.token)) {
        await storage.delete('session:' + hex(await digest(input.token)));
      }
      return Response.json({ok:true});
    }
    return new Response(null, {status:404});
  }
}
