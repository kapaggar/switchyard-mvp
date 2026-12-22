import { performance } from 'node:perf_hooks'
import { signIn, send, match, idem, labNew, signedNew, fixture } from './fixtures.ts'
import { plans } from '../server/workflow.ts'
import { wait } from '../server/util.ts'
import { db, tx } from '../server/core.ts'
import assert from 'node:assert/strict'
if (
  !process.env.STATE_DIR?.startsWith('/tmp/') ||
  process.env.TEST_LOST_ACK !== '0' ||
  process.env.TEST_QUOTAS !== '0'
)
  throw Error('Only run with the isolated load-test wrapper')
const a = await signIn('builder'),
  b = await signIn('reviewer')
const labs: string[] = []
for (let i = 0; i < 5; i++)
  labs.push((await a.call('/v1/endpoints', 'POST', { ...labNew, name: 'traffic_' + i }, {}, 201)).write_url)
const signed = await a.call('/v1/endpoints', 'POST', signedNew, {}, 201)
const ep = '/v1/endpoints/' + signed.endpoint.id
const plan = await a.call(ep + '/drafts', 'POST', plans.triage, {}, 201)
const d = '/v1/drafts/' + plan.id
const preview = await a.call(d + '/simulate', 'POST', { fixture, mock_label: 'infra' }, match(1))
await b.call(
  d + '/publish',
  'POST',
  { endpoint_revision: 1, test_digest: preview.test_digest },
  { ...match(1), ...idem() },
  201,
)
const body = JSON.stringify({ message: 'hello', test: 'demo' }).padEnd(8192, ' ')
const pct = (xs: number[], p: number) =>
  Math.round(xs.slice().sort((a, b) => a - b)[Math.ceil(p * xs.length) - 1])
let total = 0,
  accepted = 0,
  nSigned = 0
const sizes =
  process.env.FULL_SOAK === '1'
    ? [3600, 300]
    : [Number(process.env.BASELINE_SECONDS || 30), Number(process.env.BURST_SECONDS || 10)]
const evidence: any[] = []
const feedTimes: number[] = [],
  clock = new Map<string, number>()
const controller = new AbortController()
const stream = await fetch('http://127.0.0.1:' + process.env.CONSOLE_PORT + ep + '/stream?after=0', {
  headers: a.headers,
  signal: controller.signal,
})
const watch = (async () => {
  let buffer = ''
  try {
    for await (const bytes of stream.body as any) {
      buffer += new TextDecoder().decode(bytes)
      const blocks = buffer.split('\n\n')
      buffer = blocks.pop()!
      for (const blk of blocks) {
        const data = blk.split('\n').find((l) => l.startsWith('data: '))
        if (data) {
          const event = JSON.parse(data.slice(6))
          if (event.type === 'receipt') {
            if (clock.has(event.id)) {
              feedTimes.push(performance.now() - clock.get(event.id)!)
              clock.delete(event.id)
            } else clock.set(event.id, -performance.now())
          }
        }
      }
    }
  } catch (e) {
    if (!controller.signal.aborted) throw e
  }
})()
for (const [index, rate] of [10, 100].entries()) {
  const count = rate * sizes[index],
    started = performance.now(),
    times: number[] = [],
    pending = new Set<Promise<void>>()
  let failed = 0
  const failures: Record<string, number> = {}
  for (let i = 0; i < count; i++) {
    const now = started + (i * 1000) / rate
    const delay = now - performance.now()
    if (delay > 0) await wait(delay)
    total++
    const task = (async () => {
      const t = performance.now()
      try {
        const isBuild = i % 10 === 0
        const r = isBuild
          ? await send(signed.write_url, fixture)
          : await fetch(labs[(i + Math.floor(i / 10)) % 5], {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body,
            })
        const message = (await r.json()) as any
        if (!r.ok) {
          failures[r.status] = (failures[r.status] ?? 0) + 1
          failed++
          return
        }
        if (isBuild) {
          nSigned++
          if (clock.has(message.receipt_id)) {
            feedTimes.push(-clock.get(message.receipt_id)! - t)
            clock.delete(message.receipt_id)
          } else clock.set(message.receipt_id, t)
        }
        accepted++
        times.push(performance.now() - t)
      } catch {
        failures.transport = (failures.transport ?? 0) + 1
        failed++
      }
    })()
    pending.add(task)
    task.then(() => pending.delete(task))
    if (pending.size > 250) await Promise.race(pending)
    if (i > 0 && i % (rate * 60) === 0) console.log('progress', rate, 'rps', i, 'requests', failed, 'errors')
  }
  await Promise.all(pending)
  const stats = {
    rate,
    count,
    seconds: Math.round((performance.now() - started) / 1000),
    failed,
    failures,
    p95_ms: pct(times, 0.95),
    p99_ms: pct(times, 0.99),
  }
  console.log(JSON.stringify(stats))
  evidence.push(stats)
}
const t = Date.now()
let result: any
do {
  await wait(500)
  result = await tx(
    'sandbox',
    async (c) =>
      (
        await c.query(`SELECT (SELECT count(*)::int FROM events) receipts,
  (SELECT count(*)::int FROM runs WHERE state IN ('succeeded','succeeded_with_warning')) finished,
  (SELECT count(*)::int FROM effects WHERE status='confirmed') confirmed,
  (SELECT count(*)::int FROM runs WHERE state='succeeded_with_warning') warnings`)
      ).rows[0],
  )
} while (result.confirmed < nSigned && Date.now() - t < 600000)
controller.abort()
await watch
await db.end()
console.log(
  JSON.stringify({
    total,
    accepted,
    nSigned,
    ...result,
    drain_seconds: (Date.now() - t) / 1000,
    observedSSE: feedTimes.length,
    sse_p95_ms: pct(feedTimes, 0.95),
  }),
)
assert.ok(Date.now() - t <= 600000, 'queue drain over 10 minutes')
assert.equal(accepted, total)
assert.equal(accepted, result.receipts)
assert.equal(result.confirmed, nSigned)
assert.equal(result.finished, nSigned)
assert.equal(feedTimes.length, nSigned)
assert.ok(evidence[0].p95_ms <= 250 && evidence[0].p99_ms <= 1000 && pct(feedTimes, 0.95) <= 2000)
