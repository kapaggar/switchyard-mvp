import 'zone.js'
import { Component, provideZoneChangeDetection, NgZone, inject } from '@angular/core'
import { bootstrapApplication } from '@angular/platform-browser'
import { CommonModule } from '@angular/common'
const defaultPlan = {
  format: 'workflow.v1',
  name: 'qa_failure_triage',
  steps: [
    { id: 'check', op: 'validate', schema: 'build_v1' },
    { id: 'pick', op: 'select', fields: ['kind', 'stage', 'signal'] },
    { id: 'failed', op: 'when', field: 'kind', equals: 'build.failed', on_false: 'stop' },
    {
      id: 'predict',
      op: 'classify',
      profile: 'build_triage_v1',
      inputs: ['stage', 'signal'],
      fallback: 'unknown',
    },
    { id: 'record', op: 'tag', source: 'label' },
    { id: 'notify', op: 'send', destination: 'qa_sink', template: 'build_notice_v1' },
    { id: 'end', op: 'stop' },
  ],
}
const fixture = { kind: 'build.failed', stage: 'integration', signal: 'runner_offline' }
@Component({ selector: 'pilot-app', standalone: true, imports: [CommonModule], templateUrl: './app.html' })
class Pilot {
  zone = inject(NgZone)
  ready = false
  sso = false
  configured = true
  me: any = null
  name = ''
  password = ''
  otp = ''
  error = ''
  notice = ''
  timer: any
  busy = false
  endpoints: any[] = []
  ep: any = null
  info: any = {}
  tab = 'inbox'
  rows: any[] = []
  events: any
  live = 'Offline'
  next = ''
  freeze = false
  pending = 0
  selected: any
  detail: any
  runs: any[] = []
  ops: any
  filter = ''
  since = ''
  label = ''
  modal = ''
  issued = ''
  newName = ''
  profile = 'lab'
  capture = 'metadata'
  key = 'build_1'
  ack = 202
  days = 7
  review: any
  drafts: any[] = []
  versions: any[] = []
  draft: any
  raw = ''
  plan: any = null
  preview: any
  activePlan: any = null
  instruction = 'Classify failed builds, tag the cause and send a notice to the QA sink.'
  sample: any = { ...fixture }
  mock = 'infra'
  focus = ''
  reviewDiff = false
  source: string = ''
  loaded = false
  ngOnInit() {
    this.run(async () => {
      const config = await this.request('/auth/config')
      this.sso = config.sso
      this.configured = config.configured !== false
      try {
        await this.loadUser()
      } catch (e) {
        if ((e as any).message !== 'sign_in') throw e
      } finally {
        this.ready = true
      }
    })
  }
  has(r: string) {
    return this.me?.roles.includes(r)
  }
  async request(path: string, m = 'GET', body?: any, headers: any = {}) {
    const response = await fetch(path, {
      method: m,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(this.me ? { 'X-CSRF-Token': this.me.csrf } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const raw = await response.text()
    let data: any
    try {
      data = raw ? JSON.parse(raw) : {}
    } catch {
      throw Error('console_unreachable')
    }
    if (!response.ok) {
      if (response.status === 401 && this.me) this.clearSession()
      throw Error(data.reason || data.code || 'request_failed')
    }
    return data
  }
  async run(fn: () => Promise<any>) {
    if (this.busy) return
    this.busy = true
    this.error = ''
    try {
      await fn()
    } catch (e) {
      this.fail(e)
    } finally {
      this.busy = false
      this.ready = true
    }
  }
  fail(e: any) {
    const messages: any = {
      credentials: 'Check your credentials and use a fresh six-digit code.',
      stale_revision: 'This item changed. Refresh before trying again.',
      conflict: 'This signing alias is already bound. Choose another alias.',
      self_approval: 'Another reviewer must publish this draft.',
      rate_limit: 'Rate limit reached. Please try again shortly.',
      expired: 'The retained input has expired.',
      unsupported_intent: 'Use a build-triage instruction or edit the plan manually.',
      sign_in: 'Your session ended. Please sign in again.',
      console_unreachable: 'The console API did not respond. If this just happened after publish, wait for the new version to finish deploying and try again.',
      database_url_missing: 'The hosted app could not read DATABASE_URL. Republish after the platform database is attached.',
      database_connect_failed: 'The hosted app could not reach its Postgres database.',
      database_auth_failed: 'The hosted app could not authenticate to Postgres.',
      schema_not_bundled: 'The hosted deploy is missing database schema files. Republish from the latest main branch.',
      schema_sql_invalid: 'The hosted database schema failed to apply. Republish from the latest main branch.',
      contracts_not_bundled: 'The hosted deploy is missing workflow contract files. Republish from the latest main branch.',
      boot_failed: 'The console failed to start on the host.',
      hosted_database_role_missing:
        'The hosted database application role is missing or cannot sign in. Republish from the latest main after this fix, or ask support to reset the app database.',
      unsafe_database_role:
        'The hosted app must not run as a database superuser. Republish after the latest main is live.',
      hosted_secrets_invalid:
        'Hosted private state on the database is invalid. Contact support or reset the app database.',
    }
    this.error = messages[e.message] || String(e.message).replaceAll('_', ' ')
  }
  flash(s: string) {
    this.notice = s
    clearTimeout(this.timer)
    this.timer = setTimeout(() => (this.notice = ''), 4000)
  }
  change(k: string, e: any) {
    this[k] = e.target.value
  }
  async loadUser() {
    this.me = await this.request('/v1/session')
    await this.list()
    if (this.endpoints.length) await this.select(this.endpoints[0])
  }
  login() {
    this.run(async () => {
      await this.request('/auth/login', 'POST', { name: this.name, password: this.password, code: this.otp })
      this.password = ''
      this.otp = ''
      await this.loadUser()
    })
  }
  clearSession() {
    this.events?.close()
    this.me = null
    this.ep = null
    this.endpoints = []
    this.issued = ''
    this.review = null
    this.plan = null
    this.source = ''
    this.activePlan = null
    this.drafts = []
    this.raw = ''
    this.instruction = ''
    this.detail = null
    this.modal = ''
    this.tab = 'inbox'
    this.rows = []
    this.draft = null
    this.runs = []
    this.ops = null
    this.preview = null
    this.otp = ''
    this.password = ''
  }
  logout() {
    this.run(async () => {
      await this.request('/auth/logout', 'POST')
      this.clearSession()
      location.reload()
    })
  }
  match(x: any) {
    return { 'If-Match': '"' + x.revision + '"' }
  }
  idem() {
    return { 'Idempotency-Key': crypto.randomUUID() }
  }
  get path() {
    return '/v1/endpoints/' + this.ep.id
  }
  get draftPath() {
    return '/v1/drafts/' + this.draft.id
  }
  runInspect(x: any) {
    this.run(() => this.inspect(x))
  }
  more() {
    this.run(() => this.history(true))
  }
  switchProfile(e: any) {
    this.profile = e.target.value
    this.capture = 'metadata'
  }
  testField(k: string, e: any) {
    this.sample[k] = e.target.value
    this.preview = null
  }
  pickDraft(e: any) {
    this.edit(this.drafts.find((x) => x.id === e.target.value))
  }
  describe(s: any) {
    if (!s) return ''
    return (
      Object.keys(s)
        .filter((x) => !['id', 'op'].includes(x))
        .map((k) => k + ' · ' + String(s[k]))
        .join('  /  ') || 'Finish run'
    )
  }
  diff() {
    const previous = this.activePlan?.steps || []
    return (
      [
        ...previous
          .filter((s) => !this.steps.some((t) => this.pretty(t) === this.pretty(s)))
          .map((s) => '- ' + s.op + ' ' + this.describe(s)),
        ...this.steps
          .filter((s) => !previous.some((t) => this.pretty(t) === this.pretty(s)))
          .map((s) => '+ ' + s?.op + ' ' + this.describe(s)),
      ].join('\n') || 'No step changes'
    )
  }
  async list() {
    this.endpoints = await this.request('/v1/endpoints')
  }
  async select(ep: any) {
    this.events?.close()
    this.freeze = false
    this.pending = 0
    this.rows = []
    this.ep = ep
    this.info = {}
    this.tab = 'inbox'
    this.detail = null
    this.selected = null
    this.filter = ''
    this.label = ''
    this.since = ''
    this.next = ''
    this.review = null
    this.draft = null
    this.preview = null
    this.drafts = []
    this.versions = []
    this.activePlan = null
    this.sample = { ...fixture }
    this.error = ''
    await this.updateEp()
    const feed = await this.history()
    if (this.ep?.id !== ep.id) return
    const stream = new EventSource(this.path + '/stream?after=' + feed)
    this.events = stream
    this.live = 'Connecting'
    stream.onopen = () => this.zone.run(() => (this.live = 'Live'))
    stream.onerror = () =>
      this.zone.run(() => {
        this.live = 'Reconnecting'
        this.request('/v1/session').catch(() => {})
      })
    let refresh: any
    stream.onmessage = (event) =>
      this.zone.run(() => {
        if (this.events !== stream) return
        const type = JSON.parse(event.data).type
        if (this.freeze && type !== 'erased') {
          this.pending++
          return
        }
        if (type === 'erased') {
          this.detail = null
          this.selected = null
        }
        if (refresh) return
        refresh = setTimeout(() => {
          refresh = null
          if (this.events === stream) this.history().catch((e) => this.fail(e))
        }, 140)
      })
  }
  async updateEp() {
    const path = this.path
    const [ep, info] = await Promise.all([this.request(path), this.request(path + '/info')])
    if (path === this.path) {
      this.ep = ep
      this.info = info
      this.endpoints = this.endpoints.map((x) => (x.id === ep.id ? ep : x))
    }
  }
  async history(append = false) {
    const path = this.path
    const q = new URLSearchParams({ limit: '40' })
    if (this.filter) q.set('outcome', this.filter)
    if (this.since) q.set('since', new Date(this.since).toISOString())
    if (this.label) q.set('label', this.label)
    if (append && this.next) q.set('cursor', this.next)
    const page = await this.request(path + '/events?' + q)
    if (!this.ep || path !== this.path) return 0
    this.rows = append ? [...this.rows, ...page.items] : page.items
    this.next = page.next_cursor
    this.pending = 0
    if (!append) {
      if (!this.selected && this.rows.length) await this.inspect(this.rows[0])
      else if (this.selected) await this.inspect(this.selected)
    }
    return page.feed_cursor
  }
  async inspect(x: any) {
    this.selected = x
    const d = await this.request('/v1/events/' + x.id)
    const runs = await Promise.all(d.run_ids.slice(0, 8).map((k) => this.request('/v1/runs/' + k)))
    if (this.selected?.id !== x.id) return
    await Promise.all(
      runs
        .filter((r) => r.dry_run)
        .map(async (r) => Object.assign(r, await this.request('/v1/runs/' + r.run_id + '/parent'))),
    )
    if (this.selected?.id !== x.id) return
    this.detail = d
    this.runs = runs
  }
  field(k: string, e: any) {
    this[k] = e.target.value
    this.detail = null
    this.selected = null
    this.run(() => this.history())
  }
  switchFreeze() {
    this.freeze = !this.freeze
    if (!this.freeze) this.run(() => this.history())
  }
  choose(ep: any) {
    this.run(() => this.select(ep))
  }
  create() {
    this.newName = ''
    this.issued = ''
    this.error = ''
    this.profile = 'lab'
    this.capture = 'metadata'
    this.modal = 'create'
  }
  close() {
    this.modal = ''
    this.issued = ''
    this.error = ''
  }
  saveEndpoint() {
    this.run(async () => {
      const signed = this.profile === 'standard-v1'
      const b = {
        name: this.newName,
        purpose: signed ? 'build_test' : 'inspection',
        capture: this.capture,
        profile: this.profile,
        ack_status: +this.ack,
        expires_at: new Date(Date.now() + Number(this.days) * 86400000).toISOString(),
        ...(signed ? { key_alias: this.key } : {}),
      }
      const result = await this.request('/v1/endpoints', 'POST', b)
      await this.list()
      await this.select(result.endpoint)
      this.issued = result.write_url
      this.modal = 'issued'
    })
  }
  copy() {
    this.run(async () => {
      await navigator.clipboard.writeText(this.issued)
      this.flash('Write URL copied')
    })
  }
  sendSample() {
    this.run(async () => {
      const r = await this.request(this.path + '/sample', 'POST', {
        route: this.issued.split('/').pop(),
        fixture: this.sample,
      })
      this.flash('Test event accepted · HTTP ' + r.status)
      await this.history()
    })
  }
  rotate() {
    if (confirm('Invalidate the existing URL immediately?'))
      this.run(async () => {
        const r = await this.request(this.path + '/rotate', 'POST', null, this.match(this.ep))
        await this.updateEp()
        this.issued = r.write_url
        this.modal = 'issued'
      })
  }
  pause() {
    this.run(async () => {
      await this.request(this.path, 'PATCH', { active: !this.ep.active }, this.match(this.ep))
      await this.updateEp()
    })
  }
  erase() {
    if (confirm('Erase this event and cancel its pending work?'))
      this.run(async () => {
        await this.request('/v1/events/' + this.selected.id, 'DELETE', null, this.idem())
        this.selected = null
        this.detail = null
        await this.history()
        this.flash('Event erased')
      })
  }
  replay(r: any) {
    this.run(async () => {
      await this.request(
        '/v1/events/' + r.event_id + '/replays',
        'POST',
        { mode: 'dry_run', version_id: r.version_id, inference: 'recorded', reason: 'investigate_failure' },
        this.idem(),
      )
      await this.inspect(this.selected)
      this.flash('Dry run complete · No notice sent')
    })
  }
  async flows() {
    await this.updateEp()
    this.versions = await this.request(this.path + '/versions')
    this.review = await this.request(this.path + '/review')
    this.drafts = await this.request(this.path + '/drafts')
    this.activePlan = this.info.active_version
      ? (await this.request(this.path + '/versions/' + this.info.active_version)).plan
      : null
    this.edit(this.drafts.find((x) => x.id === this.draft?.id) || this.drafts[0])
  }
  changeTab(tab: string) {
    this.run(async () => {
      this.tab = tab
      if (tab === 'workflow') await this.flows()
      if (tab === 'ops') this.ops = await this.request('/v1/operations')
      if (tab === 'inbox' && this.ep) {
        await this.updateEp()
        await this.history()
      }
    })
  }
  edit(d?: any) {
    this.draft = d
    this.preview = null
    this.plan = structuredClone(d?.plan || defaultPlan)
    this.raw = this.pretty(this.plan)
    this.source = this.raw
    this.reviewDiff = false
    this.focus = ''
  }
  pretty(o: any) {
    return typeof o === 'string' ? o : JSON.stringify(o, null, 2)
  }
  updateJSON(event: any) {
    this.raw = event.target.value
    this.preview = null
    try {
      this.plan = JSON.parse(this.raw)
    } catch {
      this.plan = null
    }
  }
  get steps(): any[] {
    return Array.isArray(this.plan?.steps) ? this.plan.steps : []
  }
  toggle(step: string) {
    const p = structuredClone(this.plan)
    const has = (op: string) => p.steps.some((s) => s.op === op)
    const enabled = !has(step)
    if (enabled) {
      const order = defaultPlan.steps.map((s) => s.op)
      p.steps.push(structuredClone(defaultPlan.steps.find((s) => s.op === step)))
      p.steps.sort((a, b) => order.indexOf(a.op) - order.indexOf(b.op))
    } else p.steps = p.steps.filter((s) => s.op !== step)
    const tag = p.steps.find((s) => s.op === 'tag')
    if (tag && step === 'classify') tag.source = enabled ? 'label' : 'stage'
    this.plan = p
    this.raw = this.pretty(p)
    this.preview = null
  }
  contains(op: string) {
    return this.steps.some((s) => s?.op === op)
  }
  save() {
    this.run(async () => {
      const r = await this.request(
        this.draft ? this.draftPath : this.path + '/drafts',
        this.draft ? 'PUT' : 'POST',
        this.plan,
        this.draft ? this.match(this.draft) : {},
      )
      this.draft = r
      await this.flows()
      this.flash('Draft saved')
    })
  }
  suggest() {
    this.run(async () => {
      this.draft = await this.request(this.path + '/suggestions', 'POST', {
        instruction: this.instruction,
        ...(this.draft ? { base_draft_id: this.draft.id, base_revision: this.draft.revision } : {}),
      })
      await this.flows()
      this.flash('New draft ready for review')
    })
  }
  simulate() {
    this.run(async () => {
      this.preview = await this.request(
        this.draftPath + '/simulate',
        'POST',
        { fixture: this.sample, mock_label: this.mock },
        this.match(this.draft),
      )
    })
  }
  publish() {
    if (confirm('Publish this tested version for subsequent signed events?'))
      this.run(async () => {
        await this.request(
          this.draftPath + '/publish',
          'POST',
          { test_digest: this.preview.test_digest, endpoint_revision: this.ep.revision },
          { ...this.match(this.draft), ...this.idem() },
        )
        await this.flows()
        this.flash('Workflow published')
      })
  }
  rollback(v: any) {
    if (confirm('Activate version ' + v.version + ' for new events?'))
      this.run(async () => {
        await this.request(
          this.path + '/activate',
          'POST',
          { version_id: v.version_id },
          { ...this.match(this.ep), ...this.idem() },
        )
        await this.flows()
        this.flash('Active version changed')
      })
  }
}
bootstrapApplication(Pilot, { providers: [provideZoneChangeDetection({ eventCoalescing: true })] })
