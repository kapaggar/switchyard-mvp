# Deploy Switchyard 0.2 on a private Linux host

This release targets a persistent, single-host Node service. It keeps the console, API, SSE stream, worker and intake alive together. The earlier hosted transcript ended in a startup error. It described HTML responses in place of JSON, missing SQL in the serverless package, and a privileged database fallback. The old provider's live logs and database were unavailable. This release makes each dependency an explicit startup requirement and tests a complete on-premises installation. It does not republish the earlier site, change its visibility or import its database.

## Findings from GitHub main

I reproduced two independent failures on commit `85aed91fbfff76f6cfdac8718dccd801975617ab` using clean, temporary local storage.

| Failure | Cause | Verification on this branch |
| --- | --- | --- |
| `npm start` exited with `ENOENT` for `private.json` | The default launcher imported the application before initialization. The original `npm run pilot` used a different path. | Both private commands use a preflight launcher. The deployment test creates and restarts a fresh private volume. |
| `npm run verify` failed with `404 !== 202` on the first lab POST | The `lookup` table had forced RLS. The lab query and the first query in `identify_hook` ran before a workspace was set. | A scoped invoker function resolves the route from trusted workspace candidates. Tests assert that unscoped reads see zero rows and both listeners work in the second workspace. |

The latest hosted commits also explain why a successful console boot alone is insufficient. In serverless mode the original app factory suppresses background listeners and workers. That profile cannot deliver the continuous workflow service required here. The private service runs the worker and QA receiver. The HTTP routes now remain available when a worker is deliberately paused during crash testing.

The optional provider adapter has its own isolated test in the Git checkout. It verifies a missing-database error and retry, fresh setup, console login, encrypted synthetic capture and a subsequent configuration reload using loopback PostgreSQL. The fresh adapter now generates a 32-byte data key, keeps per-user salts stable across cold starts and avoids changing an existing database role password. Existing hosted state may contain incompatible keys or mismatched database credentials. Review it separately before attempting any migration. No claim is made about the exact source of a past provider 503.

## Select the right path

| Need | Entry point |
| --- | --- |
| Try the release with no package downloads | Extract `switchyard-0.2.0-linux-x64.tar.gz`. Use a non-root Linux x64 account with glibc, Node 24.12+ from the 24.x series and npm 11. Node itself is a host prerequisite. |
| Develop from source | Use the `codex/on-prem-0.2` branch in the private GitHub repository. Run `npm ci --ignore-scripts --no-audit --no-fund` with optional and development packages included, followed by `npm run build`. |
| Start or restart | From the project root, run `npm run doctor` while stopped, then `npm start`. Use `npm run status` in another terminal with the same state path. The launcher checks assets and ports, prepares the database and serves the real API with the UI. |
| Serve multiple users | Use the staged systemd service, the private Nginx configuration, a trusted certificate per hostname, and separate operator identities. Only allow your approved client subnet. |

For the local path the console is at `http://127.0.0.1:8080`. A private SSH tunnel may forward port 8080 to the same local port. Forward 8081 and 8082 only if local test clients need them. Never forward 8083 or 55438. Use the built-in **Send test event** for the first demo. Leave external senders disconnected. Data belongs on a persistent encrypted volume.

```bash
umask 077
export STATE_DIR="$HOME/.local/share/switchyard"
npm run doctor
npm start
```

The default setup creates protected first-use credentials under `$STATE_DIR/enrollment.json` once. Provision each account privately and transfer that file to approved custody. Never place it in Git or a support message. The active six-digit code comes from an authenticator enrolled with the Base32 seed. The editor is `builder` and the approver is `reviewer`. See the [first delivery walkthrough](../README.md#first-successful-delivery).

### Bring your own accounts

For a fresh volume, `npm run init` accepts the six names below. Use protected secret files by suffixing each variable with `_FILE`. Each path points to one value and each file must be mode 0600. The following example contains no credentials. Use the same service user for initialization and runtime.

```bash
export STATE_DIR=/var/lib/switchyard
SWITCHYARD_EDITOR_USER_FILE=/run/secrets/editor-user \
SWITCHYARD_EDITOR_PASSWORD_FILE=/run/secrets/editor-password \
SWITCHYARD_EDITOR_TOTP_FILE=/run/secrets/editor-totp \
SWITCHYARD_REVIEWER_USER_FILE=/run/secrets/reviewer-user \
SWITCHYARD_REVIEWER_PASSWORD_FILE=/run/secrets/reviewer-password \
SWITCHYARD_REVIEWER_TOTP_FILE=/run/secrets/reviewer-totp \
npm run init
```

Use unique usernames, passwords of 12–127 characters, and different canonical Base32 TOTP seeds of at least 128 bits. The two-account mode writes no enrollment file and creates no extra demo accounts. Passwords are scrypt hashes. The verifier needs the TOTP seed, so protect `private.json` as secret key material. Do not pass bootstrap inputs a second time. Startup rejects attempts to reset an existing volume accidentally. When departing a public hosting provider, generate fresh credentials. No secrets should be copied from a transcript.

### Service installation

1. Verify your outer archive's checksum and the extracted tree with `sha256sum -c SHA256SUMS`. Use the reviewed, unmodified release to stage a new directory as a non-root user.
2. Run `bash deploy/stage-service.sh /absolute/new/stage`. This copies the runtime, public assets, SQL, contract files and dependencies, hydrates native links and prepares an initial loopback-only configuration. It excludes application state and never starts a host service. Use a protected location and inspect `activate-service.sh`, the unit, the tree and the configured executable PATH before installation.
3. On a **fresh, authorized** systemd host, the administrator may run `sudo bash /absolute/new/stage/activate-service.sh --install`. This creates the service identity if needed, installs to `/opt/switchyard`, creates `/var/lib/switchyard` and `/etc/switchyard`, starts the unit, and checks readiness on loopback. The installer refuses existing paths. It uses generated accounts on first start. For operator-provided credentials instead, follow the manual installation in [operations](operations.md), run the initialization command above before starting the unit, and omit generated enrollment.
4. For private TLS, copy the three HTTPS origins from the example to `/etc/switchyard/pilot.env` after replacing the placeholders. Set the listener address, allowlist, hostnames and certificate paths in the staged Nginx files. Use standard port 443 and three separate hostnames. Install the virtual hosts into an Nginx HTTP configuration. Keep the proxy internal. Validate `nginx -t` and `systemd-analyze verify /etc/systemd/system/switchyard.service`, restart the unit and reload the proxy. Never configure a separate CDN or static fallback for `/auth` or `/v1`.
5. From an approved client, check `/ready` for `{"ready":true}`, then `/auth/config` for JSON and `/v1/session` for an unauthenticated 401. Failure of any of these checks means the route is not ready. Check the console in a real browser before enabling senders. The TLS login, two-user review and replay flow was exercised in a temporary Nginx instance with local certificates. Real DNS, PKI, systemd activation and identity integration must be validated at the destination.

### PostgreSQL ownership and migration

The default uses a bundled PostgreSQL cluster on loopback. The launcher performs the owner migration and starts the Node API as the restricted `switchyard` database role. For an external database, use a dedicated database with an owner that is distinct from `switchyard`. Pre-provision `switchyard` as a non-owner LOGIN without role memberships, schema creation, elevated attributes or RLS bypass. Give it CONNECT. Use a separate schema owner for migration. The owner must be able to apply `server/schema.sql`, revoke CREATE on the public schema, and grant the expected privileges. Use dedicated credentials for the runtime.

1. Initialize the state volume. Do not generate new keys when attaching to an existing dataset. Restore the matching private settings first.
2. While the service is stopped, supply only the migration job with a protected owner URI file and run `OWNER_DATABASE_URL_FILE=/run/secrets/db-owner npm run migrate`. The migration is transactionally serialized and repeatable. Verify compatibility on an isolated copy first. If the provider forbids CREATE ROLE, have the DBA provision `switchyard` before migration. The service never substitutes the owner account.
3. Remove all owner configuration from the service environment. Set `DATABASE_URL_FILE` to the runtime URI file, mode 0600. Outside loopback require `sslmode=verify-full` and the site's trusted CA. The private service also rejects owner access, missing forced row policies and missing functions at runtime. Use database-native backup and restore for an external cluster.
4. A lookup with no workspace sees no routing records. The consumer tests the configured workspace candidates inside an invoker-rights transaction. The design is appropriate for a small private deployment. Add isolation boundaries and benchmark before expanding to many tenants. Do not apply a permissive RLS policy to make a failing route work.

A restart preserves active sessions for up to eight hours, bound to the private origin, login mode and current grants. Cookies and CSRF tokens are never persisted in plaintext. A concurrent TOTP replay loses an atomic claim. Disabling an identity in local settings invalidates the next request and closes its stream. Restoring from a snapshot invalidates old sessions and requires operator reconciliation before resuming.

### Troubleshooting and rollback

| Symptom | Operator check |
| --- | --- |
| Only the shell renders or login receives HTML | Serve the Node application and proxy all console paths. Check the actual response content type of `/auth/config`. Retry the connection from the UI once fixed. |
| Startup refuses a port or file | Run `npm run doctor` with the service stopped. Confirm the full release was copied, all four application ports are distinct, and the state volume belongs to the service user. |
| Database identity or schema check fails | Check the role, owner migration and privileges. Inspect the private service journal. Never disable the role guard. |
| Login fails through TLS | Check exact scheme and hostname, TLS termination, the Origin and Host headers, time synchronization, a fresh code and the current user grant. |
| Recovery returns 503 | Keep external traffic disconnected until journal, revocation and delivery checks in the recovery runbook are complete. |

Before upgrading, capture an encrypted offline backup and a separate deletion journal. Stop and drain the service. Stage a new version in a separate directory, verify the database migration on a disposable copy, retain the previous code tree and keep the persistent state path unchanged. Switch the unit only after review. If checks fail, fence intake and restore the last compatible tree or a reconciled snapshot. Refer to [backup and recovery](operations.md#backup-restore-and-rollback).

### Build the offline package

From a reviewed Linux x64 Git checkout, use the locked install, run `npm run build`, then check the supplied hashes. From the matching revision run `bash deploy/package-linux.sh "$HOME/switchyard-0.2.0-linux-x64.tar.gz"` as a non-root user. Use a new output file. The script requires a matching `SHA256SUMS`, stages only listed runtime paths and offline test files, excludes provider and development entry points, hydrates native PostgreSQL links and validates the packaged tree. Use only a clean dependency installation. The outer archive hash covers dependencies. Keep it in an independently protected release record.

### Reproduce the release checks

`npm run test:site` checks startup from a different working directory, a fresh credential-file setup, runtime owner refusal, a concurrent TOTP race, repeated migrations, standalone PostgreSQL on loopback and restart/session behavior. `NGINX_BIN=/usr/sbin/nginx CHROMIUM_PATH=/usr/bin/chromium npm run test:tls` runs an isolated private HTTPS test using an ephemeral certificate and a browser. The temporary certificate exception is scoped to that test's public key. The test exercises broken static routing, recovery, a real browser login, draft, review, delivery and replay. Run tests sequentially. The 65-minute load test, private model hardware, corporate OIDC, host-level separation and release approval are site tasks. See [verification](verification.md) for all commands.
