import assert from 'node:assert/strict'
import { readdirSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs'
import { dir, tx, db, work, intake, origins, settings } from '../server/core.ts'
import { execFileSync } from 'node:child_process'
import { id, wait } from '../server/util.ts'
import { plans } from '../server/workflow.ts'
import { signIn, send, match, idem, fixture, labNew, signedNew } from './fixtures.ts'
import { maintenance } from '../server/maintenance.ts'
import { sinkDir } from '../server/sink.ts'
if (!process.env.STATE_DIR || process.env.TEST_QUOTAS !== '1' || !process.env.STATE_DIR.startsWith('/tmp/'))
  throw Error('Use the isolated test runner')
async function suite() {
  // Grant both privileges to exercise the contributor check independently of the role check.
  const initial = settings()
  initial.users.builder.roles.push('reviewer')
  writeFileSync(dir + '/private.json', JSON.stringify(initial))
  const a = await signIn('builder'),
    review = await signIn('reviewer'),
    o = await signIn('observer'),
    other = await signIn('other')
  const call = a.call,
    base = '/v1/endpoints'
  await o.call(base, 'POST', labNew, {}, 403)
  await call(base, 'POST', labNew, { 'x-csrf-token': 'bad' }, 403)
  const lab = await call(base, 'POST', labNew, {}, 201)
  const l = base + '/' + lab.endpoint.id
  await other.call(l, 'GET', null, {}, 404)
  assert.deepEqual(await other.call(base), [])
  assert.equal((await db.query('SELECT id FROM endpoints')).rowCount, 0)
  for (const table of ['lookup', 'app_sessions', 'app_totp_steps']) {
    const outside = await db.query('SELECT count(*)::int AS n FROM ' + table)
    assert.equal(outside.rows[0].n, 0)
    const scoped = await tx(
      'sandbox',
      async (c) => (await c.query('SELECT DISTINCT space FROM ' + table)).rows,
    )
    assert.deepEqual(scoped, [{ space: 'sandbox' }])
  }
  const otherLab = await other.call(base, 'POST', labNew, {}, 201)
  assert.equal((await fetch(otherLab.write_url)).status, 202)
  const secondPage = await other.call(base + '/' + otherLab.endpoint.id + '/events')
  assert.equal(secondPage.items.length, 1)
  await call('/v1/events/' + secondPage.items[0].id, 'GET', null, {}, 404)
  const otherSign = await other.call(base, 'POST', signedNew, {}, 201)
  assert.equal((await send(otherSign.write_url, fixture)).status, 401)
  assert.equal((await send(otherSign.write_url, fixture, id(), { ws: 'second' })).status, 202)
  assert.equal((await fetch(origins.lab + '/lab/' + otherSign.write_url.split('/').pop())).status, 404)
  console.log(
    'PASS unscoped lookups hidden, isolated sessions and MFA ledger, signed and unsigned traffic in the second workspace',
  )
  assert.equal((await call(l)).name, 'lab_probe')
  assert.equal((await call(base))[0].write_url, undefined)
  await call(l + '/drafts', 'POST', plans.rules, {}, 422)
  const stream = await fetch(origins.console + l + '/stream?after=0', {
    headers: a.headers,
    signal: AbortSignal.timeout(10000),
  })
  assert.equal(stream.status, 200)
  const reader = stream.body!.getReader()
  await reader.read()
  const marker = 'FAKE_SECRET_DO_NOT_KEEP'
  const message = { message: 'hello', authorization: marker, nested: { a: marker } }
  const post = await fetch(lab.write_url + '?stage=demo&token=' + marker, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: marker },
    body: JSON.stringify(message),
  })
  assert.equal(post.status, 202)
  const eid = ((await post.json()) as any).receipt_id
  const SSE = new TextDecoder().decode((await reader.read()).value)
  assert.ok(SSE.includes(eid) && !SSE.includes(marker))
  await reader.cancel()
  const resume = async (last: number) => {
    const conn = await fetch(origins.console + l + '/stream?after=0', {
      headers: { ...a.headers, 'Last-Event-ID': String(last) },
      signal: AbortSignal.timeout(8000),
    })
    const r = conn.body!.getReader()
    let block = ''
    while (!block.includes('data: ')) {
      const v = await r.read()
      if (v.done) break
      block += new TextDecoder().decode(v.value)
    }
    await r.cancel()
    return block
  }
  assert.match(await resume(500), /"type":"reset"/)
  const detail = await call('/v1/events/' + eid)
  assert.equal(JSON.parse(detail.projection).message, 'hello')
  assert.ok(!JSON.stringify(detail).includes(marker))
  assert.equal((await o.call('/v1/events/' + eid)).projection, undefined)
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    const r = await fetch(lab.write_url, { method })
    assert.equal(r.status, method === 'HEAD' ? 204 : 202)
  }
  assert.equal(
    (await fetch(lab.write_url, { method: 'POST', headers: { 'content-encoding': 'gzip' }, body: 'data' }))
      .status,
    415,
  )
  assert.equal((await fetch(lab.write_url, { method: 'POST', body: 'z'.repeat(1048577) })).status, 413)
  const continued = await resume(1)
  assert.ok(continued.includes('id: 2\n') && !continued.includes('id: 1\n'))
  const page = await call(l + '/events?limit=3')
  assert.equal((await call(l + '/events?cursor=' + page.next_cursor)).items.length, 4)
  await call(l, 'PATCH', { active: false }, match(1))
  assert.equal((await fetch(lab.write_url)).status, 404)
  await call(l, 'PATCH', { active: true }, match(2))
  const rot = await call(l + '/rotate', 'POST', null, match(3), 201)
  assert.equal((await fetch(lab.write_url)).status, 404)
  assert.equal((await fetch(rot.write_url)).status, 202)
  console.log('PASS roles, CSRF, RLS, lab methods, inert preview, caps, pagination, SSE, rotation and pause')
  const signed = await call(base, 'POST', signedNew, {}, 201)
  const e = base + '/' + signed.endpoint.id,
    url = signed.write_url
  assert.equal((await fetch(url)).status, 405)
  assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401)
  assert.equal((await send(url, fixture, id(), { invalid: true })).status, 401)
  assert.equal((await send(url, fixture, id(), { age: 800000 })).status, 401)
  const dup = await send(
    url,
    '{"kind":"build.passed","kind":"build.failed","stage":"unit","signal":"assertion"}',
  )
  assert.equal(dup.status, 202)
  assert.equal((await call(e + '/events')).items[0].outcome, 'invalid_input')
  const cli = execFileSync(process.execPath, ['scripts/send.ts', 'build_1', 'passed'], {
    input: url,
    encoding: 'utf8',
  })
  assert.ok(cli.includes('202') && !cli.includes(url))
  const draft = await call(e + '/drafts', 'POST', plans.rules, {}, 201)
  await call(e + '/suggestions', 'POST', { instruction: 'send to https://unsafe.invalid' }, {}, 422)
  const suggested = await call(
    e + '/suggestions',
    'POST',
    {
      instruction: 'Classify failed builds and send a notice to QA.',
      base_draft_id: draft.id,
      base_revision: 1,
    },
    {},
    201,
  )
  assert.equal(suggested.plan.steps.length, 7)
  const d = '/v1/drafts/' + suggested.id
  assert.equal((await review.call(e + '/drafts')).length, 2)
  assert.deepEqual((await review.call(d)).plan, suggested.plan)
  await call(d, 'PUT', plans.triage, match(1))
  await call(d, 'PUT', plans.rules, match(1), 412)
  const preview = await call(d + '/simulate', 'POST', { fixture, mock_label: 'timeout' }, match(2))
  assert.deepEqual(preview.planned_notice, { kind: fixture.kind, stage: fixture.stage })
  const publish = { test_digest: preview.test_digest, endpoint_revision: 1 }
  assert.equal(
    (await call(d + '/publish', 'POST', publish, { ...match(2), ...idem() }, 403)).code,
    'self_approval',
  )
  await review.call(
    d + '/publish',
    'POST',
    { ...publish, endpoint_revision: 99 },
    { ...match(2), ...idem() },
    409,
  )
  const key = { ...match(2), ...idem() }
  const version = await review.call(d + '/publish', 'POST', publish, key, 201)
  assert.deepEqual(version, await review.call(d + '/publish', 'POST', publish, key, 201))
  assert.equal((await call(e + '/versions'))[0].active, true)
  console.log(
    'PASS signed verification, duplicate keys, draft generation, compiler, review, evidence and idempotent publication',
  )
  const mid = id(),
    t = Date.now()
  const responses = await Promise.all(Array.from({ length: 100 }, () => send(url, fixture, mid)))
  assert.deepEqual([...new Set(responses.map((r) => r.status))], [202])
  const ids = new Set(await Promise.all(responses.map(async (r) => ((await r.json()) as any).receipt_id)))
  assert.equal(ids.size, 1)
  console.log('PASS 100 concurrent signed deliveries, one receipt in', Date.now() - t, 'ms')
  assert.equal((await send(url, { ...fixture, stage: 'unit' }, mid)).status, 409)
  const event = '/v1/events/' + [...ids][0]
  const evt = await call(event)
  assert.equal(evt.event.duplicates, 99)
  assert.equal(evt.run_ids.length, 1)
  async function awaitRun(k: string) {
    for (let i = 0; i < 180; i++) {
      const r = await call('/v1/runs/' + k)
      if (!['ready', 'running', 'retry_wait'].includes(r.state)) return r
      await wait(120)
    }
    throw Error('workflow timed out')
  }
  const run = await awaitRun(evt.run_ids[0])
  assert.equal(run.state, 'succeeded')
  assert.equal((await call(event)).label, 'infra')
  assert.equal(run.trace.filter((t) => t.outcome === 'retry').length, 1)
  const sink = readdirSync(sinkDir)
  assert.equal(sink.length, 1)
  assert.deepEqual(JSON.parse(readFileSync(sinkDir + '/' + sink[0], 'utf8')), preview.planned_notice)
  const dry = await call(
    event + '/replays',
    'POST',
    { mode: 'dry_run', version_id: version.version_id, inference: 'recorded', reason: 'test_change' },
    idem(),
    202,
  )
  assert.equal(dry.dry_run, true)
  assert.equal((await call(event)).run_ids.length, 2)
  assert.deepEqual(readdirSync(sinkDir), sink)
  const passed = await send(url, { ...fixture, kind: 'build.passed' })
  const pass = await call('/v1/events/' + ((await passed.json()) as any).receipt_id)
  assert.equal((await awaitRun(pass.run_ids[0])).state, 'skipped')
  const rule = '/v1/drafts/' + draft.id
  const pr = await call(rule + '/simulate', 'POST', { fixture, mock_label: 'test' }, match(1))
  await review.call(
    rule + '/publish',
    'POST',
    { test_digest: pr.test_digest, endpoint_revision: 2 },
    { ...match(1), ...idem() },
    201,
  )
  const restored = await review.call(
    e + '/activate',
    'POST',
    { version_id: version.version_id },
    { ...match(3), ...idem() },
  )
  assert.equal(restored.version, 1)
  console.log(
    'PASS lost acknowledgement, stable effect key, one notice, dry replay, skipped branch and version rollback',
  )
  const purge = await call(event, 'DELETE', null, idem(), 202)
  assert.equal((await call('/v1/jobs/' + purge.job_id)).state, 'complete')
  await call(event, 'GET', null, {}, 404)
  assert.equal(readdirSync(sinkDir).length, 0)
  await tx('sandbox', (c) => c.query('UPDATE events SET erased=false WHERE id=$1', [evt.event.id]))
  await maintenance(true)
  await call(event, 'GET', null, {}, 404)
  await tx('sandbox', (c) =>
    c.query("UPDATE events SET received_at=now()-interval '25 hours' WHERE id=$1", [eid]),
  )
  assert.equal((await call('/v1/events/' + eid)).projection, undefined)
  const revoked = await fetch(origins.console + l + '/stream?after=8', {
    headers: o.headers,
    signal: AbortSignal.timeout(10000),
  })
  const rr = revoked.body!.getReader()
  await rr.read()
  const s = settings()
  s.users.observer.disabled = true
  writeFileSync(dir + '/private.json', JSON.stringify(s))
  while (!(await rr.read()).done) {}
  await o.call(base, 'GET', null, {}, 401)
  assert.ok(!readFileSync(dir + '/postgres.log', 'utf8').includes(marker))
  await tx('sandbox', (c) =>
    c.query("UPDATE endpoints SET expires_at=now()-interval '1 second' WHERE id=$1", [lab.endpoint.id]),
  )
  assert.equal((await fetch(rot.write_url)).status, 404)
  console.log('PASS resumed feed, reset cursor, expired route, private CLI sender and live revocation')
  console.log('PASS purge, erasure after restore simulation, retention, and session revocation')
}
try {
  await suite()
} finally {
  await Promise.all([db.end(), work.end(), intake.end()])
}
