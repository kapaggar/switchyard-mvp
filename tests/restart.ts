import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readdirSync, writeFileSync, unlinkSync } from 'node:fs'
import assert from 'node:assert/strict'
import { signIn, send, signedNew, fixture, match, idem } from './fixtures.ts'
import { wait } from '../server/util.ts'
import { db, tx, dir } from '../server/core.ts'
import { plans } from '../server/workflow.ts'
if (
  !dir.startsWith('/tmp/switchyard-test-') ||
  process.env.WORKER_PAUSED !== '1' ||
  process.env.TEST_LOST_ACK !== '1'
)
  throw Error('Use the isolated restart wrapper')
if (process.argv[2] === 'child') {
  const { workers } = await import('../server/worker.ts')
  workers()
} else {
  let child: any
  const start = () => {
    child = spawn(process.execPath, ['tests/restart.ts', 'child'], { stdio: 'inherit' })
  }
  const kill = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const stopped = once(child, 'exit')
    child.kill('SIGKILL')
    await stopped
    child = undefined
  }
  const until = async (fn: any) => {
    for (let i = 0; i < 260; i++) {
      if (await fn()) return
      await wait(100)
    }
    throw Error('Worker never reached the requested checkpoint')
  }
  try {
    const a = await signIn('builder'),
      b = await signIn('reviewer')
    const signed = await a.call('/v1/endpoints', 'POST', signedNew, {}, 201)
    const ep = '/v1/endpoints/' + signed.endpoint.id
    const plan = await a.call(ep + '/drafts', 'POST', plans.triage, {}, 201)
    const d = '/v1/drafts/' + plan.id
    const test = await a.call(d + '/simulate', 'POST', { fixture, mock_label: 'unknown' }, match(1))
    await b.call(
      d + '/publish',
      'POST',
      { endpoint_revision: 1, test_digest: test.test_digest },
      { ...match(1), ...idem() },
      201,
    )
    const enqueue = async () => {
      const response = await send(signed.write_url, fixture)
      assert.equal(response.status, 202)
      return ((await response.json()) as any).receipt_id
    }
    const read = async (e: string) =>
      tx('sandbox', async (c) => (await c.query('SELECT * FROM runs WHERE event_id=$1', [e])).rows[0])
    writeFileSync(dir + '/model.paused', '')
    await a.call(ep + '/suggestions', 'POST', { instruction: 'Classify failed builds' }, {}, 503)
    const e = await enqueue()
    const blocker = await db.connect()
    try {
      await blocker.query("BEGIN;SET LOCAL app.space='sandbox'")
      await blocker.query('SELECT id FROM endpoints WHERE id=$1 FOR UPDATE', [signed.endpoint.id])
      start()
      await until(async () => (await read(e)).state === 'running')
      await kill()
      assert.equal(readdirSync(dir + '/sink').length, 0)
    } finally {
      await blocker.query('ROLLBACK')
      blocker.release()
    }
    const stale = await read(e)
    // Advance only the test lease. A real crash waits for the full lease timeout.
    await tx('sandbox', (c) =>
      c.query("UPDATE runs SET lease_until=now()-interval '1 second' WHERE event_id=$1", [e]),
    )
    const blocked = await db.query('SELECT prepare_notice($1,$2,$3,$4,$5,$6) AS verdict', [
      'sandbox',
      signed.endpoint.id,
      stale.run_id,
      stale.generation,
      'expired',
      'never',
    ])
    assert.equal(blocked.rows[0].verdict, 'blocked')
    start()
    await until(async () => (await read(e)).state === 'retry_wait')
    await kill()
    assert.equal(readdirSync(dir + '/sink').length, 1)
    start()
    await until(async () => (await read(e)).state === 'succeeded_with_warning')
    const r = await read(e)
    assert.ok(r.generation > stale.generation)
    assert.equal(r.inference, 'unknown')
    assert.equal(readdirSync(dir + '/sink').length, 1)
    assert.deepEqual(
      r.trace.slice(-3).map((x) => x.outcome),
      ['retry', 'confirmed', 'ok'],
    )
    console.log(
      'PASS process kills before dispatch and after lost ACK, stale lease fencing, one confirmed effect and model outage fallback',
    )
    unlinkSync(dir + '/model.paused')
    writeFileSync(dir + '/delivery.paused', '')
    const e2 = await enqueue()
    await until(async () => (await read(e2)).state === 'failed')
    assert.equal((await read(e2)).trace.at(-1).outcome, 'blocked')
    assert.equal(readdirSync(dir + '/sink').length, 1)
    console.log('PASS revoked sink blocks the next effect')
  } finally {
    await kill()
    await db.end()
  }
}
