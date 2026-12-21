# Release verification

**Decision** — Ready for an isolated synthetic pilot. Site deployment, enterprise identity, private model selection and independent sign-off remain open. This is a single-host implementation. The [backlog evidence matrix](phase-1-evidence.csv) tracks all 30 Phase 1 work items and assigns the remaining checks.

## Reproduce the tests

Use Linux x64, Node 24.x with direct TypeScript support, npm 11 and the locked dependencies. Run the commands from the root. Use isolated writable storage and leave test ports free. The PostgreSQL tests create temporary directories under `/tmp` and run as a non-root user. They use ports 18120–18123, 18130–18133, 55568 and 55569. Run them sequentially. They explicitly unset site database and identity settings. Browser tests need a separately provisioned Chromium executable. Shell tests require Bash and curl. The recovery test requires tar. The TLS test needs the OpenSSL command. The original contract checker requires Python 3, PyYAML and jsonschema.

| Command | Scope and observed result |
| --- | --- |
| `sha256sum -c SHA256SUMS` | Verify the common project files supplied in both artifacts, excluding third-party dependencies. Check the outer artifact hash separately. |
| `npm run check` and `npm run build` | Backend, scripts and tests type-checked. Angular templates compiled ahead of time and local assets built. |
| `python3 contracts/design/tests/check.py` | Original pack checker passed four schemas, two plans, eleven fixture decisions, twelve prohibited plans, references for 29 API operations and 39 planning dependencies. |
| `npm test` | All 15 Node tests passed. Includes the fixture decisions, negative compiler cases, duplicate-key and depth checks, bounded authoring and classification cases. |
| `npm run verify` | Actual local PostgreSQL and HTTP clients exercised the documented operations, session roles, cross-workspace isolation, CSRF, signed byte verification, caps, route rotation, expiry, SSE resume/reset and live revocation. Also tested independent publication, conflict detection, duplicate delivery, retry, replay, version rollback, retention and purge. |
| `CHROMIUM_PATH=/usr/bin/chromium npm run test:browser` | Passed using the available Chromium binary on the test host. Two browser contexts covered login, creation, sample intake, AI draft, simulation, review, publication, live trace, dry replay, narrow-screen width, audit and logout. |
| `npm run test:restart` | Killed a worker before dispatch and after a lost acknowledgement. Verified stale lease rejection, recovery, one confirmed file, degraded classification and delivery revocation. The test advances an expired lease in the disposable database to avoid a 30-second wait. |
| `npm run test:gateway` | Passed against an ephemeral local TLS test double with a client certificate. Verified minimal classification input, a valid plan response, timeout, malformed or partial output, restricted network target and rejected redirects. No real weights were used here. |
| `npm run test:recovery` | A stopped embedded cluster was encrypted, one of two events was subsequently erased and the older archive was restored into an isolated volume. The erased item stayed hidden, the retained projection decrypted, corrupt input failed and ingress stayed closed. A repeat took approximately six seconds for restore and verification of two rows. This is not a recovery objective. |
| `npm run evaluate` | CPU profile `cpu-v1` matched 50 of 50 scripted authoring cases and 200 of 200 label trials. All 12 pairs had 16 or 17 trials. See [per-pair evidence](cpu-evaluation.ndjson). |
| `npm run test:load` | Short synthetic test with real storage and streamed updates. Results below. |
| `systemd-analyze verify deploy/switchyard.service` | Static unit validation passed. Nginx, certificates, systemd lifecycle, service permissions and network controls must be exercised on the site host. |

## What the numbers mean

One hundred concurrent deliveries with the same signed ID and bytes produced one canonical receipt, 99 duplicates, a single live run and one idempotent QA notice. Changing the body under that ID returned 409. The test wrapper explicitly raises only the per-route burst budget for this test. The regular limit stays in force for load testing and use.

The CPU author uses ten instruction patterns with five lead-ins, including revisions. The evaluation checks the presence of classification and delivery, then compiles and simulates the result. It does not assess arbitrary instructions or replace independent human intent review. The median case is intentionally simple. In a local run, p95 CPU authoring plus verification took 10.125 ms and p95 classification took 0.072 ms. Inputs are synthetic enum pairs with known labels. A correctly predicted `unknown` counts as correct for ambiguous input. No unsupported response was accepted as a valid label. Real model throughput, quality, GPU memory, license and weight integrity are unverified.

### Short load record

The harness scheduled 90% 8 KiB synthetic lab requests across five lab routes and 10% signed failures on one signed route. It measured client start through complete receipt response on loopback. Feed visibility measures send start to the signed receipt notification in an SSE client. It excludes browser rendering. Values depend on host load. These observations are from a development run after intake and worker SQL optimizations.

| Offered rate | Duration | Requests | Non-success | Response p95 | Response p99 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10/s | 30 s | 300 | 0 | 135 ms | 286 ms |
| 100/s | 10 s | 1,000 | 0 | 578 ms | 770 ms |

All 1,300 accepted receipts were present. All 130 signed runs finished with 130 confirmed effects, zero fallback warnings and 130 SSE observations. Combined SSE p95 was 958 ms. The first check after the burst found the queue drained after about 0.61 seconds. The design's response targets apply to baseline traffic. The burst p95 was above 250 ms. Earlier runs with competing builds and excessive database round trips missed latency and availability targets. Intake now uses one atomic acceptance function and the worker uses separate short preparation and checkpoint functions. These results are not proof of sustained capacity.

Run `FULL_SOAK=1 npm run test:load` on dedicated pilot hardware for the design's 60-minute baseline and 5-minute burst. Expect 66,000 total scheduled requests and 6,600 signed workflows. Reconcile final counts, baseline p95 ≤250 ms, p99 ≤1,000 ms, feed p95 ≤2 seconds and drain ≤10 minutes. Capture proxy and browser latency separately. Exercise feed interruption and model failure in the actual environment as well as in the separate functional tests. Keep the release closed if the site test fails.

## Compatibility and limits

- The editable design and engineering contracts are preserved under `contracts/design`. Original paths and operation names guide the application. The pack's checker checks declarations. HTTP tests check behavior and selected response values, without exhaustively validating every response schema or proxy-level framing variant.
- Additional private routes provide authentication, session, endpoint metadata, a synthetic sender, review metadata, version detail, replay parent, operations and health. There are no public read URLs. Metadata-only capture is the default. Only opted-in lab previews permit small whitelisted values. Signed automation accepts the registered build schema only. Arbitrary payload inspection, user code, external forwarding and email are intentionally excluded.
- The starter site profile is a design input. The local pilot uses `deploy/pilot.env.example` and its own loopback ports. Service identities, multiple replicas, external model gateway and relay isolation, VLAN enforcement, central key management, site logging, alert delivery, backup retention and WAL replication remain infrastructure responsibilities. The fixed local test sink is enabled for an approved workflow. There is no arbitrary connector registry.
- [Dependency inventory](dependencies.cdx.json) was generated from the locked Linux npm installation. It covers npm packages. It is not an independent binary provenance, vulnerability, license or site configuration assessment. Review the native PostgreSQL dependency before wider deployment.
- Final acceptance needs two internal teams to exercise the workflow, a named incident owner, security review, monitored failover and restore procedures appropriate to the approved scope, and a decision on model and data eligibility. Human approvals have not been recorded.
