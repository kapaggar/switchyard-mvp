import { cpuPlan, propose, classify, mode } from '../server/model.ts'
import { plans, compile, verifySuite } from '../server/workflow.ts'
import { wait } from '../server/util.ts'
import { prompts } from '../tests/prompts.ts'
if (mode === 'off') throw Error('Use cpu or a configured private vllm profile.')
const timings = { author: [] as number[], labels: [] as number[] }
const p95 = (xs: number[]) => Number(xs.sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1].toFixed(3))
let correct = 0,
  rejected = 0,
  invalid = 0,
  pairsPassing = 0,
  labels = 0
for (const [index, x] of prompts().entries()) {
  if (mode !== 'cpu' && index >= 8) await wait(5100)
  const start = performance.now()
  try {
    const base = x.revise ? plans.triage : undefined
    const result =
      mode === 'cpu' ? cpuPlan(x.instruction, base) : await propose(x.instruction, base, 'offline_evaluation')
    const nodes = compile(result)
    verifySuite(result)
    const enabled = nodes.some((s) => s.op === 'classify'),
      send = nodes.some((s) => s.op === 'send')
    if (enabled === x.ai && send === x.send) correct++
    else console.log(JSON.stringify({ case: index + 1, expected: [x.ai, x.send], observed: [enabled, send] }))
  } catch {
    rejected++
    console.log(JSON.stringify({ case: index + 1, rejected: true }))
  }
  timings.author.push(performance.now() - start)
}
const pairs = new Map<string, any>()
for (let i = 0; i < 200; i++) {
  const stage = ['integration', 'package', 'unit'][i % 3]
  const signal = ['assertion', 'timeout', 'runner_offline', 'other'][i % 4]
  const expected = signal === 'assertion' ? 'test' : signal === 'runner_offline' ? 'infra' : 'unknown'
  const index = stage + '/' + signal
  const row = pairs.get(index) || { stage, signal, expected, trials: 0, matches: 0 }
  const start = performance.now()
  const result: any = await classify({ stage, signal }, 5000)
  timings.labels.push(performance.now() - start)
  row.trials++
  if (!result) invalid++
  if (result?.label === expected) {
    row.matches++
    labels++
  }
  pairs.set(index, row)
}
for (const r of pairs.values()) {
  if (r.matches / r.trials >= 0.95) pairsPassing++
  console.log(JSON.stringify(r))
}
console.log(
  JSON.stringify({
    mode,
    profile: mode === 'cpu' ? 'cpu-v1' : process.env.MODEL_ID,
    correct,
    rejected,
    labels,
    invalid,
    pairsPassing,
    author_p95_ms: p95(timings.author),
    classification_p95_ms: p95(timings.labels),
  }),
)
if (correct < 45 || pairsPassing < 11) process.exitCode = 1
