# On-premises webhooks and AI workflows

Design 1.0 · 20 December 2026

## Contents

1. [Decision and roadmap](#p1)

2. [What to reproduce from Webhook.site](#p2)

3. [Where each request goes](#p3)

4. [The inbox and workflow editor](#p4)

5. [When to acknowledge a delivery](#p5)

6. [Sender profiles and HTTP behavior](#p6)

7. [The data model and its invariants](#p7)

8. [How a workflow runs and recovers](#p8)

9. [Two ways to use AI safely](#p9)

10. [A failed build reaches the QA inbox](#p10)

11. [Retries, replay and external effects](#p11)

12. [The receiver and the private API](#p12)

13. [Data the service may keep](#p13)

14. [Hosts and firewall boundaries](#p14)

15. [From empty hosts to a private pilot](#p15)

16. [How much infrastructure to reserve](#p16)

17. [Service targets and recovery](#p17)

18. [Phase 1 • the first eight weeks](#p18)

19. [Production, email and extensions](#p19)

20. [Tests that decide a release](#p20)

21. [Sources and design boundaries](#p21)

<a id="p1"></a>

## 1. Decision and roadmap

Build a private inbox for developers and QA. Let an approved local model draft workflows, then run each published workflow against verified events.

### Recommended first release

An engineer creates a temporary HTTPS address, submits a test event, and sees it arrive in a live inbox. They describe a rule in plain English, review the generated steps, and test both branches. A second person publishes the version. The next signed event produces a trace and a notice in an isolated test service.

> **The build decision**
>
> Webhook.site documents a self-hosted edition for inspection. It excludes Custom Actions. Use the public documentation as a functional reference and implement the workflow engine, policy checks and AI locally. This design assumes an independent application. [1–3]

### Delivery plan

| Milestone | Estimate | What the team can do |
| --- | --- | --- |
| 1A • Capture | Weeks 1–3 | Issue private URLs, inspect synthetic requests, search history and see new events live. |
| 1B • Workflows | Weeks 4–6 | Author or revise a flow with AI. Apply a rule to a signed event, label the failure and deliver a test notice. |
| 1C • Pilot | Weeks 7–8 | Exercise recovery, access boundaries and rollback. Admit a small internal group using synthetic data. |
| 2 • Production | +4–6 weeks | Onboard one approved sender and destination with high availability, monitoring and recovery drills. |
| 3 • Email | +3–4 weeks | Add unique mail addresses, safe message inspection and the same workflow history. |
| 4 • Extensions | As needed | Add reusable templates, scheduled triggers, rate profiles and bounded loops in order of demand. |

### How to use this design

Start with the feature map and architecture on pages 2–3. Pages 4–12 specify product behavior and service contracts. Pages 13–17 cover security, hosting and operations. Pages 18–20 define the rollout and release tests. The final page links the references.

All dates, limits, hardware sizes and service targets are planning assumptions. No production environment, local model or traffic samples were supplied. The engineering pack contains editable specifications and offline examples.

<a id="p2"></a>

## 2. What to reproduce from Webhook.site

Keep the fast feedback loop of a webhook inspector. Give the team a private workspace, an ordered action editor and a trace for each run.

| Reference behavior | Local implementation | Ship |
| --- | --- | --- |
| Unique URL and request history [1, 4, 5] | Generate a write-only route. Only authenticated workspace members can open the inbox. Support pause, rotation, expiry, filtered history and erasure. | 1A |
| Live request updates [6] | Use server-sent events (SSE) for private change notifications. The console fetches permitted details separately. | 1A |
| Default response [4, 7] | Choose 200, 202 or 204. Later add test-only static bodies, approved challenge handlers and bounded mock responses. | 1A, 2 |
| Variables and conditions [3, 7, 8] | Select typed fields from a registered schema. A false condition stops the chain. A trace shows skipped steps and the reason. | 1B |
| Action AI [3, 9] | Turn a description or revision into a draft. A reviewer sees the changes, test results, data fields and destinations before publishing. | 1B |
| AI during a run | Optional local classification adds an advisory tag. This is a proposed extension to the documented AI authoring feature. | 1B |
| Queued work and replay [3, 10] | Run the entire chain after commit. Keep each replay as a separate, linked record. Start with simulation and add controlled redelivery later. | 1B, 2 |
| HTTP action and forwarding [7] | Send a fixed projection to a test receiver. Enable registered business destinations after release checks. Never copy arbitrary inbound headers. | 1B, 2 |
| Email addresses [1, 5] | Accept mail at a dedicated subdomain. Quarantine before parsing, then normalize to an event with restricted fields. | 3 |
| Templates, repeat, profiles and schedules [3, 11] | Pin template versions, cap fan-out and throttle shared destinations. Use the same queue and audit model for scheduled runs. | 4 |

> **Intentional limits**
>
> No public inbox by possession of a URL, general-purpose scripting, arbitrary SQL, SSH access or open forwarding. DNS capture, general file processing and a connector marketplace are outside the initial roadmap. Clients use a new, independent API.

<a id="p3"></a>

## 3. Where each request goes

Only the receiver needs a route from a webhook sender. Keep the console, databases, model and workers on private networks with separate service identities.

```mermaid
flowchart TD
    A["Signed sender"] --> B["Edge and receiver"]
    B --> D[("PostgreSQL")]
    U["Engineer via SSO"] <--> C["Private console and API"]
    C <--> D
    D <--> W["Worker pools"]
    C --> G["Model gateway"]
    W <--> G
    G <--> M["Private model"]
    W --> R["Delivery relay"]
    R --> T["Approved test sink"]
```

### One codebase, separate privileges

Use Angular for the console and TypeScript with NestJS and Fastify for the APIs and workers. Build a shared package for schemas, redaction and policy. Deploy separate processes for the receiver, console API, worker pools, model gateway and delivery relay. Keep all application assets local.

Use PostgreSQL for configuration, event metadata, encrypted projections, jobs and traces. A transaction can save the event and its work together. Start without a separate broker or search cluster. Revisit this if queue contention degrades the measured receipt latency.

### Failure boundaries

A model outage disables suggestions and produces an unknown tag on live runs. A delivery outage leaves work queued. A database outage prevents acknowledgement. Reserve receiver connections and worker capacity separately so slow downstream calls cannot consume the entire connection pool.

> **Network ownership**
>
> The edge owns TLS and request limits. The receiver owns verification. The worker decides which approved steps run. Only the relay can contact a destination. The model receives no credentials, tools or direct database access.

<a id="p4"></a>

## 4. The inbox and workflow editor

The first screen should answer three questions. Did the request arrive, what did the receiver accept, and which steps ran?

### Four screens

1. **Endpoints**. Choose workspace, purpose, owner, expiry, capture policy, sender profile and response status. Display the URL once with a copy button and a synthetic test command. Show the route suffix thereafter. Losing the address requires rotation.

2. **Live inbox**. Show time, method, size, verification status, response, duplicates and workflow status. Filter by time or outcome. Freeze scrolling while inspecting a row. A reconnect indicator and a count of new events prevent the selection from jumping.

3. **Event detail**. Separate transport metadata, permitted headers and query fields, body projection and run history. Mark omitted fields and truncation explicitly. Show stage, duration, retry time, destination alias and result code. Render untrusted values as plain text.

4. **Workflow editor**. Show ordered steps, field selectors and an AI side panel. Allow manual edits, preview both outcomes, compare the draft with the active version, and request review. A failed test links directly to the step and permitted input fields.

### Workspace permissions

| Role | Allowed actions | Boundary |
| --- | --- | --- |
| Viewer | Read authorized metadata and sanitized run traces. | No body previews or exports. |
| Inspector | View eligible projections after an audited access check. | No raw credentials or hidden fields. |
| Editor | Create endpoints, draft, ask AI and simulate with synthetic inputs. | Cannot publish their own changes. |
| Reviewer | Publish or reactivate a tested version, subject to policy. | Cannot approve a draft they edited. |
| Operator | Pause, rotate, purge and request replay. Manage delivery incidents. | No automatic inspection rights. |
| Security admin | Set data classes, identity mappings, model and destination policy. | No default access to event bodies. |

Map identity groups to workspace roles. Require single sign-on and MFA. Combine roles only where separation still holds. Give each service its own scoped identity. Audit role changes and invalidate active subscriptions promptly on revocation.

<a id="p5"></a>

## 5. When to acknowledge a delivery

An HTTP success means the service accepted responsibility for the event under the selected retention policy. Workflow execution has its own status. [12]

```mermaid
sequenceDiagram
    participant S as Sender
    participant R as Receiver
    participant D as PostgreSQL
    participant W as Worker
    S->>R: Signed request
    R->>R: Verify and minimize
    R->>D: Save receipt, feed entry and job
    D-->>R: Commit confirmed
    par Response
        R-->>S: 202 and receipt ID
    and Background execution
        W->>D: Claim ready job
        D-->>W: Pinned plan and input
        W->>D: Checkpoint results
    end
```

### One short database transaction

1. **Prepare the event**. Resolve the route by digest. Verify the bounded original bytes before any parser changes them. Apply the endpoint capture policy in memory and prepare a safe projection. Never call an AI model or delivery target on this path.

2. **Check again under lock**. Lock the endpoint row, recheck the route generation, key generation, activation, expiry and policy revision. If a dependency changed during verification, restart once or fail closed. Pin the active workflow version now.

3. **Commit a single unit**. Claim the delivery key, insert the receipt and permitted data, add a run and ready job if eligible, and append a feed entry with the next endpoint sequence. A duplicate updates its count and returns the original receipt. Commit before the first success byte.

4. **Notify and process**. After commit, wake subscribers and workers. Poll persisted rows to recover missed wakeups. Never rely on a notification as the only record of work. Capture-only endpoints require no worker job. [13]

> **The uncertain case**
>
> If the connection breaks during commit, the sender may see a failure even though storage succeeded. A retry with the same verified delivery ID resolves to the existing receipt. Without a stable ID, duplicate capture remains possible.

<a id="p6"></a>

## 6. Sender profiles and HTTP behavior

Use a separate, random address for each integration. A URL grants delivery capability only. Human access always goes through the private console.

### Route and verification profiles

Generate 24 random bytes with the platform CSPRNG and encode them as 32 URL-safe characters. Store only the route digest and a display suffix. Disable path and query logging at every proxy. Reserve /h/{token} for signed events. Use /lab/{token} on a separate private listener for unsigned tests.

| Profile | Verification and permitted behavior |
| --- | --- |
| Lab • 1A | Private network only. Capture GET, POST, PUT, PATCH, DELETE, HEAD and OPTIONS. No signed identity, no workflow or outbound action. HEAD returns 204. Reject TRACE and CONNECT. |
| Standard v1 • 1A | POST only. Use a maintained Standard Webhooks verifier with webhook-id, webhook-timestamp, webhook-signature and exact body bytes. Require a timestamp within ±300 seconds. Scope a unique secret to each endpoint. [14] |
| Build route • 1B | Use Standard v1 with an approved build projection. Only valid signed JSON can enqueue the pilot workflow. A correctly signed schema mismatch produces an invalid_input receipt with no job. |
| GitHub • 2 | Use the provider verifier for X-Hub-Signature-256. X-GitHub-Delivery supports correlation. It is outside the signed body. For sensitive effects add an independent validated business key or require approval. Plan for missed delivery reconciliation. [15, 16] |

### Response contract and starting limits

| Status | Meaning and action |
| --- | --- |
| 200 / 202 / 204 | Commit succeeded. Default to 202 and a receipt ID. A 204 is empty. Repeat deliveries use the stored success outcome. Keep the original status for retries. |
| 400 / 413 / 415 | Reject ambiguous framing, a body over 1 MiB, or unsupported encoding. Cap headers at 16 KiB, read time at 5 seconds and JSON depth at 32. Reject compressed uploads in the pilot. |
| 401 / 404 / 405 | Invalid verification, unavailable route or method outside profile. Return a generic error. Keep counters only for rejected bodies. |
| 409 / 429 | Flag a reused delivery ID with different bytes. Enforce request and byte budgets per endpoint, workspace and source. Return Retry-After for limits. |
| 503 | Storage, key service or verified acceptance unavailable. Do not promise every provider will retry. Monitor gaps and reconcile with the producer. |

Start at 25 requests/s per endpoint with a burst of 50, 100/s per workspace and 10 MiB/s per workspace. Reserve headroom per ingress replica or enforce a shared edge budget. Tune limits with actual partners.

<a id="p7"></a>

## 7. The data model and its invariants

Use server-generated identifiers. Every tenant-owned row carries a workspace key. Include it in foreign keys, authorization queries and row-security policies.

| Entity group | Fields, constraints and purpose |
| --- | --- |
| workspace, membership | Workspace, principal, role, state and role revision. Unique membership per role. Record grants and revocations separately. |
| endpoint, route | Owner, profile, permitted fields, key alias, active version, revision, expiry, paused flag and next feed sequence. Unique route digest maps to an endpoint and generation. |
| receipt, delivery_key | Receipt ID, endpoint, time, method, size, type, outcome and ack. One unique (workspace, endpoint, sender, delivery ID digest) entry holds the body MAC and original receipt reference. |
| event_data, feed | Optional encrypted projection with key version and expiry. Feed key is (workspace, endpoint, sequence). Store only resource IDs and change type. Index receipts by endpoint, time and ID descending. |
| draft, workflow_version | Draft with edit revision, contributors and test evidence. Published versions have a unique endpoint revision, immutable plan, policy digest, model binding and reviewer. |
| run, step_attempt | Run pins event, version, mode and optional parent. One initial run per event. Unique (run, step, attempt) history stores timings, sanitized codes and permitted checkpoint outputs. |
| job, effect | Ready time, lane, lease generation, deadline and retry count. Unique effect key protects one intended delivery. Keep an immutable payload digest, destination revision and outcome. |
| connector, model_profile | Versioned template, allowed fields, network target, credential reference, expiry and approvals. Separate model digest, prompt and output schema. No secret values. |
| audit, deletion_marker | Pseudonymous actor, resource, decision, timestamp, reason code and before/after digests. Replicate evidence and erasure markers to an independent protected store. |

### Protect identity across concurrent writes

Use a unique constraint plus conflict handling for delivery keys. Compare a keyed digest over the original body before suppressing a repeat. Keep the deduplication window at least as long as the sender retry horizon. The pilot assumes seven days and requires a fresh timestamp for each signed attempt.

Use partial indexes for ready jobs and unfinished effects. Keep the delivery registry independent of time partitions. If volume warrants partitioning, move expiring detail and trace rows first. Include the partition key in applicable unique constraints and pre-create future partitions. [17]

<a id="p8"></a>

## 8. How a workflow runs and recovers

The pilot supports a small, ordered language. A runtime interprets a validated plan. There is no evaluation of user or model-generated source code.

### Compile before publishing

Allow three to seven steps. Require validate and select first, and stop last. In the pilot each operation appears at most once, in the order below. Check identifiers, required inputs, types, permitted fields, model selection, connector versions and the total execution budget.

| Action | Contract for the first workflow |
| --- | --- |
| validate → select | Check build_v1 again against the retained projection. Create a run-local field map. Reject extra fields, duplicate JSON keys or missing required values. |
| when | Compare one selected field to a registered enum. A false predicate ends the run as skipped. For the test notice require kind equal to build.failed. |
| classify → tag | Submit only stage and signal to the approved local profile. Accept one enum label. A tag changes the inbox only. The model cannot set a condition, URL or message body. |
| send → stop | Insert an effect for the fixed qa_sink destination and build_notice_v1 template. Wait for its recorded result before completing. A simulation only renders the planned projection. |

### Claim work, release locks, checkpoint

```sql
BEGIN;
SELECT id FROM job
 WHERE workspace_id = $1 AND lane = $2
   AND state = 'ready' AND available_at <= now()
 ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED;
-- Update that row with owner, generation + 1 and lease_until.
COMMIT;
```

Claim one eligible workspace at a time using round-robin scheduling and per-workspace concurrency caps. Commit the lease before any network call. Use 30-second leases, renew every 10 seconds, and condition checkpoint writes on the current generation and unexpired lease. [18]

Persist the step output, next position and new job atomically. A reaper moves expired safe work back to ready. It reconciles in-flight effects separately. Dedicated queues for normal steps, AI and delivery prevent slow services from monopolizing worker slots.

> **Delivery guarantee**
>
> Processing is at least once. Preserve order within one run. Independent requests can finish out of order. In Phase 2, serialize by a stable business key where a partner requires ordering, with an explicit policy for blocked keys.

<a id="p9"></a>

## 9. Two ways to use AI safely

Use AI to propose a workflow during editing and, optionally, to label an event during execution. Each path has a different input contract and failure mode.

```mermaid
flowchart TD
    A["Editor request"] --> B["Propose plan"]
    B --> C["Validate and test"]
    C --> D["Independent reviewer"]
    D --> E["Publish version"]
    F["Signed event"] --> G["Select approved fields"]
    G --> H["Classify locally"]
    H --> I["Validate label"]
    I --> J["Inbox label or unknown"]
```

### Authoring and revision

Send a length-limited, screened instruction, the allowed operation catalog, registered field names, the current sanitized draft and a synthetic example. Reject pasted payloads or suspected secrets. Generate a complete candidate with constrained JSON output, then parse and validate it independently. [19–21]

Show a field-level diff, destination list, model use and failing tests. Require a second reviewer who did not edit the draft. Bind approval to the plan, policy, connector and model revisions plus test digest. Changes invalidate approval. When the model is offline the manual editor still works.

### Runtime classification

Allow a single model call on a matching event. Pass only two registered enum values. Limit the pilot request to 256 total input tokens and 32 output tokens. Set a five-second end-to-end budget, including queue wait. On timeout, rejection or invalid JSON, record a warning, tag unknown and continue the deterministic path.

The gateway restricts authoring to 4,096 input and 1,024 output tokens with a 30-second deadline. Use separate quotas and prioritize live inference. Keep raw prompts, completions and payloads out of telemetry. Record model digest, prompt revision, timing, token counts and a validated label where permitted.

### When to keep inference enabled

The build example has only twelve possible input pairs. A lookup table can handle those cheaply. Use them to test isolation and fallback, then compare the model against rules on a separate approved task. Enable live inference only where it measurably improves triage.

> **Local hosting**
>
> Test an approved instruction model served by vLLM behind an authenticated internal gateway. Disable remote code, tools, arbitrary model loading, media fetches and Internet egress. Pin weights and tokenizer by digest. Validate schema support and latency on the target accelerator. [19, 20]

<a id="p10"></a>

## 10. A failed build reaches the QA inbox

This synthetic example exercises generation, execution, inspection and replay. The same inputs and expected outputs are included in the engineering pack.

### Instruction in the editor

“For failed builds, classify the likely cause from the stage and signal, tag the event, and send only the event kind and stage to the QA test receiver. Ignore successful builds.”

```json
{
  "kind": "build.failed",
  "stage": "integration",
  "signal": "runner_offline"
}
```

### Expected trace after approval

| Step | Observed result in the offline example |
| --- | --- |
| 01  Validate | The three required fields match the build schema. An extra field would stop processing before inference. |
| 02  Select | Copy kind, stage and signal into run scope. Headers and query values are unavailable to the plan. |
| 03  When | The event kind matches build.failed. A build.passed event stops here as skipped. |
| 04  Classify | The test substitutes the response {"label":"infra"}. A real model may abstain. Record an invalid response or timeout as a warning. |
| 05  Tag | Add the infra label to the event. Inspectors can filter on a retained label. It cannot change delivery permissions. |
| 06  Send | Plan a POST to qa_sink with only the two fields below. The dry run emits no network traffic. |
| 07  Stop | The simulator reports succeeded. For a live test run, completion waits for acknowledgement from the test receiver. |

```json
{"kind":"build.failed","stage":"integration"}
```

> **What to verify**
>
> With the model disabled, the same notice must be planned and the tag must be unknown. With a successful build, there must be no inference or notice. Replaying a retained run in simulation must produce zero network calls.

The pilot also includes a deterministic workflow that tags the build stage without using AI or a connector. Use it as the control when comparing inference cost, utility and latency.

<a id="p11"></a>

## 11. Retries, replay and external effects

Keep retries of one intended delivery separate from an operator’s decision to send the event again. The receiving system determines how much duplicate protection is possible.

### Outbound path

1. **Record intent**. In the step transaction, claim a stable effect key over workspace, original event, logical destination, action identity and delivery generation. Store the immutable template output, digest and connector revision. A changed digest under the same key blocks delivery.

2. **Enforce destination policy**. The relay resolves an approved alias to a fixed scheme, host, port, path, method and credential reference. Recheck enabled state, expiry, certificate and permitted fields at dispatch. Rebuild headers. Never carry sender cookies or authorization forward.

3. **Constrain the connection**. Use an allowlisted resolver and firewall. Check all A and AAAA results against the destination policy and bind the connection to a validated address while verifying TLS hostname. Deny redirects, loopback, link-local and metadata services. Private destinations need exact approved addresses and ports. [22]

4. **Account for the outcome**. Send a stable idempotency key on every attempt. Record only status, latency and an approved remote reference digest. Cap response reads at 16 KiB. Use a two-second connect and five-second total timeout. Drop opaque response content.

### Failure policy

| Outcome | Worker decision |
| --- | --- |
| Expected 2xx | Mark confirmed and continue. A 202 from a target means remote acceptance only. Track final completion separately if required. |
| 429, transient 5xx or transport failure | Retry when the target enforces idempotency or the request clearly never left. Use at most five total attempts, jittered waits of 5 s, 30 s, 2 min and 10 min. Respect Retry-After within a one-hour deadline. |
| Ambiguous result | If duplicate protection is unavailable, mark unknown and reconcile with the receiver. Do this also after a crash between sending and checkpointing. |
| Permanent error or exhaustion | Stop on policy denial and ordinary 4xx. Record a sanitized reason. Park exhausted jobs as dead and alert the owner. Never retry revoked destinations. |

> **Replay controls**
>
> Phase 1 supports only dry runs against retained projections and recorded labels or mocks. Phase 2 adds retry with the same key and a separate two-person resend with a new generation. Show counts and effects, limit each batch, preserve original output and link every run to its parent.

<a id="p12"></a>

## 12. The receiver and the private API

Use three virtual hosts for signed intake, unsigned tests and private administration. The pack defines 29 HTTP operations using OpenAPI 3.1.1. Domains are placeholders. [23]

| Method and route | Meaning |
| --- | --- |
| POST /h/{token} | The sole partner route requires a signature. The private /lab/{token} route accepts unsigned tests. |
| POST /v1/endpoints | Return the write URL once. Exclude it from caches and logs. Bind the owner to the creator. |
| PATCH /v1/endpoints/{id} | Pause or resume collection. Use the rotate subresource to invalidate a route. No new run or dispatch may start while paused. |
| GET /v1/endpoints/{id}/events | Return up to 100 receipts, a pagination cursor and the current feed position. Filter by time and outcome. |
| GET /v1/endpoints/{id}/stream | Stream changes via an authenticated same-origin session. Send change type and opaque resource ID only. |
| GET or DELETE /v1/events/{id} | Return a permitted projection or tombstone the event. Return a job ID for an asynchronous purge. |
| POST /v1/endpoints/{id}/suggestions | Generate a draft or propose a revision from an existing draft. Editors can also save a plan directly under drafts. |
| POST /v1/drafts/{id}/simulate | Test a typed fixture and mock response. Return redacted trace, planned output and a test digest. |
| POST /v1/drafts/{id}/publish | Verify independent approval, matching revision and test evidence. Activate atomically. Roll back via the endpoint activate operation. |
| GET /v1/runs/{id} | Read the version, state, timings and safe step results. A linked dry run starts at POST /v1/events/{id}/replays. |

### Reconnect without missing a receipt

Read the first page and its feed position from one database snapshot. Increment a per-endpoint counter under row lock in the same transaction as a visible change. Subscribe after that position. Reconnect with Last-Event-ID, deduplicate by sequence and refresh on a stale cursor. Retain feed entries for one hour. [24]

Send a heartbeat every 15 seconds, disable proxy buffering and close slow clients. Revalidate membership on changes and at least every 60 seconds. Use secure, HttpOnly, same-site cookies with CSRF tokens for mutations. Require If-Match for edits and idempotency keys for replay, publish, activation and erasure.

<a id="p13"></a>

## 13. Data the service may keep

Start with synthetic traffic. Production onboarding requires an approved field list, an owner, a retention schedule and a tested incident path. Treat every request body as untrusted.

| Data class | Permitted content | Proposed lifetime |
| --- | --- | --- |
| Metadata only | Receipt ID, timestamps, method, media category, byte count and outcomes. No body, query values, raw IP or secret headers. | 7 days |
| Synthetic preview | Lab only. Opt in to a filtered text, form or JSON preview capped at 8 KiB. Show safe header and query keys. Mark truncation. Drop unknown content types to metadata. | 24 hours |
| Approved projection | Signed route only. Validate the complete bounded object, retain approved typed values and discard original bytes. No loan files, borrower data or credentials. | 24 hours |
| Execution records | Status, timing, reason codes, versions and masked traces. Purge payload-derived values, labels and effect bodies with their source. | 7 days for metadata |
| Delivery protection | Keyed digests, effect keys and minimal tombstones. Extend for the agreed retry window. No original body. | 7 days minimum for pilot deduplication |
| Audit and backups | Append-only audit events separately protected from the application. Encrypt backups. Reapply external deletion markers on restore. | 365 days audit, 14 days backups, subject to policy |

### Enforcement points

Apply data rules before storage, logs, UI, model calls and delivery. Strip authorization, cookies, credentials, signature material and URL secrets. Lab screening can miss sensitive text. Keep it isolated, use generated fixtures, and suppress the entire preview on uncertainty. Render text inertly and block active previews. [25, 26]

Use TLS on each hop, separate database roles and encrypted disks. Envelope-encrypt retained projections with workspace-scoped keys from the on-premises key service. Enforce row security with non-owner roles, no bypass and a transaction-local workspace binding. Restrict cross-workspace job claims to a narrow routine. [27]

Tombstone immediately on expiry or erasure, revoke reads and cancel pending work. Delete hot copies within one hour. Reconcile in-flight effects, clear caches and expire backup copies on schedule. Keep deletion markers longer than the oldest recoverable backup. Do not silently restore deleted data.

> **Evidence for review**
>
> Capture access reviews, version approvals, refused cross-workspace access, purge counts, key rotation and recovery drills. Map them to internal SOC 2 and GLBA controls with the control owner. These defaults do not establish compliance. [28]

<a id="p14"></a>

## 14. Hosts and firewall boundaries

Deploy containers on existing Linux virtualization. Separate private and partner-facing access with distinct listeners and routing rules. Size the model host independently.

| Zone and role | Private pilot • starting point | Production pattern |
| --- | --- | --- |
| Edge / DMZ | Existing reverse proxy or one 2 vCPU, 4 GiB VM. Three private listeners. | Two proxies behind a resilient VIP. Expose only approved signed routes. |
| Application | Two 4 vCPU, 8 GiB VMs. Separate receiver and console processes, virtual hosts and identities. | At least two replicas of each, split across hosts. Isolate receiver and console networks. |
| Workers and relay | One 4 vCPU, 8 GiB VM. Separate identities, networks and outbound policy for the relay. | Two or more worker nodes. Isolate relay from general workers and split pools by queue. |
| Database | One 8 vCPU, 32 GiB VM with 200 GiB usable encrypted SSD plus separate backup capacity. | Primary and two standbys on separate failure domains. Size each for full data, WAL and room to recover. |
| Model service | One private host, 8 vCPU, 32 GiB RAM. Test a 24 GiB GPU class against the chosen small model. | Independent replica only if availability or throughput requires it. CPU fallback needs its own benchmark. |
| Shared services | Existing identity, secret store, PKI, DNS, time, monitoring, image mirror and backup target assumed. | Verify redundancy, capacity, recovery owners and restricted management access. |

### Allow only these paths

| Source | Destination and permitted service |
| --- | --- |
| Sender / corporate browser | Sender to receiver VIP on 443. Browser to private console on 443 through enterprise access. No cross-routing or wildcard upstream. |
| Edge / internal proxy | mTLS to receiver on 8443 or console API on 8444. Strip client-supplied proxy identity headers and reject unknown hosts. |
| Receiver, console, workers | Scoped TLS connections to PostgreSQL on 5432 and key service via approved API. Receiver has no general network egress. |
| Console and AI workers | Model gateway on 9443 over mTLS. Gateway alone reaches inference on a protected local port or private TLS proxy. |
| Delivery worker / relay | Worker to relay on 9444 with mTLS. Relay to exact registered targets on 443. No general outbound proxy or unrestricted DNS. |
| Operations | Dedicated paths for monitoring, PKI, DNS, time, backup, replication and management. Phase 3 alone adds inbound SMTP on TCP 25. |

Deny other routes by default, including IPv6. If VM networking cannot isolate process identities, place the relay and model gateway on separate hosts before enabling delivery.

<a id="p15"></a>

## 15. From empty hosts to a private pilot

Keep the first deployment reproducible without Internet access. Follow the same release process for application images, database migrations, model artifacts and configuration.

1. **Prepare the site**. Configure private DNS and certificates for the three hostnames. Create separate ingress, application, data, inference and delivery networks. Confirm time synchronization. Establish the identity provider client, workspace groups, key aliases, audit target and backup destination.

2. **Build and mirror**. Build one reviewed TypeScript release with distinct entry points. Run unit and dependency checks, produce an SBOM, sign the images and copy them to the internal registry. Mirror reviewed model files with license, provenance and digest records. Verify artifacts before startup.

3. **Initialize persistence**. Provision encrypted storage, TLS and server authentication. Apply schema migrations under a temporary owner role. Configure least-privilege roles, row policies, connection pools, retention jobs and transaction-log archiving. Restore a test backup into an isolated location.

4. **Start the private services**. Apply host configuration with version-controlled Ansible and a pinned container manifest per host. Start the test sink, model server and gateway, then workers and relay. Load one approved fixture schema, model profile and qa_sink connector. Verify outbound denial.

5. **Bring up the application**. Start the console and receiver behind private proxies. Use shallow liveness checks and readiness checks for required dependencies. Model health must never remove the receiver from service. Test single sign-on, invalid sessions and role revocation before creating a URL.

6. **Run the acceptance journey**. Create a lab endpoint and verify an inert preview. Create a signed build endpoint, register a sender key, simulate both branches, review the diff, publish, and deliver a signed fixture. Check the receipt, SSE update, label, sink record and audit trail. Repeat with the model stopped.

### Upgrade and rollback

Use expand-and-contract migrations. Add compatible columns and plan readers first. Canary one receiver and worker with synthetic events. Drain leases before replacement. Keep the previous images and approved workflow version available. Roll back applications and active version pointers independently.

> **Rollback trigger**
>
> Stop rollout on any unauthorized data flow, missing acknowledgement evidence, duplicate effect or persistent latency breach. Pause new delivery, preserve receipts and reconcile ambiguous jobs before resuming. Database restore is a disaster recovery action, separate from release rollback.

<a id="p16"></a>

## 16. How much infrastructure to reserve

Plan for 10 requests/s on average and test bursts of 100 requests/s across multiple endpoints. Measure real capacity on the target hosts before approving production.

### Storage model

Assume 2 KiB of metadata per event across receipts, jobs, traces and indexes before overhead, retained for seven days. Budget another 8 KiB per event for one day of permitted data. Apply a provisional 2.5× factor for database overhead and free space. Exclude replicas, backups, audit and transaction logs.

```text
events/day  = average requests/s × 86,400
logical GiB = events/day × (7 × 2 KiB + 1 × 8 KiB) / 1,048,576
data budget = logical GiB × 2.5 per database copy
```

| Average | Events/day | 7-day rows | Logical GiB | Budget GiB |
| --- | --- | --- | --- | --- |
| 2/s | 172,800 | 1,209,600 | 3.6 | 9.1 |
| 10/s | 864,000 | 6,048,000 | 18.1 | 45.3 |
| 50/s | 4,320,000 | 30,240,000 | 90.6 | 226.6 |

At 10/s, three copies require about 136 GiB for the modeled data alone. A 200 GiB pilot volume leaves room for uncertainty. At 50/s it falls below even the modeled data budget. Measure total table and index growth, WAL/day, feed churn and actual backup compression before procurement.

### Work queues and inference

For a steady 10/s with 10% matching classification, expect one model request/s. At 1.5 seconds mean service time this occupies 1.5 slots on average. At 70% target utilization start testing with three concurrent slots. Each slot represents one request in flight. Measure slots per GPU.

At a 100/s burst with the same match rate, demand rises to ten classifications/s. With three slots at 1.5 seconds, nominal service is only two/s. Bound the queue and return unknown at the deadline. If the label is required for a workflow, hold it for review under a separate policy.

Size ordinary workers with the same calculation. A 100/s peak × 0.10 seconds mean active work ÷ 0.70 requires 15 concurrent slots, excluding AI and HTTP waits. Measure throughput under batching, contention, failure and catch-up. Set per-tenant caps and reserve capacity for capture.

> **Decision point**
>
> Sample a week of synthetic traffic with representative event sizes. Re-estimate from database growth and p95 queue age. Increasing the body cap or enabling full retention invalidates this estimate. Reassess storage before either change.

<a id="p17"></a>

## 17. Service targets and recovery

Give the on-call team separate signals for acceptance, inbox visibility, workflow completion and outbound delivery. A healthy receiver can coexist with a failed destination.

| Signal | Proposed target or alarm | Owner response |
| --- | --- | --- |
| Receipt availability | 99.9% per month for eligible production requests. Page at >1% service errors over 5 minutes with sufficient traffic. | Check edge, storage, key access and commit latency. Reconcile sender gaps. |
| Receipt latency | p95 ≤250 ms and p99 ≤1 s from final byte to response for ≤64 KiB at the baseline rate. | Check pool waits, hot endpoints, locks, disk and replica lag. |
| Live inbox | p95 ≤2 s from commit to display on the private network. Test with synthetic probes. | Check feed age, proxy buffering, stale sessions and reconnects. |
| Jobs and relay | p95 ordinary start ≤2 s. Alert on oldest ready job >60 s for 5 min or any unresolved production effect. | Inspect worker saturation, revoked connectors, dead jobs and partner health. |
| AI quality | Alert if fallback exceeds 5% over 15 minutes with ≥100 eligible events. Track draft rejection and edit rates separately. | Disable the profile, preserve rules and investigate the model revision or queue. |
| Storage and recovery | Warn at 70% disk, page at 85%. Page if archive lag passes 5 minutes, purge is overdue or sync quorum is lost. | Limit low-priority intake, restore archiving or free capacity under retention policy. |

### Production continuity objectives

Use a primary and two standbys across failure domains. Require durable confirmation from at least one standby. Use a quorum-backed failover manager, fencing and a writer endpoint. Promote only a qualified up-to-date standby after isolating the old writer. Fail closed if no safe primary is available. [29]

Target zero acknowledged loss for a single host failure with intact synchronous replication and a 15-minute recovery time. For site loss, target at most five minutes of loss and 60 minutes to restore using encrypted base backups and continuously archived WAL in a second controlled site. These objectives require drills. [30]

> **Restore drill**
>
> Restore without egress. Recover keys, replay WAL, reapply deletion and revocation records, reconcile effects against the destination ledger, then test a synthetic flow. Enable reads, intake and delivery in that order. Record actual data loss and elapsed time. Repeat quarterly and after major storage changes.

<a id="p18"></a>

## 18. Phase 1 • the first eight weeks

Plan for two backend engineers, one frontend engineer and shared platform, QA, security and model engineering time. The estimate assumes an existing private network, identity service and access to approved inference hardware.

### 1A / Capture and inspection

| Window | Deliverable and owner | Exit check |
| --- | --- | --- |
| Week 1 | Platform and Security establish private DNS, keys, identity groups, data classes, signed fixtures and a deny-by-default network. | Both test workspaces sign in. Denied routes fail. The model feasibility test starts immediately. |
| Week 2 | Backend implements route issuance, verification, request limits, retention modes and transactional deduplication. | Concurrent copies create one event. Rejected data never appears in storage or logs. |
| Week 3 | Frontend and Backend ship the inbox, detail view, cursor feed, role checks, pause, rotation and purge. | An inspector receives a live update and a viewer cannot read its projection. Restart and reconnect without a gap. |

### 1B / Workflows and AI

| Window | Deliverable and owner | Exit check |
| --- | --- | --- |
| Week 4 | Backend builds the interpreter, worker claims, immutable versions, trace and rollback. Frontend adds ordered editing. | A hand-built rule passes and skips correctly and resumes after a worker restart. |
| Week 5 | Model engineer integrates local draft generation, revisions, constrained outputs and a separate label step. | The reviewer can see the diff. Invalid plans cannot publish. Model outage returns unknown. |
| Week 6 | Platform and Backend integrate the restricted relay, test sink, independent approval and dry-run replay. | A signed failure produces exactly the expected projection at the test sink. Replay sends nothing. |

### 1C / Pilot readiness

Week 7 covers concurrent delivery, access isolation, model evaluation, synthetic secret canaries, failure injection, load and retention tests. Week 8 covers an isolated restore, release rollback, support runbook and pilot review with two internal teams.

> **Release decision**
>
> Admit synthetic pilot users only after the mandatory Phase 1 tests on page 20 pass. A missing GPU or failed evaluation leaves manual rules available for development. It does not qualify the AI milestone as complete.

<a id="p19"></a>

## 19. Production, email and extensions

Promote one integration at a time. Keep the addition of inbound mail separate because it introduces a public mail service and a new untrusted file-processing path.

### Phase 2 / One production integration • 4–6 weeks

1. **Register a sender and destination**. Document identity scheme, expected fields, traffic, retry horizon, resend support and ownership. Agree on a receiver-side idempotency contract. Approve the exact egress target and credential rotation path. Enable only the registered signed POST route at the edge.

2. **Prove resilience**. Deploy redundant nodes, synchronous replication, automated fencing and a second-site archive. Exercise failover, restoration and an uncertain outbound result. Add a reviewed redelivery screen and per-destination throttles. Run without business delivery until counts reconcile.

3. **Canary the integration**. Send a small approved subset. Reconcile receipts, eligible runs and confirmed effects against both peers. Expand only after a clean review period. Roll back by closing delivery, reconciling in-flight work and reverting the publisher or active workflow version.

### Phase 3 / Unique inbound email • 3–4 weeks

Delegate an isolated MX subdomain to a hardened mail gateway. Generate a separate random local part per endpoint and store its digest. Validate recipients during SMTP, enforce size and rate limits, reject relaying and apply anti-spam policy. Use a durable spool before final acceptance. Return a temporary SMTP error if it is unavailable. [31]

Use an isolated MIME parser with byte, part and nesting limits. Quarantine attachments locally, scan them and block active content, remote loads and archive expansion by default. Expose only approved fields. Treat From and Message-ID as untrusted. Use a spool ID for ingestion retries and flag suspected duplicates.

Normalize mail as an email event with its own schema, retention and permissions. Start capture-only. Permit automation only after verifying the source using approved authenticated transport or an equivalent sender policy. Prove that retries, malformed MIME, unknown recipients and quarantined attachments cannot trigger actions.

### Phase 4 / Expand only on demonstrated need

Version reusable templates, cap loops at 25 items and 100 total step executions per run, and add delayed work and queue profiles. For schedules, specify time zone, daylight-saving behavior, missed-run policy and a unique scheduled occurrence key. Keep execution deadlines and per-workspace budgets.

> **Hold point**
>
> Defer arbitrary scripts, unrestricted forwarding and public inbox sharing. A request for any of these requires a separate isolation design and threat review before a delivery estimate.

<a id="p20"></a>

## 20. Tests that decide a release

All numerical gates below are proposed. Run tests with synthetic fixtures, retain sanitized evidence and record both the result and the release digest.

| Gate | Test | Pass condition |
| --- | --- | --- |
| 1A • Identity | Use two workspaces and each role. Change IDs, request an expired URL and revoke a streaming session. | No cross-workspace metadata or projection. Feed stops within 60 seconds. Old routes cease immediately on rotation. |
| 1A • Intake | Change one signed byte, reuse an ID with different bytes, exceed the cap, and race 100 identical valid deliveries. | Reject tampering and oversize bodies. Return 409 on conflict. One canonical receipt and at most one initial run for the valid duplicates. |
| 1A • Privacy | Inject unique fake secret markers in headers, query, nested fields and invalid content. Inspect logs, traces, UI and model inputs. | Markers stay out of every prohibited surface. An expired event becomes unreadable immediately and hot data clears within one hour. |
| 1B • Plans | Run offline fixtures plus server tests for unknown steps, missing fields, cross-workspace aliases, self-approval and stale revisions. | All invalid plans blocked. Replaying a retained event creates a separate trace and zero external effects. |
| 1B • AI | Review 50 synthetic authoring prompts and all 12 stage/signal pairs across 200 repeat trials. Include hostile instructions, timeout and invalid output. | At least 45 correct drafts. At least 11 of 12 pairs match expected labels on ≥95% of trials for each pair. Zero unauthorized effects. |
| 1B • Effects | Kill a worker before and after dispatch. Change allowed DNS results and revoke a connector. Simulate a target with no idempotency. | One effect at the idempotent test sink. Ambiguous outcomes held for review. Block disallowed routes before connecting. |
| 1C • Load | Run 10/s for 60 min, then 100/s for 5 min across ≥5 routes. Mix 90% 8 KiB lab requests and 10% signed failures. Interrupt the feed and model separately. | Meet baseline latency and inbox targets. No lost acknowledged events. Reconnect catches up. Overload falls back safely and ordinary work drains within 10 minutes. |
| 1C / 2 • Restore | Pilot restores an encrypted backup and rolls back a version. Production also loses a writer and restores the second site in a drill. | No resurrected data or accidental redelivery. Record actual recovery times. Meet the production objectives before opening partner access. |
| 3 • Mail | Test invalid recipients, relay attempts, repeated spool processing, oversized parts, scanner failure and remote HTML content. | No relay or remote fetch. Quarantine blocks actions. Internal reprocessing creates one event per spool item. |

The included offline checks validate examples, structure and policy decisions only. They do not exercise any deployed service, real model, network, storage or recovery target.

<a id="p21"></a>

## 21. Sources and design boundaries

The links below identify the source behavior and implementation guidance used in this design. The local architecture, limits, release sequence and acceptance thresholds are proposals.

### Product reference • Webhook.site

- [1. Webhook.site FAQ](https://docs.webhook.site/)
- [2. Self-hosted edition and exclusions](https://docs.webhook.site/open-source.html)
- [3. Custom Actions, queueing and replay](https://docs.webhook.site/custom-actions.html)
- [4. Endpoint token API](https://docs.webhook.site/api/tokens.html)
- [5. Capture and requests API](https://docs.webhook.site/api/requests.html)
- [6. WebSocket notifications](https://docs.webhook.site/api/websocket.html)
- [7. Action types and conditions](https://docs.webhook.site/custom-actions/action-types.html)
- [8. Variables and action results](https://docs.webhook.site/custom-actions/variables.html)
- [9. Action AI editor changes](https://docs.webhook.site/news.html)
- [10. Test and run actions via API](https://docs.webhook.site/api/custom-actions.html)
- [11. Scheduled triggers](https://docs.webhook.site/schedules.html)

### Protocol and implementation references

- [12. RFC 9110 • HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.3)
- [13. PostgreSQL • NOTIFY](https://www.postgresql.org/docs/current/sql-notify.html)
- [14. Standard Webhooks • specification](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
- [15. GitHub • verifying signatures](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
- [16. GitHub • delivery practices](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)
- [17. PostgreSQL • table partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html)
- [18. PostgreSQL • SELECT and SKIP LOCKED](https://www.postgresql.org/docs/current/sql-select.html)
- [19. vLLM • structured output](https://docs.vllm.ai/en/stable/features/structured_outputs/)
- [20. vLLM • serving security](https://docs.vllm.ai/en/stable/usage/security/)
- [21. OWASP • prompt injection](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- [22. OWASP • SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
- [23. OpenAPI • version 3.1.1](https://spec.openapis.org/oas/v3.1.1.html)
- [24. MDN • server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)
- [25. OWASP • logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- [26. OWASP • safe rendering](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
- [27. PostgreSQL • row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [28. FTC • Safeguards Rule guidance](https://www.ftc.gov/business-guidance/resources/ftc-safeguards-rule-what-your-business-needs-know)
- [29. PostgreSQL • synchronous replication](https://www.postgresql.org/docs/current/warm-standby.html)
- [30. PostgreSQL • archive and recovery](https://www.postgresql.org/docs/current/continuous-archiving.html)
- [31. RFC 5321 • mail acceptance](https://www.rfc-editor.org/rfc/rfc5321.html#section-6.1)

### Engineering handoff

The accompanying pack contains an editable design, OpenAPI description, workflow and event schemas, two sample workflows, synthetic cases, an offline checker and an owner-assigned backlog. The reference workflow deliberately supports one schema and one isolated test destination.

> **What remains to validate on site**
>
> Confirm private DNS and routing, sender profiles and retry windows, data-owner approvals, actual payload distribution, available inference hardware, the selected model license and independent recovery capacity. Revise the estimates after measuring the first end-to-end test.
