import { Webhook } from 'standardwebhooks'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
// Accept the full one-time write URL via stdin only. Never echo the token or destination.
try {
  const origin = process.env.SIGNED_ORIGIN || 'http://127.0.0.1:' + (process.env.SIGNED_PORT || 8081)
  const route = new URL(readFileSync(0, 'utf8').trim())
  if (
    route.origin !== origin ||
    !/^\/h\/[A-Za-z0-9_-]{32}$/.test(route.pathname) ||
    route.search ||
    route.hash ||
    route.username ||
    route.password ||
    !(route.protocol === 'https:' || (route.hostname === '127.0.0.1' && route.protocol === 'http:'))
  )
    throw Error()
  const alias = process.argv[2] || 'build_1'
  const key = process.env.SIGNING_KEY_FILE
    ? readFileSync(process.env.SIGNING_KEY_FILE, 'utf8').trim()
    : JSON.parse(readFileSync(resolve(process.env.STATE_DIR || '.state', 'private.json'), 'utf8')).spaces[
        process.env.SEND_WORKSPACE || 'sandbox'
      ].keys[alias]
  if (typeof key !== 'string' || !key.startsWith('whsec_')) throw Error()
  const body = JSON.stringify({
    kind: process.argv[3] === 'passed' ? 'build.passed' : 'build.failed',
    stage: 'integration',
    signal: 'runner_offline',
  })
  const mid = randomUUID(),
    now = new Date()
  const r = await fetch(route, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    body,
    headers: {
      'webhook-id': mid,
      'webhook-timestamp': String(Math.floor(+now / 1000)),
      'webhook-signature': new Webhook(key).sign(mid, now, body),
      'content-type': 'application/json',
    },
  })
  await r.body?.cancel()
  console.log('Synthetic event HTTP status', r.status)
  if (!r.ok) process.exitCode = 1
} catch {
  console.error(
    'Sample unavailable. Check the exact origin, signing alias or key file, private route and TLS trust.',
  )
  process.exitCode = 1
}
