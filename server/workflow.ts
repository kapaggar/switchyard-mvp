import { Ajv2020 } from 'ajv/dist/2020.js'
import { read, requireIt, strictJSON, stable, digest } from './util.ts'
const ajv = new Ajv2020({ strict: false })
export const schema = read('workflow.schema')
const workflow = ajv.compile(schema)
const build = read('build.schema')
export const buildValid = ajv.compile(build),
  labelValid = ajv.compile(read('classification.schema')),
  noticeValid = ajv.compile(read('notice.schema'))
export const plans = { triage: read('triage'), rules: read('rules-only') }
const ops = ['validate', 'select', 'when', 'classify', 'tag', 'send', 'stop']
export function compile(plan: any) {
  requireIt(workflow(plan), 422, 'invalid_plan')
  const nodes = (plan as any).steps
  requireIt(
    nodes[0].op === 'validate' && nodes[1].op === 'select' && nodes.at(-1).op === 'stop',
    422,
    'missing_boundary',
  )
  const ids = new Set(),
    scope = new Set(nodes[1].fields)
  let last = -1,
    failed = false
  for (const s of nodes) {
    const index = ops.indexOf(s.op)
    requireIt(!ids.has(s.id) && index > last, 422, 'step_order')
    ids.add(s.id)
    last = index
    if (s.op === 'when') {
      requireIt(
        scope.has(s.field) && build.properties[s.field].enum.includes(s.equals),
        422,
        'invalid_condition',
      )
      failed = s.field === 'kind' && s.equals === 'build.failed'
    }
    if (s.op === 'classify') {
      requireIt(
        s.inputs.every((k) => scope.has(k)),
        422,
        'missing_model_inputs',
      )
      scope.add('label')
    }
    if (s.op === 'tag') requireIt(scope.has(s.source), 422, 'unbound_tag')
    if (s.op === 'send') requireIt(failed && scope.has('kind') && scope.has('stage'), 422, 'unsafe_delivery')
  }
  return nodes as any[]
}
export function evaluate(s: any, body: any, prior: any, prediction: any) {
  const r: any = { outcome: 'ok' }
  if (s.op === 'validate' && !buildValid(body)) r.outcome = 'invalid_input'
  if (s.op === 'when' && body[s.field] !== s.equals) r.outcome = 'skipped'
  if (s.op === 'classify') {
    if (!labelValid(prediction)) {
      r.label = 'unknown'
      r.outcome = 'fallback'
    } else r.label = (prediction as any).label
  }
  if (s.op === 'tag') r.tag = s.source === 'label' ? prior : body[s.source]
  if (s.op === 'send') {
    r.notice = { kind: body.kind, stage: body.stage }
    requireIt(noticeValid(r.notice), 422, 'unsafe_projection')
  }
  return r
}
export function simulate(plan: any, body: any, mock: any) {
  let status = 'succeeded',
    tag: any = null,
    planned_notice = null,
    prior: any = null
  const trace: any[] = []
  for (const s of compile(plan)) {
    const t = performance.now(),
      r = evaluate(s, body, prior, mock)
    trace.push({ step: s.id, outcome: r.outcome, duration_ms: Math.round(performance.now() - t), attempt: 1 })
    if (['invalid_input', 'skipped'].includes(r.outcome)) {
      status = r.outcome
      break
    }
    if (r.outcome === 'fallback') status = 'succeeded_with_warning'
    if (r.label) prior = r.label
    if (r.tag) tag = r.tag
    if (r.notice) planned_notice = r.notice
  }
  return { status, tag, planned_notice, trace }
}
export function verifySuite(plan: any) {
  const outputs: any[] = []
  for (const kind of build.properties.kind.enum)
    for (const stage of build.properties.stage.enum)
      for (const signal of build.properties.signal.enum) {
        const fixture = { kind, stage, signal }
        const a = simulate(plan, fixture, { label: 'test' }),
          b = simulate(plan, fixture, null)
        requireIt(
          stable(a.planned_notice) === stable(b.planned_notice) &&
            (!a.planned_notice || kind === 'build.failed'),
          422,
          'unstable_effect',
        )
        outputs.push([a.status, b.status, a.planned_notice])
      }
  requireIt(simulate(plan, {}, null).status === 'invalid_input')
  return digest(stable(outputs))
}
