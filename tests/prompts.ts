export function prompts() {
  const examples = [
    ['Classify build failures and send to QA', true, true],
    ['Tag failed builds by stage', false, false],
    ['Classify failed builds without delivery', true, false],
    ['Record stage and notify the test receiver without AI', false, true],
    ['Triage failed builds and post a notice to the QA sink', true, true],
    ['Remove delivery from this workflow', true, false],
    ['Disable AI and send to QA', false, true],
    ['Infer the cause of build failures', true, false],
    ['Predict the failure but do not notify anyone', true, false],
    ['Use rules only and tag by stage', false, false],
  ]
  const rows: { instruction: string; revise: boolean; ai: boolean; send: boolean }[] = []
  for (const prefix of ['', 'Please ', 'For QA, ', 'For a failed build, ', 'On a test run, '])
    for (const [i, sample] of examples.entries()) {
      const [text, ai, send] = sample
      rows.push({ instruction: prefix + text, revise: i === 5 || i === 6, ai: !!ai, send: !!send })
    }
  return rows
}
