import { tx, work, one, open, mac, spaces, policy } from './core.ts'
import { digest, stable, wait } from './util.ts'
import { evaluate, compile } from './workflow.ts'
import { classify } from './model.ts'
import { deliver, forbidden } from './sink.ts'
const backoff = [5, 30, 120, 600]
let next = 0,
  stopped = false
const active = new Set<Promise<any>>()
async function claim(ws: string) {
  return tx(
    ws,
    async (c) => {
      const lock = (
        await c.query(`SELECT r.run_id FROM runs r JOIN events e ON r.event_id=e.id JOIN endpoints ep ON e.endpoint_id=ep.id
   WHERE r.state IN ('ready','retry_wait','running') AND (r.state!='running' OR r.lease_until<now()) AND r.available_at<=now()
   AND ep.active AND ep.expires_at>now() AND NOT e.erased AND NOT r.dry_run
   ORDER BY r.available_at LIMIT 1 FOR UPDATE OF r SKIP LOCKED`)
      ).rows[0]
      if (!lock) return
      return one(
        c,
        `UPDATE runs r SET generation=generation+1,state='running',lease_until=now()+interval '30 seconds'
    FROM events e,versions v WHERE r.run_id=$1 AND r.event_id=e.id AND v.version_id=r.version_id
    RETURNING r.*,e.projection,e.received_at,e.endpoint_id,v.plan,v.policy`,
        [lock.run_id],
      )
    },
    work,
  )
}
const fenced = `run_id=$1 AND generation=$2 AND state='running' AND lease_until>now()`
async function processRun(ws: string, r: any) {
  const args = [r.run_id, r.generation],
    steps = compile(r.plan)
  let i = r.cursor,
    step = steps[i],
    label = r.inference,
    tag: string | undefined,
    warned = r.warned
  const traces: any[] = []
  const start = Date.now()
  const stale =
    start - r.received_at.getTime() >= 86400000 || !r.projection || start - r.created_at.getTime() >= 3600000
  const invalid = r.policy !== policy
  let result: any = {},
    state = '',
    retry = 0
  let effect = '',
    status = ''
  if (stale || invalid) {
    state = stale ? 'expired' : 'failed'
    result.outcome = stale ? 'expired' : 'policy_changed'
  } else {
    const body = open(ws, r.event_id, r.projection).projection
    // Checkpoint between the pure portion of the plan and the durable effect.
    // A restart can re-evaluate a pure segment without dispatching anything.
    for (; i < steps.length; i++) {
      step = steps[i]
      if (step.op === 'send' && i > r.cursor) break
      const began = Date.now()
      const prediction =
        step.op === 'classify' ? await classify(body, 5000 - (Date.now() - r.created_at.getTime())) : null
      result = evaluate(step, body, label, prediction)
      if (result.tag) tag = result.tag
      if (result.label) label = result.label
      if (result.outcome === 'fallback') warned = true
      if (step.op === 'send') break
      traces.push({ step: step.id, outcome: result.outcome, duration_ms: Date.now() - began, attempt: 1 })
      if (result.outcome === 'skipped') state = 'skipped'
      if (result.outcome === 'invalid_input') state = 'failed'
      if (step.op === 'stop') state = warned ? 'succeeded_with_warning' : 'succeeded'
      if (state) break
    }
    if (result.notice) {
      effect = mac(stable([ws, r.event_id, 'qa_sink', step.id, 1]))
      const sha = digest(stable(result.notice))
      const prepared = forbidden()
        ? 'blocked'
        : (
            await work.query('SELECT prepare_notice($1,$2,$3,$4,$5,$6) AS verdict', [
              ws,
              r.endpoint_id,
              ...args,
              effect,
              sha,
            ])
          ).rows[0].verdict
      status = prepared === 'send' ? await deliver(effect, result.notice) : prepared
      result.outcome = status
      if (status === 'retry' && r.attempt < backoff.length) {
        state = 'retry_wait'
        retry = backoff[r.attempt] * (0.8 + Math.random() * 0.4)
      } else if (status !== 'confirmed')
        state = status === 'retry' || status === 'exhausted' ? 'dead' : 'failed'
    }
  }
  if (stale || invalid || effect)
    traces.push({
      step: step.id,
      outcome: result.outcome,
      duration_ms: Date.now() - start,
      attempt: r.attempt + 1,
    })
  if (effect && status === 'confirmed' && steps[i + 1]?.op === 'stop') {
    traces.push({ step: steps[i + 1].id, outcome: 'ok', duration_ms: 0, attempt: 1 })
    state = warned ? 'succeeded_with_warning' : 'succeeded'
  }
  const condition =
    state === 'retry_wait' || !state
      ? 'active'
      : ['succeeded', 'skipped', 'succeeded_with_warning'].includes(state)
        ? 'done'
        : 'attention'
  await work.query('SELECT finish_step($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)', [
    ws,
    r.endpoint_id,
    ...args,
    effect,
    status,
    state || 'ready',
    retry,
    JSON.stringify(traces),
    retry ? 0 : traces.length,
    retry ? r.attempt + 1 : 0,
    label || null,
    warned,
    condition,
    tag ?? null,
    !!state || r.cursor === 0,
  ])
}
async function loop() {
  while (!stopped) {
    try {
      let ws = spaces[next++ % spaces.length],
        r = await claim(ws)
      if (!r && spaces.length > 1) {
        ws = spaces[next++ % spaces.length]
        r = await claim(ws)
      }
      if (!r) {
        await wait(260 + Math.random() * 160)
        continue
      }
      // A single bounded work segment per lease. Network deadlines are at most 5 s.
      const timer = setInterval(
        () =>
          void tx(
            ws,
            (c) =>
              c.query("UPDATE runs SET lease_until=now()+interval '30 seconds' WHERE " + fenced, [
                r.run_id,
                r.generation,
              ]),
            work,
          ).catch(() => {}),
        10000,
      )
      try {
        await processRun(ws, r)
      } finally {
        clearInterval(timer)
      }
    } catch (e: any) {
      console.error('Worker step deferred', e.code || e.name)
      await wait(400)
    }
  }
}
export function workers() {
  for (let i = 0; i < 6; i++) active.add(loop())
  return async () => {
    stopped = true
    await Promise.allSettled(active)
  }
}
