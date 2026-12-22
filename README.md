# Switchyard 0.2.0

**Start here** · [Private deployment, startup diagnostics and installation](docs/deployment-v2.md)

Run the Node application with `npm start`. Opening the compiled `public` directory by itself leaves authentication, webhook intake and workflows offline. The default installation stays on loopback. This distribution targets a persistent on-premises service and does not update an existing third-party hosted preview.

A private, single-host webhook inspector and workflow runner for synthetic testing. This release implements the Phase 1A capture journey, the Phase 1B build-triage workflow and the Phase 1C verification harness. It starts without a cloud service, Docker, a GPU, or an external account. All processes bind to loopback. Only the private host administrator should have local shell access.

**Use generated test events only.** Do not route production webhooks, credentials, personal data, customer records or loan files here. The service retains only approved fields. It never forwards raw requests. The only live destination is an idempotent local QA receiver. Check [the verification record](docs/verification.md) and [the operations guide](docs/operations.md) before sharing the pilot.

## Start on Linux x64

Use an unprivileged account on a private Linux x86-64 host with glibc, Node.js 24.12 or later in the 24.x series, npm 11, Bash, GNU tar, and a writable private data directory on persistent storage. Node must support running TypeScript directly. The tested runtime is Node 24.24.0. All commands run in the extracted project root. The host must allow execution of the PostgreSQL binaries. Do not run the database as root.

Use the offline archive for installation. Use the GitHub branch for development.

| Distribution | How to prepare it |
| --- | --- |
| `switchyard-0.2.0-linux-x64.tar.gz` | Includes the compiled UI, runtime, private deployment files, tests, locked dependencies and the Linux x64 PostgreSQL binaries. Run `tar -xzf switchyard-0.2.0-linux-x64.tar.gz` and `cd switchyard-mvp`. No package downloads required. Node and Chromium are host prerequisites for runtime and browser tests respectively. |
| GitHub | Use the `codex/on-prem-0.2` branch in `~/DIPI/switchyard-mvp`. Install from an approved npm registry with `npm ci --ignore-scripts --no-audit --no-fund`. Include dev and optional packages. Build the console with `npm run build` after edits. |

Start the pilot and leave the process running.

```bash
umask 077
node --version
npm run doctor
npm start
```

The launcher generates private configuration, starts PostgreSQL, applies the schema, checks the application role, and starts the UI, intake, workers and QA receiver. On the first start, allow time for database initialization. Open [the console](http://127.0.0.1:8080) on the same host. For a remote host, use an approved private tunnel with matching local and remote ports or follow the private TLS instructions in [operations](docs/operations.md). Do not change the bind address. A health check is available at `http://127.0.0.1:8080/health`.

The data directory defaults to `.state`. Set `STATE_DIR` to an absolute private path before the first start if you want a different volume. Stop the launcher with Ctrl+C and wait for PostgreSQL to stop. Starting again with the same path preserves the state. Never copy this directory into source control. If the state directory is on an ephemeral disk, moving the application can lose both keys and data.

## First sign-in

By default, the first launch creates `.state/enrollment.json` with independent, random passwords and TOTP seeds for each role. Open it only on the host in a protected local editor. Enroll each user separately in an authenticator with a six-digit code, SHA-1, 30-second interval and the corresponding Base32 seed. Use the generated password and current code. Each accepted code is single-use across application restarts. Synchronize the clocks. Move the enrollment file into protected custody after setup. Keep `private.json` in place, readable only by the service account. A host administrator can access all locally provisioned secrets. Configure individual OIDC identities before multiuser rollout.

| Login | Workspace | Permissions |
| --- | --- | --- |
| `builder` | sandbox | Create and operate endpoints, inspect approved fields, author drafts and replay |
| `reviewer` | sandbox | Inspect metadata, simulate plans, publish another contributor's plan and roll back |
| `observer` | sandbox | Read metadata without access to retained projections |
| `other` | second | Exercise the isolated second workspace |

## First successful delivery

1. Sign in as `builder`. Choose **Create first endpoint**, use `build_events` as the name, select **Signed build** and **Build workflow**, and keep `build_1` and HTTP 202. Copy the generated URL into a protected test client. It is displayed once. The default metadata-only profile deliberately creates no workflow.
2. Click **Send test event** and **View inbox**. Confirm a verified receipt with no live run yet. A receipt sent before publication remains unchanged.
3. Open **Workflow**. Use the supplied instruction or enter “Classify failed builds, tag the cause and send a notice to the QA sink.” Select **Generate draft**. Review the ordered steps, compare changes and run the simulation. Change the test kind to a successful build to see the skip branch. Switch it back to failure for review.
4. In a different browser profile sign in as `reviewer`. Choose the same endpoint, open **Workflow**, review the contributor list and projected notice, select **Run simulation**, then **Publish tested version**. Contributor self-approval and stale tests are rejected server-side.
5. As `builder`, use the signed sender below with the saved URL. Alternatively, refresh the endpoint, select **Rotate URL** on an isolated test route and use **Send test event** again. Rotation immediately invalidates the previous URL. The reviewer and builder sessions must stay separate.
6. Select the fresh receipt. Expect `infra` and a successful trace. The QA sink stores a single JSON notice containing only `kind` and `stage`. Select **Replay without sending** to create a linked dry run. Confirm the delivery count in **Operations** stays the same. Publish a second version to exercise rollback.

### Send from the host without putting the URL in shell history

Run from a second Bash terminal with the same `STATE_DIR` and `SIGNED_ORIGIN` as the service. The URL is read from standard input. This sample reads the local test key for the selected alias. On a separate sender host, set `SIGNING_KEY_FILE` to a protected file holding only that alias's Standard Webhooks secret. Never distribute the service configuration.

```bash
read -r -s -p 'Paste the signed write URL ' hook
printf '\n'
printf '%s' "$hook" | node scripts/send.ts build_1
printf '%s' "$hook" | node scripts/send.ts build_1 passed
unset hook
```

The CLI generates a fresh message ID per invocation. For a true retry the sender must preserve the original message ID and exact bytes, then sign with a fresh timestamp. The integration test verifies concurrent retries. In production-like testing, never put a route in a log, command line or shared chat.

### Inspect an unsigned test request

Create an **Unsigned lab** endpoint with **Synthetic preview**. Test it from the one-time dialog or submit a synthetic JSON object such as `{"message":"hello","count":2}` using a trusted private client. Unknown fields and values are omitted. The lab listener cannot run workflows. All personal data and secrets are prohibited, including in names, author instructions, metadata and headers.

## Engineering entry points

The Git checkout includes Angular sources and the optional hosted adapter. The offline package contains the built console, runtime and on-premises tests. Use the checkout for a rebuild, the provider test or release packaging.

- [Codex handover](CODEX-HANDOVER.md) and [original design](contracts/design/webhook-system-design.md)
- [Operations and recovery](docs/operations.md), [release evidence](docs/verification.md), [W01–W30 tracker](docs/phase-1-evidence.csv)
- [Original API](contracts/design/api/openapi.yaml), [workflow schemas](contracts/design/workflows/), [provisioning examples](deploy/)
- `server/` contains NestJS and Fastify, HTTP receivers, a PostgreSQL queue and schema, an interpreter, a local model adapter and a QA sink. `web/` contains the Angular source. `scripts/` supplies build, launch, evaluation, sender and snapshot tooling.
- `npm run check`, `npm test`, `npm run verify` and `npm run test:browser` are the fastest path to checking changes. See the full matrix for additional tests and prerequisites. Test scripts run independently of a manually started pilot. Run them sequentially.

## Optional hosted adapter

The private service is the default. Only the Git checkout includes the adapter. The original Apps profile remains separate in `api/` and `migrations/`. A provider deployment that requires a listening process must explicitly use `npm run start:apps`. The serverless handler still uses `api/server.ts`. Do not set provider environment variables on the private host. The adapter shares a single hostname and the provider state table. It has different ownership requirements from the private database and must use a separate database. Serverless mode does not provide a continuously running worker or an on-premises QA receiver. A public preview can receive webhook requests without console sign-in. Avoid enabling it for private testing.

For details on what was reproduced on the GitHub baseline, see [the migration and validation record](docs/deployment-v2.md). No cloud credentials or legacy data are needed to start the local service.
