import { scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { forbidden } from './sink.ts'
import { readFileSync } from 'node:fs'
import { cfg, settings, origins, env, tx, audit, mac, cookieSecure, originAllowed, requestHost, hosted, db } from './core.ts'
import type { User } from './core.ts'
import { token, quota, requireIt, exact, digest } from './util.ts'
const secure = cookieSecure
const cookieName = secure ? '__Host-console' : 'dev-console'
const limit = quota(30, 0.4),
  perUser = quota(8, 1 / 20)
const sessions = new Map<string, any>(),
  used = new Map<string, number>(),
  pending = new Map<string, any>()
const sso = !!env.OIDC_ISSUER
async function totpValidator(secret: string, code: string) {
  const { TOTP } = await import('otpauth')
  return new TOTP({ secret }).validate({ token: code, window: 1 })
}
async function oidc() {
  return import('openid-client')
}
const cookie = (req: any, name: string) =>
  String(req.headers.cookie || '')
    .split(';')
    .map((v) => v.trim())
    .find((x) => x.startsWith(name + '='))
    ?.slice(name.length + 1) || ''
const params = '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '')
function lookup(req: any) {
  return digest(cookie(req, cookieName))
}
async function loadSession(key: string) {
  if (!hosted) return sessions.get(key) || null
  const row = (await db.query('SELECT payload FROM console_sessions WHERE key=$1 AND exp > now()', [key])).rows[0]
  return row?.payload || null
}
async function storeSession(key: string, s: any) {
  if (!hosted) {
    sessions.set(key, s)
    return
  }
  await db.query(
    'INSERT INTO console_sessions(key, payload, exp) VALUES ($1,$2::jsonb,to_timestamp($3/1000.0)) ON CONFLICT (key) DO UPDATE SET payload=EXCLUDED.payload, exp=EXCLUDED.exp',
    [key, JSON.stringify(s), s.exp],
  )
}
async function dropSession(key: string) {
  if (!hosted) {
    sessions.delete(key)
    return
  }
  await db.query('DELETE FROM console_sessions WHERE key=$1', [key])
}
async function lastTotpStep(name: string) {
  if (!hosted) return used.get(name) || 0
  const row = (await db.query('SELECT coalesce(max(step),0)::bigint AS s FROM totp_consumed WHERE name=$1', [name]))
    .rows[0]
  return Number(row.s)
}
async function markTotpStep(name: string, step: number) {
  if (!hosted) {
    used.set(name, step)
    return
  }
  await db.query('INSERT INTO totp_consumed(name, step) VALUES ($1,$2) ON CONFLICT DO NOTHING', [name, step])
}
export function alive(s: any) {
  const current = settings().users[s?.name]
  return !!current && !current.disabled && s.exp > Date.now() && s.auth === mac(JSON.stringify(current))
}
export async function session(req: any) {
  const s = await loadSession(lookup(req))
  requireIt(s && alive(s), 401, 'sign_in')
  if (!['GET', 'HEAD'].includes(req.method))
    requireIt(
      s.csrf === req.headers['x-csrf-token'] &&
        originAllowed(req.headers.origin, requestHost(req.headers)),
      403,
      'csrf',
    )
  return s as User & { csrf: string; key: string }
}
async function issue(req: any, res: any, name: string, subject?: string, expires?: number) {
  const u = settings().users[name]
  requireIt(u && !u.disabled && cfg.spaces[u.ws] && (!subject || u.subject === subject), 403, 'access_denied')
  const raw = token(32),
    key = digest(raw)
  const s = {
    key,
    name,
    ws: u.ws,
    roles: u.roles,
    auth: mac(JSON.stringify(u)),
    csrf: token(24),
    exp: Math.min(Date.now() + 8 * 3600000, expires || Infinity),
  }
  await tx(s.ws, (c) => audit(c, s, 'session_started'))
  await dropSession(lookup(req))
  await storeSession(key, s)
  res.header('set-cookie', cookieName + '=' + raw + params + '; Max-Age=28800')
}
const sweep = setInterval(() => {
  for (const store of [sessions, pending]) for (const [k, v] of store) if (v.exp < Date.now()) store.delete(k)
  if (hosted)
  void db
    .query('DELETE FROM console_sessions WHERE exp <= now()')
    .catch(() => {})
}, 30000)
sweep.unref()
export function auth(app: any) {
  app.get('/auth/config', async () => ({
    sso,
    configured: !process.env.SWITCHYARD_HOST || process.env.SWITCHYARD_HOST !== 'apps' || !!settings().hostedConfigured,
  }))
  app.post('/auth/login', async (req, res) => {
    requireIt(!sso, 403, 'local_disabled')
    requireIt(originAllowed(req.headers.origin, requestHost(req.headers)), 403, 'origin')
    limit(req.ip)
    exact(req.body, ['name', 'password', 'code'])
    const { name, password, code } = req.body
    requireIt(
      typeof name === 'string' &&
        /^[\w.-]{1,64}$/.test(name) &&
        typeof password === 'string' &&
        password.length < 128 &&
        /^\d{6}$/.test(code),
      401,
      'credentials',
    )
    perUser(name)
    const users = settings().users,
      u = Object.hasOwn(users, name) ? users[name] : null
    const actual = await (promisify(scrypt) as any)(password, u?.salt || cfg.mac, 32, {
      N: 32768,
      maxmem: 64 * 1024 * 1024,
    })
    const delta = u?.totp ? await totpValidator(u.totp, String(code)) : null
    const step = Math.floor(Date.now() / 30000) + (delta || 0)
    requireIt(
      u?.hash &&
        timingSafeEqual(actual, Buffer.from(u.hash, 'hex')) &&
        delta !== null &&
        step > (await lastTotpStep(name)),
      401,
      'credentials',
    )
    await markTotpStep(name, step)
    await issue(req, res, name)
    return { ok: true }
  })
  app.post('/auth/logout', async (req, res) => {
    const s = await session(req)
    await dropSession(s.key)
    res.header('set-cookie', cookieName + '=' + params + '; Max-Age=0')
    return { ok: true }
  })
  app.get('/v1/session', async (req) => {
    const s = await session(req)
    return {
      name: s.name,
      workspace: s.ws,
      roles: s.roles,
      csrf: s.csrf,
      model: env.MODEL_MODE || 'cpu',
      keys: s.roles.includes('editor') ? Object.keys(cfg.spaces[s.ws].keys) : [],
      delivery: !forbidden(),
    }
  })
  app.get('/auth/sso', async (req, res) => {
    requireIt(sso && secure, 403, 'sso_disabled')
    limit(req.ip)
    const client = await oidc()
    const config = await client.discovery(
      new URL(env.OIDC_ISSUER!),
      env.OIDC_CLIENT_ID!,
      readFileSync(env.OIDC_SECRET_FILE!, 'utf8').trim(),
    )
    const verifier = client.randomPKCECodeVerifier(),
      cha = await client.calculatePKCECodeChallenge(verifier),
      state = client.randomState(),
      nonce = client.randomNonce(),
      binding = token()
    pending.set(state, { config, verifier, nonce, binding, exp: Date.now() + 300000 })
    res.header('set-cookie', '__Host-oidc=' + binding + params + '; Max-Age=300')
    return res.redirect(
      client.buildAuthorizationUrl(config, {
        response_type: 'code',
        scope: 'openid',
        redirect_uri: origins.console + '/auth/callback',
        code_challenge: cha,
        code_challenge_method: 'S256',
        state,
        nonce,
      }).href,
    )
  })
  app.get('/auth/callback', async (req, res) => {
    const state = req.query.state,
      m = pending.get(state)
    requireIt(sso && m && m.exp > Date.now() && cookie(req, '__Host-oidc') === m.binding, 403, 'state')
    pending.delete(state)
    const client = await oidc()
    const t = await client.authorizationCodeGrant(m.config, new URL(req.url, origins.console), {
      pkceCodeVerifier: m.verifier,
      expectedState: state,
      expectedNonce: m.nonce,
      idTokenExpected: true,
    })
    const claims = t.claims()
    requireIt(claims && Array.isArray(claims.amr) && claims.amr.includes('mfa'), 403, 'mfa_required')
    const users = settings().users
    const name = Object.keys(users).find((n) => users[n].subject === claims.sub)
    requireIt(name, 403, 'access_denied')
    await issue(req, res, name, claims.sub, claims.exp * 1000)
    return res.redirect('/')
  })
}