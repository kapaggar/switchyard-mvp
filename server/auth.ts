import { scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { forbidden } from './sink.ts'
import { readFileSync } from 'node:fs'
import { cfg, hosted, spaces, settings, origins, env, tx, audit, mac } from './core.ts'
import type { User } from './core.ts'
import { token, quota, requireIt, exact, digest } from './util.ts'
const secure = hosted || origins.console.startsWith('https:')
const cookieName = secure ? '__Host-console' : 'dev-console'
const limit = quota(30, 0.4),
  perUser = quota(8, 1 / 20)
const pending = new Map<string, any>()
const sso = !!env.OIDC_ISSUER
const cookie = (req: any, name: string) =>
  String(req.headers.cookie || '')
    .split(';')
    .map((v) => v.trim())
    .find((x) => x.startsWith(name + '='))
    ?.slice(name.length + 1) || ''
const params = '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '')
const scopeKey = (ws: string) => mac('session-space:' + ws).slice(0, 24)
const binding = (entry: any) =>
  mac(JSON.stringify([origins.console, env.OIDC_ISSUER || 'local', env.OIDC_CLIENT_ID, entry]))
function lookup(req: any) {
  const raw = cookie(req, cookieName)
  const [prefix, value, ...excess] = raw.split('.')
  if (excess.length || !value || !/^[a-zA-Z0-9_-]{43}$/.test(value)) return
  const ws = spaces.find((x) => scopeKey(x) === prefix)
  if (ws) return { ws, key: digest(raw), csrf: mac('csrf:' + raw) }
}
async function current(ref: { ws: string; key: string; csrf: string }) {
  const row = await tx(
    ref.ws,
    async (c) =>
      (
        await c.query(
          'SELECT login_name,binding,expires_at FROM app_sessions WHERE key_hash=$1 AND expires_at>now()',
          [ref.key],
        )
      ).rows[0],
  )
  if (!row) return
  const entry = settings().users[row.login_name]
  if (!entry || entry.disabled || entry.ws !== ref.ws || row.binding !== binding(entry)) return
  return { ...ref, name: row.login_name, roles: entry.roles, exp: +row.expires_at }
}
export async function alive(s: any) {
  return !!s && s.exp > Date.now() && !!(await current(s))
}
export async function session(req: any) {
  const ref = lookup(req)
  const s = ref && (await current(ref))
  requireIt(s, 401, 'sign_in')
  if (!['GET', 'HEAD'].includes(req.method)) requireIt(s.csrf === req.headers['x-csrf-token'], 403, 'csrf')
  return s as User & { csrf: string; key: string }
}
async function issue(
  req: any,
  res: any,
  name: string,
  subject?: string,
  expires?: number,
  step?: number,
  expected?: string,
) {
  const u = settings().users[name]
  requireIt(
    u &&
      !u.disabled &&
      cfg.spaces[u.ws] &&
      (!subject || u.subject === subject) &&
      (!expected || expected === binding(u)),
    403,
    'access_denied',
  )
  const raw = scopeKey(u.ws) + '.' + token(32),
    key = digest(raw),
    old = lookup(req)
  const exp = Math.min(Date.now() + 8 * 3600000, expires || Infinity)
  const actor = { name, roles: u.roles, ws: u.ws }
  await tx(u.ws, async (c) => {
    if (step !== undefined) {
      const claimed = await c.query(
        'INSERT INTO app_totp_steps(space,actor,last_step) VALUES($1,$2,$3) ON CONFLICT(space,actor) DO UPDATE SET last_step=excluded.last_step WHERE app_totp_steps.last_step<excluded.last_step',
        [u.ws, mac('totp:' + name), step],
      )
      requireIt(claimed.rowCount === 1, 401, 'credentials')
    }
    if (old && old.ws === u.ws) await c.query('DELETE FROM app_sessions WHERE key_hash=$1', [old.key])
    await c.query(
      'INSERT INTO app_sessions(space,key_hash,login_name,binding,expires_at) VALUES($1,$2,$3,$4,$5)',
      [u.ws, key, name, binding(u), new Date(exp)],
    )
    await audit(c, actor, 'session_started')
  })
  if (old && old.ws !== u.ws)
    await tx(old.ws, (c) => c.query('DELETE FROM app_sessions WHERE key_hash=$1', [old.key]))
  res.header(
    'set-cookie',
    cookieName + '=' + raw + params + '; Max-Age=' + Math.max(1, Math.floor((exp - Date.now()) / 1000)),
  )
}
const sweep = setInterval(() => {
  for (const [k, v] of pending) if (v.exp < Date.now()) pending.delete(k)
}, 30000)
sweep.unref()
export function auth(app: any) {
  app.get('/auth/config', async () => (hosted ? { sso, configured: !!settings().hostedConfigured } : { sso }))
  app.post('/auth/login', async (req, res) => {
    requireIt(!sso, 403, 'local_disabled')
    requireIt(!req.headers.origin || req.headers.origin === origins.console, 403, 'origin')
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
    const { TOTP } = await import('otpauth')
    const delta = u?.totp ? new TOTP({ secret: u.totp }).validate({ token: String(code), window: 1 }) : null
    const step = Math.floor(Date.now() / 30000) + (delta || 0)
    requireIt(
      u?.hash && timingSafeEqual(actual, Buffer.from(u.hash, 'hex')) && delta !== null,
      401,
      'credentials',
    )
    await issue(req, res, name, undefined, undefined, step, binding(u))
    return { ok: true }
  })
  app.post('/auth/logout', async (req, res) => {
    const s = await session(req)
    await tx(s.ws, (c) => c.query('DELETE FROM app_sessions WHERE key_hash=$1', [s.key]))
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
    const oidc = await import('openid-client')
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
    const oidc = await import('openid-client')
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
