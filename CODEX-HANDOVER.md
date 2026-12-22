# Codex handover • On-premises webhook MVP

Use this as the task prompt for a new Codex session. Work inside the supplied repository. If starting with only this prompt, extract the companion engineering pack under `contracts/design/` and place the PDF beside the project. If the supplied application already exists, **continue its implementation and validate it before replacing anything**. Preserve unrelated edits and existing data.

## Open the tested branch

From a workstation with GitHub access, start with this sequence for a new destination.

```bash
mkdir -p "$HOME/DIPI"
git clone --branch codex/on-prem-0.2 https://github.com/kapaggar/switchyard-mvp.git "$HOME/DIPI/switchyard-mvp"
cd "$HOME/DIPI/switchyard-mvp"
git status --short --branch
```

For an existing checkout, verify its origin and inspect `git status`. Fetch the remote and open the topic branch in a clean worktree if local changes are present. Never overwrite an existing checkout, runtime volume or secret file. Keep subsequent work local unless asked to publish. No provider preview, pull request, change to main, DNS update or system service installation is implied.

## Start from this delivery

Start with the 0.2 changes in `docs/deployment-v2.md`. Use the `codex/on-prem-0.2` branch in the authenticated Git checkout for development. The on-premises changes start at GitHub main commit `85aed91`. Keep that history and any newer changes intact. Use the offline archive to install the compiled release on an isolated Linux x64 host. The bundle already includes the editable equivalent of the PDF and the original contract pack. Read `README.md`, `docs/operations.md`, `docs/verification.md` and `docs/phase-1-evidence.csv`. Reproduce the local checks and close open release gates in dependency order. Do not discard the tested ingestion transaction, encrypted projection format, API compatibility, approval checks or idempotent effect ledger during refactoring. Preserve the no-download CPU mode as a deterministic test profile. Keep enterprise identity, model and network qualification separate from local test results.

Start on a new, isolated state volume. Inspect `package.json` and the lock, verify the supplied checksum manifest, and use Node 24.12+ in the 24.x series. Install only for the Git checkout. Run the following sequence, resolving failures before continuing.

```bash
# Git checkout only
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run test:adapter

# Both distributions
npm run check
npm run doctor
python3 contracts/design/tests/check.py
npm test
npm run evaluate
npm run verify
npm run test:site
NGINX_BIN=/usr/sbin/nginx CHROMIUM_PATH=/usr/bin/chromium npm run test:tls
npm run test:restart
npm run test:gateway
npm run test:recovery
CHROMIUM_PATH=/usr/bin/chromium npm run test:browser
npm run test:load
```

The original checker requires PyYAML and jsonschema. The browser path must point to the site's approved Chromium executable. Do not install anything from an unapproved network on a disconnected host. Run the tests sequentially. Use `FULL_SOAK=1 npm run test:load` on isolated pilot hardware for the long-duration gate. Validate the browser on the real TLS path separately. A local test pass is not a release approval.

### Implementation map

| Scope | Files and invariants |
| --- | --- |
| Receivers | `server/receive.ts`, `server/schema.sql`, `server/core.ts`. Keep signature verification on original bytes, workspace-local context and one committed receipt transaction. |
| Console | `server/main.ts`, `server/auth.ts`, `server/api.ts`, `web/`. Never reuse a write URL as the read credential. Confirm CSRF and recheck SSE grants. |
| Plans | `server/workflow.ts`, `server/model.ts` and `contracts/design/workflows/`. Model output goes through the same semantic compiler as manual edits. Reject compiler failures. |
| Runtime | `server/worker.ts`, `server/sink.ts` and SQL functions. Keep network calls outside row locks. Preserve lease fencing, immutable publication and stable delivery keys. |
| Recovery | `server/maintenance.ts`, `scripts/snapshot.ts`, `scripts/status.ts` and `deploy/`. Verify independent tombstones and active revocations before removing a restore hold. |

For the next site-specific iteration, prioritize the three private TLS names and identity integration, least-privilege service separation, a restricted private model endpoint with the approved weight manifest, and the 65-minute soak and monitored restore. Keep the scoped synthetic pilot working while those checks remain outstanding.

## Mission and authority

Act as the lead implementation engineer for a private webhook inspector and workflow runner. Complete Phase 1A, 1B and 1C, backlog W01 through W30. Produce a runnable single-site pilot for synthetic traffic. Start by reading the repository instructions, this prompt, the release evidence, and the sources below. Record the current branch and changes. Inspect runtime and dependency availability. Run the baseline before assuming a feature is missing. Keep implementing, testing and repairing until the local gates pass. Do not stop after presenting a plan or scaffold.

You may create and test project files and isolated local services. Use generated synthetic fixtures only. Do not open public ports, provision real infrastructure, alter DNS, publish images, send messages, create issues, use actual customer data or claim a human sign-off. Do not log credentials, one-time routes, cookies, request bodies, model messages or private identifiers. Do not use an external AI service. Where real infrastructure or human approval is missing, implement the interface and negative tests, then name the specific outstanding gate and its owner. Never mark a mock as a real integration.

## Sources of truth

1. Read `webhook-system-design.pdf`, especially pages 3–15 and 17–20. The editable equivalent is `contracts/design/webhook-system-design.md`.
2. Load `contracts/design/planning/backlog.csv`. Keep IDs W01–W30 in dependency order. Update a release-evidence matrix with one row per task. Track implemented, locally verified, site verification pending and human approval separately.
3. Treat `contracts/design/api/openapi.yaml`, the workflow schemas, fixtures, `tests/cases.json`, deployment profile and implementation notes as contracts. Run the original checker. Implement every documented operation and exercise it over HTTP. Keep the original inputs immutable. Document deliberate deviations and their compatibility impact.
4. Prefer the narrower data and access rules in a conflict. Preserve the Angular and TypeScript stack, NestJS with Fastify, PostgreSQL-backed queue and private model gateway. Keep PostgreSQL as the source of truth. Do not add a cloud dependency.

## 1A • W01–W14

- Establish distinct listeners for signed POST, private unsigned lab requests, and the console/API. Enforce the correct profile in the application as well as the proxy. Default to loopback or private networks. Serve Angular assets locally. Provide reproducible configuration, database migrations, health checks and an installation path for a clean Linux host.
- Use unique high-entropy write-only URLs, reveal once, store digests and suffixes, expire, pause, resume and rotate under optimistic concurrency. Authenticate humans separately. Support MFA, current workspace grants, separate editor, reviewer, operator, inspector and viewer privileges, CSRF defense and audit trails. Avoid permission leaks on pooled connections and streams.
- Verify Standard Webhooks against the exact bytes with a maintained library. Reject stale, malformed, oversized and compressed traffic. Bound request time, depth, headers, bytes and rates. Reject duplicate JSON keys before accepting a signed projection. Suppress unauthorized fields everywhere. Unsigned lab requests never launch workflows.
- In one short transaction, serialize acceptance per endpoint, recheck route and revision, deduplicate signed delivery IDs with a keyed body digest, insert the receipt, retained projection, feed entry and pinned initial run when eligible. Acknowledge only after commit. Changed bytes under one ID return 409. Verify 100 concurrent identical deliveries under a test quota.
- Deliver live SSE with snapshot cursor, reconnect, heartbeat, stale-cursor recovery and revocation. Provide filters, paginated history, safe text-only projection, duplicate count, per-event detail and erasure. Enforce retention on read and in maintenance. Preserve minimal deduplication markers after erasure. Test recovery without resurrecting deleted events.

## 1B • W15–W26

- Implement the seven ordered operations from the schema. Compile before storing, validate references and types, reject unsupported operations and prohibit code, arbitrary network addresses and model-directed effects. Display the steps, changes, fixtures and simulation results in the UI.
- An editor may request a new or revised draft in natural language. Use a private, bounded model adapter with strict output schema and no tools. Independently compile any result. Reject unsafe instructions and fail closed on unsupported intent. Permit manual editing during an outage. Record model and policy revisions without message content.
- Test both branches, malformed input and model fallback server-side. Bind the test evidence to the exact draft, endpoint, connector and model revisions. An independent reviewer must approve publication. Reject stale evidence and every contributor’s self-approval. Pin immutable versions and support activation of an earlier reviewed version.
- Claim jobs with row locks and expiring leases, release locks before I/O, fence stale writers and checkpoint progress. Verify model timeout or invalid output yields unknown and a warning without altering the permitted delivery. A disabled or revoked target must stop delivery. Retry only safe operations, use stable effect keys, and park ambiguous effects for reconciliation.
- Send only build kind and stage to an isolated idempotent QA sink. Never forward arbitrary headers, URLs or secrets. Phase 1 replay creates a separate linked dry run against a retained projection and recorded or mock labels. It must issue zero network calls. Include failure trace, pause, expiry and rollback in the console.

## 1C • W27–W30

- Run unit, contract, PostgreSQL integration and browser tests from a clean install. Use two workspaces, distinct authors and reviewers, negative permissions, duplicate races, credential canaries, stale session, purge, restarts, failed delivery, rollback, replay and an isolated backup restore. Report observed results, test duration and missing coverage.
- Exercise the 50 authoring prompts and all 12 stage/signal pairs over 200 trials for each actual candidate. Report expected versus observed results, abstentions, timings and model revision. Keep fixture-based and live-model results distinct. Require independent human intent review before accepting the AI milestone.
- Use page 20 as the acceptance baseline. Run 10 requests/s for 60 minutes, then 100/s for 5 minutes across at least five endpoints with 90% 8 KiB lab requests and 10% signed failures on provisioned pilot hardware. Prove ordinary queue recovery, graceful model loss and SSE reconnection. A shorter local run must be labeled as such.
- Verify p95 receipt latency at most 250 ms, p99 at most 1 second, p95 inbox visibility at most 2 seconds and no acknowledged loss. Record restore time, job and sink reconciliation, deletion survival, and release rollback. Require security, operations and two internal pilot teams to supply their own sign-offs.
- Include build instructions, dependency lock, environment example without secrets, startup and shutdown commands, backup and restore steps, operational metrics, alert examples, known limits and rollback. Provide an archive excluding credentials, data, logs and local caches. Test the extracted archive. Keep Phase 2 public access, unrestricted delivery, email and scripting off.

## Final response expected from Codex

State what works, the exact installation and test commands, the build artifact paths, the evidence for each phase and outstanding release gates. Distinguish a hostable internal pilot from an approved deployment. If blocked on an external dependency, finish every independent implementation and verification first. Never fabricate a successful deployment or approval.
