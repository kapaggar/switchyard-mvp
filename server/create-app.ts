import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { Module } from '@nestjs/common'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { readFileSync, existsSync } from 'node:fs'
import { verifyRuntime } from './boot.ts'
import { spaces, tx } from './core.ts'
import { api } from './api.ts'
import { auth } from './auth.ts'
import { workers } from './worker.ts'
import { receiver } from './receive.ts'
import { sinkServer } from './sink.ts'
import {
  addr,
  dir,
  ports,
  origins,
  db,
  work,
  intake,
  env,
  hosted,
  serverlessRuntime,
  hostAllowed,
  originAllowed,
  noteHost,
  requestHost,
} from './core.ts'
import { problem, requireIt, strictJSON } from './util.ts'
import { maintenance } from './maintenance.ts'
import { accept } from './receive.ts'

class PilotModule {}
Module({})(PilotModule)

export type SwitchyardRuntime = {
  app: any
  nest: any
  recovery: boolean
  startBackground(): void
  shutdown(): Promise<void>
}

export async function createSwitchyard(opts: { listen?: boolean } = {}): Promise<SwitchyardRuntime> {
  const listen = opts.listen !== false
  const adapter = new FastifyAdapter({ logger: false, bodyLimit: 65536, requestTimeout: 10000 })
  const nest = await NestFactory.create(PilotModule, adapter, {
    logger: false,
    bodyParser: false,
    abortOnError: false,
  })
  const app: any = adapter.getInstance()
  await verifyRuntime()
  const recovery = existsSync(dir + '/restore.hold')
  if (recovery) for (const ws of spaces) await tx(ws, (c) => c.query('DELETE FROM app_sessions'))
  if (!serverlessRuntime) await maintenance(true)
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
    if (!recovery && hosted && (path.startsWith('/h/') || path.startsWith('/lab/'))) {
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
    if (!hosted && origins.console.startsWith('https:') && !['GET', 'HEAD'].includes(req.method))
      requireIt(req.headers.origin === origins.console, 403, 'origin')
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
  app.get('/ready', async (_req, res) => {
    if (recovery) return res.code(503).send({ ready: false })
    await db.query('SELECT 1')
    return { ready: true }
  })
  app.get('/favicon.svg', asset('favicon.svg', 'image/svg+xml'))
  if (!recovery) {
    auth(app)
    api(app)
  }
  adapter.setErrorHandler = () => app.setErrorHandler((e, req, res) => problem(e, res))
  adapter.setNotFoundHandler = () =>
    app.setNotFoundHandler((req, res) => res.code(404).send({ code: 'not_found' }))
  await nest.init()
  await app.ready()

  let listeners: any[] = []
  let stopWorkers: () => Promise<void> = async () => {}
  let timer: ReturnType<typeof setInterval> | undefined
  let stopped = false

  const startBackground = () => {
    if (recovery || serverlessRuntime) return
    if (listeners.length) return
    listeners = hosted ? [sinkServer()] : [sinkServer(), receiver('lab'), receiver('signed')]
    if (env.WORKER_PAUSED !== '1') stopWorkers = workers()
    timer = setInterval(
      () => void maintenance(true).catch(() => console.error('Retention sweep deferred')),
      600000,
    )
  }

  if (listen) {
    await nest.listen(ports.console, addr)
    startBackground()
    console.log(
      recovery
        ? 'Isolated recovery mode. Only health and static assets are available.'
        : 'Switchyard ready. Console ' +
            origins.console +
            ' • ' +
            (env.MODEL_MODE || 'cpu') +
            ' • synthetic pilot',
    )
  }

  const shutdown = async () => {
    if (stopped) return
    stopped = true
    if (timer) clearInterval(timer)
    for (const s of listeners) {
      s.close()
      s.closeAllConnections()
    }
    if (listen) app.server.closeAllConnections()
    await stopWorkers()
    await nest.close()
    await Promise.all([db.end(), work.end(), intake.end()])
  }

  return { app, nest, recovery, startBackground, shutdown }
}
