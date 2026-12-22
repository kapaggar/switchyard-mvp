import { session, alive } from './auth.ts'
import { id, isId, digest, slug, requireIt, exact, token, stable, wait } from './util.ts'
import {
  origins,
  env,
  addr,
  loopback,
  hosted,
  publicHost,
  ports,
  cfg,
  db,
  role,
  command,
  mac,
  one,
  revision,
  open,
  policy,
  tx,
  feed,
  audit,
} from './core.ts'
import { propose, mode } from './model.ts'
import { compile, verifySuite, simulate, plans, buildValid } from './workflow.ts'
import { erase } from './maintenance.ts'
import { Webhook } from 'standardwebhooks'
const endpoint = ({ id, name, purpose, profile, capture, ack_status, expires_at, active, revision }) => ({
  id,
  name,
  purpose,
  profile,
  capture,
  ack_status,
  expires_at,
  active,
  revision,
})
const envelope = ({
  id,
  endpoint_id,
  received_at,
  method,
  media,
  bytes,
  outcome,
  duplicates,
  verified,
  ack_status,
  workflow_state,
}) => ({
  id,
  endpoint_id,
  received_at,
  method,
  media,
  bytes,
  outcome,
  duplicates,
  verified,
  ack_status,
  workflow_state,
})
const draft = ({ id, revision, plan }) => ({ id, revision, plan })
const run = ({ run_id, event_id, version_id, state, trace, dry_run }) => ({
  run_id,
  event_id,
  version_id,
  state,
  trace,
  dry_run,
})
const url = (ep: any, t: string) =>
  ep.profile === 'lab' ? origins.lab + '/lab/' + t : origins.signed + '/h/' + t
const evidence = (d: any, ep: any) =>
  mac(stable([d.id, d.revision, d.plan, ep.id, ep.revision, policy, verifySuite(d.plan)]))
const active = (ep: any) => requireIt(ep.active && +ep.expires_at > Date.now(), 409, 'inactive')
const canPlan = (ep: any) =>
  requireIt(ep.profile === 'standard-v1' && ep.capture === 'build_v1', 422, 'signed_build_only')
const liveEvent = " NOT erased AND received_at > now()-interval '7 days' "
const getEndpoint = (c: any, k: string, lock = false) =>
  one(c, 'SELECT * FROM endpoints WHERE id=$1' + (lock ? ' FOR UPDATE' : ''), [k])
export function api(app: any) {
  const e = '/v1/endpoints/:eid',
    v = '/v1/events/:event',
    d = '/v1/drafts/:draft'
  function route(method: string, path: string, roles: string, fn: any, status = 200, idem = false) {
    app.route({
      method,
      url: path,
      handler: async (req, res) => {
        const u = await session(req)
        role(u, ...roles.split(' '))
        for (const param of Object.values(req.params)) requireIt(isId(param), 404, 'not_found')
        const result = await tx(u.ws, async (c) => {
          const call = () => fn({ u, c, p: req.params, q: req.query, b: req.body, req })
          return idem ? command(c, u, req, call) : call()
        })
        return res.code(status).send(result)
      },
    })
  }
  route('GET', '/v1/endpoints', 'viewer', async ({ c }) =>
    (await c.query('SELECT * FROM endpoints ORDER BY created_at DESC')).rows.map(endpoint),
  )
  route('GET', e, 'viewer', async ({ c, p }) => endpoint(await getEndpoint(c, p.eid)))
  route(
    'POST',
    '/v1/endpoints',
    'editor',
    async ({ c, u, b }) => {
      exact(b, ['name', 'purpose', 'profile', 'capture', 'ack_status', 'expires_at'], ['key_alias'])
      const lab = b.profile === 'lab'
      requireIt(
        slug(b.name) &&
          ['inspection', 'build_test'].includes(b.purpose) &&
          [200, 202, 204].includes(b.ack_status) &&
          typeof b.expires_at === 'string' &&
          Date.parse(b.expires_at) > Date.now() &&
          Date.parse(b.expires_at) < Date.now() + 31 * 86400000,
      )
      requireIt(
        lab
          ? !b.key_alias && ['metadata', 'synthetic_preview'].includes(b.capture)
          : b.profile === 'standard-v1' &&
              ['metadata', 'build_v1'].includes(b.capture) &&
              slug(b.key_alias) &&
              Object.hasOwn(cfg.spaces[u.ws].keys, b.key_alias),
      )
      const raw = token(),
        hash = digest(raw)
      await c.query('INSERT INTO lookup VALUES ($1,$2)', [hash, u.ws])
      const ep = await one(
        c,
        `INSERT INTO endpoints(space,id,owner_name,name,profile,purpose,capture,ack_status,expires_at,route,suffix,key_alias) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [
          u.ws,
          id(),
          u.name,
          b.name,
          b.profile,
          b.purpose,
          b.capture,
          b.ack_status,
          b.expires_at,
          hash,
          raw.slice(-4),
          b.key_alias || null,
        ],
      )
      await audit(c, u, 'issued', ep.id)
      return { endpoint: endpoint(ep), write_url: url(ep, raw) }
    },
    201,
  )
  route('GET', e + '/info', 'viewer', async ({ c, u, p }) => {
    const ep = await getEndpoint(c, p.eid)
    return {
      owner: ep.owner_name,
      suffix: ep.suffix,
      active_version: ep.active_version,
      key_alias: u.roles.includes('editor') ? ep.key_alias : undefined,
    }
  })
  route('PATCH', e, 'operator', async ({ u, c, p, b, req }) => {
    exact(b, ['active'])
    requireIt(typeof b.active === 'boolean')
    revision(req, await getEndpoint(c, p.eid, true))
    const ep = await one(c, 'UPDATE endpoints SET active=$1,revision=revision+1 WHERE id=$2 RETURNING *', [
      b.active,
      p.eid,
    ])
    await audit(c, u, b.active ? 'resumed' : 'paused', ep.id)
    return endpoint(ep)
  })
  route(
    'POST',
    e + '/rotate',
    'operator',
    async ({ u, c, p, req }) => {
      const ep = await getEndpoint(c, p.eid, true)
      revision(req, ep)
      const raw = token(),
        hash = digest(raw)
      await c.query('DELETE FROM lookup WHERE hash=$1', [ep.route])
      await c.query('INSERT INTO lookup VALUES ($1,$2)', [hash, u.ws])
      const updated = await one(
        c,
        'UPDATE endpoints SET route=$1,suffix=$2,revision=revision+1 WHERE id=$3 RETURNING *',
        [hash, raw.slice(-4), p.eid],
      )
      await audit(c, u, 'rotated', ep.id)
      return { endpoint: endpoint(updated), write_url: url(ep, raw) }
    },
    201,
  )
  route('GET', e + '/events', 'viewer', async ({ c, p, q, u }) => {
    const ep = await getEndpoint(c, p.eid),
      n = Number(q.limit || 50)
    requireIt(Number.isInteger(n) && n > 0 && n <= 100)
    const args: any[] = [p.eid],
      where = ['endpoint_id=$1', liveEvent]
    if (q.outcome) where.push('outcome=$' + args.push(q.outcome))
    if (q.since) {
      requireIt(Number.isFinite(Date.parse(q.since)))
      where.push('received_at>=$' + args.push(q.since))
    }
    if (q.label) {
      role(u, 'inspector')
      where.push("received_at>now()-interval '24 hours' AND label=$" + args.push(q.label))
    }
    if (q.cursor) {
      requireIt(isId(q.cursor))
      where.push(
        '(received_at,id)<(SELECT received_at,id FROM events WHERE endpoint_id=$1 AND id=$' +
          args.push(q.cursor) +
          ')',
      )
    }
    const rows = (
      await c.query(
        `SELECT id,endpoint_id,received_at,method,media,bytes,outcome,duplicates,verified,ack_status,workflow_state FROM events WHERE ${where.join(' AND ')} ORDER BY received_at DESC,id DESC LIMIT ${n + 1}`,
        args,
      )
    ).rows
    return {
      items: rows.slice(0, n).map(envelope),
      next_cursor: rows.length > n ? rows[n - 1].id : null,
      feed_cursor: Number(ep.seq),
    }
  })
  app.get(e + '/stream', async (req, res) => {
    const u = await session(req)
    role(u, 'viewer')
    const eid = req.params.eid
    let cursor = Number(req.headers['last-event-id'] ?? req.query.after ?? 0)
    requireIt(isId(eid) && Number.isSafeInteger(cursor) && cursor >= 0)
    await tx(u.ws, (c) => getEndpoint(c, eid))
    res.hijack()
    const out = res.raw
    out.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    })
    out.write(': open\n\n')
    let last = Date.now()
    try {
      while (!out.destroyed && (await alive(u))) {
        const rows = await tx(u.ws, async (c) => {
          const ep = await one(c, 'SELECT seq FROM endpoints WHERE id=$1', [eid])
          if (Number(ep.seq) === cursor) return []
          const feed = (
            await c.query(
              "SELECT seq,event_id,kind FROM feed WHERE endpoint_id=$1 AND seq>$2 AND created_at>now()-interval '1 hour' ORDER BY seq LIMIT 100",
              [eid, cursor],
            )
          ).rows
          return !feed.length || Number(feed[0].seq) !== cursor + 1 ? [{ kind: 'reset', seq: ep.seq }] : feed
        })
        for (const r of rows) {
          cursor = Number(r.seq)
          if (
            !out.write(
              'id: ' + cursor + '\ndata: ' + JSON.stringify({ type: r.kind, id: r.event_id }) + '\n\n',
            )
          )
            return
        }
        if (Date.now() - last >= 15000) {
          out.write(': heartbeat\n\n')
          last = Date.now()
        }
        await wait(rows.length >= 100 ? 1 : 450)
      }
    } catch {
    } finally {
      out.end()
    }
  })
  route('GET', v, 'viewer', async ({ c, u, p }) => {
    const a = await one(c, 'SELECT * FROM events WHERE id=$1 AND ' + liveEvent, [p.event])
    const runs = (
      await c.query('SELECT run_id FROM runs WHERE event_id=$1 ORDER BY created_at DESC', [a.id])
    ).rows.map((r) => r.run_id)
    let data: any = {}
    if (u.roles.includes('inspector') && a.projection && Date.now() - a.received_at.getTime() < 86400000) {
      data = open(u.ws, a.id, a.projection)
      if (['infra', 'test', 'unknown'].includes(a.label)) data.label = a.label
      await audit(c, u, 'projection_read', a.id)
    }
    return { event: envelope(a), run_ids: runs, truncated: false, ...data }
  })
  route('DELETE', v, 'operator', async ({ c, u, p }) => erase(c, u, p.event), 202, true)
  route('GET', '/v1/jobs/:job', 'operator', async ({ c, p }) => {
    const row = await one(c, 'SELECT job_id FROM purges WHERE job_id=$1', [p.job])
    return { ...row, state: 'complete' }
  })
  const save = async (c, u, ep, plan, contributors) => {
    canPlan(ep)
    compile(plan)
    const row = await one(
      c,
      'INSERT INTO drafts(space,id,endpoint_id,contributors,plan) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [u.ws, id(), ep.id, contributors, plan],
    )
    await audit(c, u, 'draft_created', row.id)
    return draft(row)
  }
  route(
    'POST',
    e + '/drafts',
    'editor',
    async ({ c, u, p, b }) => save(c, u, await getEndpoint(c, p.eid), b, [u.name]),
    201,
  )
  route('GET', e + '/drafts', 'editor reviewer', async ({ c, p }) => {
    await getEndpoint(c, p.eid)
    return (
      await c.query('SELECT * FROM drafts WHERE endpoint_id=$1 ORDER BY created_at DESC', [p.eid])
    ).rows.map(draft)
  })
  app.post(e + '/suggestions', async (req, res) => {
    const u = await session(req)
    role(u, 'editor')
    const b = req.body,
      eid = req.params.eid
    exact(b, ['instruction'], ['base_draft_id', 'base_revision'])
    requireIt((b.base_draft_id === undefined) === (b.base_revision === undefined))
    const load = async (c) => {
      const ep = await getEndpoint(c, eid)
      canPlan(ep)
      const prior = b.base_draft_id
        ? await one(c, 'SELECT * FROM drafts WHERE endpoint_id=$1 AND id=$2', [eid, b.base_draft_id])
        : null
      if (prior) requireIt(prior.revision === b.base_revision, 412, 'stale_revision')
      return { ep, prior }
    }
    const { prior } = await tx(u.ws, load)
    const start = Date.now()
    const plan = await propose(b.instruction, prior?.plan, u.name)
    requireIt(await alive(u), 401, 'sign_in')
    const saved = await tx(u.ws, async (c) => {
      const { ep } = await load(c)
      const result = await save(c, u, ep, plan, [...new Set([...(prior?.contributors || []), u.name])])
      await audit(c, u, 'suggestion', result.id, { mode, policy, ms: Date.now() - start })
      return result
    })
    return res.code(201).send(saved)
  })
  route('GET', e + '/review', 'editor reviewer', async ({ c, p }) => {
    await getEndpoint(c, p.eid)
    const contributors = (await c.query('SELECT id,contributors FROM drafts WHERE endpoint_id=$1', [p.eid]))
      .rows
    return {
      contributors: Object.fromEntries(contributors.map((x) => [x.id, x.contributors])),
      policy: policy.slice(0, 12),
      model: env.MODEL_ID || mode,
      connector: 'local-qa-sink-v1',
    }
  })
  route('GET', d, 'editor reviewer', async ({ c, p }) =>
    draft(await one(c, 'SELECT * FROM drafts WHERE id=$1', [p.draft])),
  )
  route('PUT', d, 'editor', async ({ c, u, p, b, req }) => {
    compile(b)
    const old = await one(c, 'SELECT * FROM drafts WHERE id=$1 FOR UPDATE', [p.draft])
    revision(req, old)
    const row = await one(
      c,
      'UPDATE drafts SET plan=$1,contributors=$2,evidence=NULL,revision=revision+1 WHERE id=$3 RETURNING *',
      [b, [...new Set([...old.contributors, u.name])], p.draft],
    )
    await audit(c, u, 'draft_edited', p.draft)
    return draft(row)
  })
  route('POST', d + '/simulate', 'editor reviewer', async ({ c, u, p, b, req }) => {
    exact(b, ['fixture', 'mock_label'])
    requireIt(buildValid(b.fixture) && ['infra', 'test', 'unknown', 'timeout'].includes(b.mock_label))
    const row = await one(c, 'SELECT * FROM drafts WHERE id=$1 FOR UPDATE', [p.draft])
    revision(req, row)
    const ep = await getEndpoint(c, row.endpoint_id)
    const preview = simulate(row.plan, b.fixture, b.mock_label === 'timeout' ? null : { label: b.mock_label })
    const test_digest = evidence(row, ep)
    await c.query('UPDATE drafts SET evidence=$1 WHERE id=$2', [test_digest, p.draft])
    await audit(c, u, 'simulated', p.draft, { test_digest })
    return {
      trace: preview.trace,
      test_digest,
      ...(preview.planned_notice ? { planned_notice: preview.planned_notice } : {}),
    }
  })
  route(
    'POST',
    d + '/publish',
    'reviewer',
    async ({ u, c, b, p, req }) => {
      exact(b, ['test_digest', 'endpoint_revision'])
      const row = await one(c, 'SELECT * FROM drafts WHERE id=$1 FOR UPDATE', [p.draft])
      revision(req, row)
      requireIt(!row.contributors.includes(u.name), 403, 'self_approval')
      const ep = await getEndpoint(c, row.endpoint_id, true)
      active(ep)
      requireIt(
        ep.revision === b.endpoint_revision &&
          row.evidence &&
          row.evidence === b.test_digest &&
          row.evidence === evidence(row, ep),
        409,
        'retest_required',
      )
      const key = id()
      const ver = await one(
        c,
        `INSERT INTO versions(version_id,space,endpoint_id,version,plan,reviewer,contributors,policy,digest)
    SELECT $1,$2,$3,coalesce(max(version),0)+1,$4,$5,$6,$7,$8 FROM versions WHERE endpoint_id=$3 RETURNING version`,
        [key, u.ws, ep.id, row.plan, u.name, row.contributors, policy, row.evidence],
      )
      await c.query('UPDATE endpoints SET active_version=$1,revision=revision+1 WHERE id=$2', [key, ep.id])
      await audit(c, u, 'published', key, { digest: row.evidence, policy })
      return { version_id: key, version: ver.version, active: true }
    },
    201,
    true,
  )
  route('GET', e + '/versions', 'viewer', async ({ c, p }) => {
    const ep = await getEndpoint(c, p.eid)
    return (
      await c.query('SELECT version_id,version FROM versions WHERE endpoint_id=$1 ORDER BY version DESC', [
        ep.id,
      ])
    ).rows.map((r) => ({ ...r, active: r.version_id === ep.active_version }))
  })
  route('GET', e + '/versions/:ver', 'reviewer editor', async ({ c, p }) =>
    one(c, 'SELECT plan,policy,version FROM versions WHERE endpoint_id=$1 AND version_id=$2', [p.eid, p.ver]),
  )
  route(
    'POST',
    e + '/activate',
    'reviewer',
    async ({ u, c, b, p, req }) => {
      exact(b, ['version_id'])
      const ep = await getEndpoint(c, p.eid, true)
      revision(req, ep)
      const ver = await one(c, 'SELECT * FROM versions WHERE version_id=$1 AND endpoint_id=$2', [
        b.version_id,
        ep.id,
      ])
      requireIt(!ver.contributors.includes(u.name) && ver.policy === policy, 403, 'activation_denied')
      verifySuite(ver.plan)
      await c.query('UPDATE endpoints SET active_version=$1,revision=revision+1 WHERE id=$2', [
        ver.version_id,
        ep.id,
      ])
      await audit(c, u, 'activated', ver.version_id)
      return { version_id: ver.version_id, version: ver.version, active: true }
    },
    200,
    true,
  )
  route('GET', '/v1/runs/:run', 'viewer', async ({ c, p }) =>
    run(
      await one(
        c,
        `SELECT r.* FROM runs r JOIN events ev ON ev.id=r.event_id WHERE r.run_id=$1 AND NOT ev.erased AND ev.received_at>now()-interval '7 days'`,
        [p.run],
      ),
    ),
  )
  route('GET', '/v1/runs/:run/parent', 'viewer', async ({ c, p }) =>
    one(
      c,
      'SELECT r.parent FROM runs r JOIN events ev ON ev.id=r.event_id WHERE r.run_id=$1 AND ' + liveEvent,
      [p.run],
    ),
  )
  route(
    'POST',
    v + '/replays',
    'operator',
    async ({ c, u, p, b }) => {
      exact(b, ['mode', 'version_id', 'inference', 'reason'])
      requireIt(
        b.mode === 'dry_run' &&
          ['recorded', 'mock_unknown'].includes(b.inference) &&
          ['test_change', 'investigate_failure'].includes(b.reason),
      )
      const a = await one(c, 'SELECT * FROM events WHERE id=$1', [p.event])
      const ep = await getEndpoint(c, a.endpoint_id, true)
      active(ep)
      canPlan(ep)
      const event = await one(c, 'SELECT * FROM events WHERE id=$1 FOR UPDATE', [a.id])
      requireIt(
        !event.erased &&
          event.verified &&
          event.projection &&
          Date.now() - event.received_at.getTime() < 86400000,
        410,
        'expired',
      )
      const ver = await one(c, 'SELECT * FROM versions WHERE version_id=$1 AND endpoint_id=$2', [
        b.version_id,
        ep.id,
      ])
      const parent = (await c.query('SELECT * FROM runs WHERE event_id=$1 AND NOT dry_run', [a.id])).rows[0]
      const label = b.inference === 'recorded' ? parent?.inference || 'unknown' : 'unknown'
      const result = simulate(ver.plan, open(u.ws, a.id, event.projection).projection, { label })
      const row = await one(
        c,
        `INSERT INTO runs(run_id,space,event_id,version_id,dry_run,parent,state,trace) VALUES($1,$2,$3,$4,true,$5,$6,$7) RETURNING *`,
        [
          id(),
          u.ws,
          a.id,
          ver.version_id,
          parent?.run_id || null,
          result.status,
          JSON.stringify(result.trace),
        ],
      )
      await audit(c, u, 'dry_replay', row.run_id, { parent: parent?.run_id, reason: b.reason })
      await feed(c, ep.id, a.id, 'replay')
      return run(row)
    },
    202,
    true,
  )
  route('GET', '/v1/operations', 'operator reviewer', async ({ c }) => ({
    receipts: await one(
      c,
      "SELECT count(*)::int AS total,coalesce(sum(duplicates),0)::int AS duplicates FROM events WHERE NOT erased AND received_at>now()-interval '7 days'",
    ),
    audit: (await c.query('SELECT at,actor,action,resource FROM audit ORDER BY at DESC LIMIT 40')).rows,
    runs: (await c.query('SELECT state,count(*)::int AS count FROM runs GROUP BY state')).rows,
    deliveries: (await c.query('SELECT status,count(*)::int AS count FROM effects GROUP BY status')).rows,
    ready_age: (
      await one(
        c,
        "SELECT coalesce(extract(epoch FROM now()-min(available_at)),0)::int AS seconds FROM runs WHERE state='ready'",
      )
    ).seconds,
  }))
  // A synthetic, fixed fixture can be sent from the one-time display. No caller-chosen network target.
  app.post(e + '/sample', async (req, res) => {
    const u = await session(req)
    role(u, 'editor')
    const { route, fixture } = req.body
    requireIt(typeof route === 'string' && /^[A-Za-z0-9_-]{32}$/.test(route) && buildValid(fixture))
    const ep = await tx(u.ws, (c) => getEndpoint(c, req.params.eid))
    requireIt(digest(route) === ep.route, 404, 'not_found')
    const body = JSON.stringify(fixture),
      time = new Date(),
      mid = id()
    const lab = ep.profile === 'lab',
      origin = lab ? origins.lab : origins.signed
    const headers: any = { 'content-type': 'application/json' }
    if (!lab)
      Object.assign(headers, {
        'webhook-id': mid,
        'webhook-timestamp': String(Math.floor(+time / 1000)),
        'webhook-signature': new Webhook(cfg.spaces[u.ws].keys[ep.key_alias]).sign(mid, time, body),
      })
    const { request } = await import('node:http')
    const status: number = await new Promise((resolve, reject) => {
      const client = request(
        {
          hostname: loopback,
          port: hosted ? ports.console : lab ? ports.lab : ports.signed,
          path: (lab ? '/lab/' : '/h/') + route,
          method: 'POST',
          headers: { ...headers, host: hosted ? publicHost || new URL(origin).host : new URL(origin).host },
          signal: AbortSignal.timeout(6000),
        },
        (r) => {
          r.resume()
          resolve(r.statusCode || 503)
        },
      )
      client.on('error', reject)
      client.end(body)
    })
    requireIt(status < 300, status, 'sample_failed')
    return { status }
  })
}
