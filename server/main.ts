import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { Module } from '@nestjs/common'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { readFileSync, existsSync } from 'node:fs'
import { createHash, timingSafeEqual } from 'node:crypto'
import { api } from './api.ts'
import { auth } from './auth.ts'
import { workers } from './worker.ts'
import { receiver } from './receive.ts'
import { sinkServer } from './sink.ts'
import { addr, dir, ports, origins, db, work, intake, env, hosted, hostAllowed, originAllowed, noteHost, requestHost, cookieSecure } from './core.ts'
import { problem, quota, requireIt, strictJSON } from './util.ts'
import { maintenance } from './maintenance.ts'
import { accept } from './receive.ts'
import { getIdentity } from '../cursor/identity.ts'
process.umask(0o077)
class PilotModule {}
Module({})(PilotModule)
async function start() {
  const adapter = new FastifyAdapter({ logger: false, bodyLimit: 65536, requestTimeout: 10000 })
  const nest = await NestFactory.create(PilotModule, adapter, {
    logger: false,
    bodyParser: false,
    abortOnError: false,
  })
  const app: any = adapter.getInstance()
  const identity = (await db.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user'))
    .rows[0]
  requireIt(identity && !identity.rolsuper && !identity.rolbypassrls, 503, 'unsafe_database_role')
  const recovery = existsSync(dir + '/restore.hold')
  await maintenance(true)
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, b, done) => {
    try {
      done(null, strictJSON(b))
    } catch (e) {
      done(e)
    }
  })
  app.addHook('onRequest', async (req, res) => {
    const path = String(req.url || '').split('?')[0]
    const host = requestHost(req.headers)
    noteHost(host)
    if (hosted && (path.startsWith('/h/') || path.startsWith('/lab/'))) {
      res.hijack()
      await accept(path.startsWith('/h/') ? 'signed' : 'lab', req.raw, res.raw)
      return
    }
    res
      .header('Cache-Control', 'no-store')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
    res.header(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    )
    if (!(hosted && path === '/health'))
      requireIt(hostAllowed(host, new URL(origins.console).host), 404, 'not_found')
    if (req.headers.origin) requireIt(originAllowed(req.headers.origin, host), 403, 'origin')
  })
  const asset = (file: string, mime: string) => async (req, res) =>
    res.type(mime).send(readFileSync('public/' + file))
  app.get('/', asset('index.html', 'text/html; charset=utf-8'))
  app.get('/app.js', asset('app.js', 'text/javascript; charset=utf-8'))
  app.get('/style.css', asset('style.css', 'text/css; charset=utf-8'))
  app.get('/health', async () => {
    await db.query('SELECT 1')
    return hosted ? { ok: true } : { ok: true, recovery }
  })
  app.get('/favicon.svg', asset('favicon.svg', 'image/svg+xml'))
  if (hosted) {
    const setupLimit = quota(20, 0.2)
    const cookieName = cookieSecure ? '__Host-setup' : 'setup-unlock'
    const digest = (value: string) => createHash('sha256').update(value).digest()
    const sameSecret = (left: string, right: string) =>
      left.length > 0 && right.length > 0 && timingSafeEqual(digest(left), digest(right))
    const cookie = (req: any, name: string) =>
      String(req.headers.cookie || '')
        .split(';')
        .map((v) => v.trim())
        .find((x) => x.startsWith(name + '='))
        ?.slice(name.length + 1) || ''
    const setupToken = () => {
      try {
        return readFileSync(dir + '/setup.token', 'utf8').trim()
      } catch {
        return ''
      }
    }
    const presentedToken = (req: any) =>
      String(req.query?.token || req.headers['x-switchyard-setup'] || cookie(req, cookieName) || '')
    const html = (value: string) => value.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!)
    const setupAllowed = async (req: any) => {
      const identity = await getIdentity(req)
      if (identity.verified && identity.kind === 'person' && identity.sub) {
        const current = (await db.query('SELECT setup_owner FROM hosted_private WHERE id=1')).rows[0]
        if (current && !current.setup_owner) {
          await db.query('UPDATE hosted_private SET setup_owner=$1 WHERE id=1 AND setup_owner IS NULL', [
            identity.sub,
          ])
        }
        const saved = (await db.query('SELECT setup_owner FROM hosted_private WHERE id=1')).rows[0]
        if (saved?.setup_owner === identity.sub) return true
      }
      if (
        identity.verified &&
        identity.kind === 'key' &&
        identity.ownerUserId &&
        (await db.query('SELECT setup_owner FROM hosted_private WHERE id=1')).rows[0]?.setup_owner ===
          'user:' + identity.ownerUserId
      )
        return true
      return sameSecret(presentedToken(req), setupToken())
    }
    const unlockPage = () => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Switchyard setup</title>
<style>body{font:16px/1.4 sans-serif;max-width:44rem;margin:2rem auto;padding:0 1rem}label,input,button{display:block;margin:.6rem 0}input{width:100%;padding:.4rem}</style></head>
<body><h1>Switchyard setup</h1>
<p>Enrollment secrets stay closed until the publisher unlocks this page. Sign in with the Grok Build account that published the app, or enter the setup token from that first unlock.</p>
<form method="get" action="/setup"><label>Setup token<input name="token" autocomplete="off" required></label><button>Unlock setup</button></form>
</body></html>`
    app.get('/setup', async (req, res) => {
      requireIt(existsSync(dir + '/setup.open'), 404, 'not_found')
      setupLimit(String(req.ip || 'setup'))
      if (!(await setupAllowed(req))) {
        res.type('text/html; charset=utf-8')
        return unlockPage()
      }
      const token = presentedToken(req)
      if (token && sameSecret(token, setupToken()))
        res.header(
          'set-cookie',
          cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800' + (cookieSecure ? '; Secure' : ''),
        )
      const enrollment = JSON.parse(readFileSync(dir + '/enrollment.json', 'utf8'))
      res.type('text/html; charset=utf-8')
      return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Switchyard setup</title>
<style>body{font:16px/1.4 sans-serif;max-width:44rem;margin:2rem auto;padding:0 1rem}code,pre{background:#f4f4f4;padding:.2rem .4rem}pre{overflow:auto}</style></head>
<body><h1>Switchyard first-time enrollment</h1>
<p>This page is available only until you close setup. Save these credentials in a password manager. They are not written to application logs.</p>
<p>Setup token for a later unlock, if this app is public and Grok Build cannot identify you:</p>
<pre>${html(setupToken())}</pre>
<pre>${html(JSON.stringify(enrollment, null, 2))}</pre>
<p><a href="/setup/close">I saved these credentials. Close setup.</a></p>
<p>Then open <a href="/">the console</a> and sign in with the generated usernames. Use generated synthetic events only.</p>
</body></html>`
    })
    app.get('/setup/close', async (req, res) => {
      requireIt(existsSync(dir + '/setup.open'), 404, 'not_found')
      setupLimit(String(req.ip || 'setup'))
      requireIt(await setupAllowed(req), 404, 'not_found')
      const { unlinkSync } = await import('node:fs')
      try {
        unlinkSync(dir + '/setup.open')
      } catch {}
      try {
        unlinkSync(dir + '/enrollment.json')
      } catch {}
      try {
        unlinkSync(dir + '/setup.token')
      } catch {}
      await db.query('UPDATE hosted_private SET setup_open=false, setup_token=NULL WHERE id=1').catch(() => {})
      res.header(
        'set-cookie',
        cookieName + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (cookieSecure ? '; Secure' : ''),
      )
      res.redirect('/')
    })
  }
  if (!recovery) {
    auth(app)
    api(app)
  }
  adapter.setErrorHandler = () => app.setErrorHandler((e, req, res) => problem(e, res))
  adapter.setNotFoundHandler = () =>
    app.setNotFoundHandler((req, res) => res.code(404).send({ code: 'not_found' }))
  await nest.init()
  await nest.listen(ports.console, addr)
  const listeners = recovery ? [] : hosted ? [sinkServer()] : [sinkServer(), receiver('lab'), receiver('signed')]
  const stop = recovery || env.WORKER_PAUSED === '1' ? async () => {} : workers()
  const timer = setInterval(
    () => void maintenance(true).catch(() => console.error('Retention sweep deferred')),
    600000,
  )
  console.log(
    recovery
      ? 'Isolated recovery mode. Only health and static assets are available.'
      : 'Switchyard ready. Console ' +
          origins.console +
          ' • ' +
          (env.MODEL_MODE || 'cpu') +
          ' • synthetic pilot',
  )
  let stopped = false
  const shutdown = async () => {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    for (const s of listeners) {
      s.close()
      s.closeAllConnections()
    }
    app.server.closeAllConnections()
    await stop()
    await nest.close()
    await Promise.all([db.end(), work.end(), intake.end()])
    process.exit(0)
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void shutdown())
}
start().catch((e) => {
  console.error('Startup failed', e.code || e.name)
  process.exit(1)
})
