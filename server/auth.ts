import { scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { TOTP } from 'otpauth'
import * as oidc from 'openid-client'
import { forbidden } from './sink.ts'
import { readFileSync } from 'node:fs'
import { cfg, settings, origins, env, tx, audit, mac, cookieSecure, originAllowed, requestHost } from './core.ts'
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
export function alive(s: any) {
  const current = settings().users[s?.name]
  return (
    !!current &&
    !current.disabled &&
    s.exp > Date.now() &&
    sessions.has(s.key) &&
    s.auth === mac(JSON.stringify(current))
  )
}
export function session(req: any) {
  const s = sessions.get(lookup(req))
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
  sessions.delete(lookup(req))
  sessions.set(key, s)
  res.header('set-cookie', cookieName + '=' + raw + params + '; Max-Age=28800')
}
const sweep = setInterval(() => {
  for (const store of [sessions, pending]) for (const [k, v] of store) if (v.exp < Date.now()) store.delete(k)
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
    const delta = u?.totp ? new TOTP({ secret: u.totp }).validate({ token: String(code), window: 1 }) : null
    const step = Math.floor(Date.now() / 30000) + (delta || 0)
    requireIt(
      u?.hash &&
        timingSafeEqual(actual, Buffer.from(u.hash, 'hex')) &&
        delta !== null &&
        step > (used.get(name) || 0),
      401,
      'credentials',
    )
    used.set(name, step)
    await issue(req, res, name)
    return { ok: true }
  })
  app.post('/auth/logout', async (req, res) => {
    const s = session(req)
    sessions.delete(s.key)
    res.header('set-cookie', cookieName + '=' + params + '; Max-Age=0')
    return { ok: true }
  })
  app.get('/v1/session', async (req) => {
    const s = session(req)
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
    const config = await oidc.discovery(
      new URL(env.OIDC_ISSUER!),
      env.OIDC_CLIENT_ID!,
      readFileSync(env.OIDC_SECRET_FILE!, 'utf8').trim(),
    )
    const verifier = oidc.randomPKCECodeVerifier(),
      cha = await oidc.calculatePKCECodeChallenge(verifier),
      state = oidc.randomState(),
      nonce = oidc.randomNonce(),
      binding = token()
    pending.set(state, { config, verifier, nonce, binding, exp: Date.now() + 300000 })
    res.header('set-cookie', '__Host-oidc=' + binding + params + '; Max-Age=300')
    return res.redirect(
      oidc.buildAuthorizationUrl(config, {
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
    const t = await oidc.authorizationCodeGrant(m.config, new URL(req.url, origins.console), {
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
