# ACK-gated privacy recovery operations

Status: foundation implemented on an isolated Draft branch. Gift-order consent withdrawal, ad-consent revocation, L3 consent withdrawal, voice-intro erasure/consent withdrawal, profile-photo erasure, and account erasure are migrated. PostgreSQL route-level failure/concurrency coverage remains incomplete.

## Required ordering

1. The caller supplies a stable operation UUID. For server-owned one-time resource transitions, `derivePrivacyRecoveryOperationId` derives a deterministic UUIDv4 from the event type, subject, resource and lifecycle generation. The generation must identify the same consent grant / resource lifecycle across retries; it must change only for a genuinely new lifecycle, never per HTTP attempt. The first committed intent chooses `occurred_at`; later attempts load and reuse that exact immutable payload.
2. `runAckGatedPrivacyRecoveryOperation` commits an immutable, pseudonymized intent row in `privacy_recovery_operations`.
3. The same event UUID and exact payload are sent to the independent Ledger. The original `occurred_at` is retained from the first persisted intent, even if later retries happen at a different time.
4. The Ledger response echoes `event_id`; the client validates that exact ID plus a positive sequence. Both first-write and duplicate ACKs return the same event ID.
5. Only then does a second PostgreSQL transaction lock the operation row, revalidate current domain conditions through the route callback, apply the domain mutation, and mark the operation applied atomically.

Ledger outage, rejection, malformed ACK, or timeout prevents the domain callback from running. If the Ledger accepted an event but the response timed out, retrying the same operation UUID resubmits the same event identity. If PostgreSQL fails after ACK, the durable intent remains and the same operation can be resumed.

## Invariants and integration contract

- Operation UUID is also the immutable Ledger event UUID and must be UUIDv4.
- Deterministic operation identity is domain-separated (`vow-privacy-recovery-operation-v1`) and stable across retries. Callers must not use request timestamps, random UUIDs, or mutable state as the generation component.
- The deterministic helper is a foundation only; it does not itself make any route ACK-gated.
- PostgreSQL currently enforces monotonic state transitions only: pending → acknowledged → applied. Pending cannot jump directly to applied; acknowledged/applied states cannot be downgraded; the persisted Ledger sequence and acknowledgement timestamp cannot be rewritten after ACK.
- **This is not database-level proof of a Ledger ACK.** The current schema does not cryptographically validate the remote ACK and does not require every privacy-domain mutation to reference a matching acknowledged operation. A caller with sufficient SQL privileges can fabricate an acknowledged row or mutate domain tables without using the helper. The guard is therefore an application transaction invariant, not a database-enforced security boundary.
- Compose now separates the migration/bootstrap connection (`POSTGRES_USER`) from API and background-service connections (`VOW_RUNTIME_DATABASE_URL`). Migration 271 creates the `vow_app_runtime` NOLOGIN DML role; migrations 272–276 validate its effective privilege boundary and the actual `vow_app_runtime_login` when that login exists. `scripts/provision-runtime-database-login.sql` provisions the non-owner LOGIN separately with an interactive password prompt. The login-specific migration checks deliberately defer when it has not yet been provisioned, so a green migration run alone does not prove that the deployment uses the runtime login. Do not treat trigger immutability as protection against a superuser or table owner.
- Reusing an operation UUID with a different event type, subject, resource or schema version is rejected; the original persisted `occurred_at` is reused rather than treated as a conflict.
- The operation row is committed before contacting the Ledger.
- Domain changes and the `applied` transition share one PostgreSQL transaction.
- Route callbacks must re-check ownership, authorization, consent version, eligibility and any required locks after the ACK. No stale pre-ACK validation is sufficient.
- Callbacks must not make network calls or other non-transactional side effects. Existing external billing workflows need their own idempotent reconciliation boundary.
- This is a durable saga, not a distributed atomic transaction.
- The existing transactional outbox remains available for non-gating audit/notification events, but must not be mistaken for proof that the remote Ledger accepted a privacy-critical operation.

## Route migration audit

The current `server/index.js` handlers cannot safely call the new runner from inside their existing transaction. The runner opens independent PostgreSQL transactions for intent, ACK persistence and domain apply. Route integration must therefore release pre-ACK locks, preserve only immutable identifiers / lifecycle generation, obtain the Ledger ACK, and reacquire locks plus revalidate all domain predicates inside `apply(client)`.

- **Account erasure — migrated:** Paddle checkout/subscription cancellation and reconciliation remain before the privacy Ledger request. Both session-level checkout and safety advisory locks are released before waiting for the Ledger ACK. Before releasing locks, the route sets a durable `users.deletion_pending_at` guard and moves the account to `suspended`; ordinary sessions, login and mobile refresh are blocked, while only DELETE /api/account may retry. The apply callback reacquires transaction-scoped checkout, safety and account-reuse locks, then revalidates account identity/creation generation, billing/checkout state and L3 private-media prerequisites before tombstoning. Photo/voice purge queues, gift safety holds, consent-history cleanup, anonymization and account-reuse restriction are committed atomically with the operation's `applied` state. A deterministic operation ID is scoped to the account creation generation.
- **Voice intro withdrawal + clip erasure:** the handler currently locks the consent row and clip rows, emits one event per clip plus a consent event, then withdraws consent and queues/deletes clips in the same transaction. Capture the consent grant timestamp/version and clip IDs as preflight facts, but reacquire locks and verify the same grant and clip set after ACK. Each clip erasure and consent withdrawal need separate stable operation identities.
- **Profile photo erasure — migrated:** the route captures exact removed photo IDs, storage paths and `created_at` values before ACK without holding row locks. A batch ACKs every removed asset before mutation. The apply transaction reacquires the account-safety lock and compares the complete immutable asset set; it then updates the profile, removes asset metadata and enqueues physical file purges atomically. A changed asset set aborts with a retryable conflict.
- **Identity L3 withdrawal — migrated:** token revocation, submission state changes and private-media purge queueing share one apply transaction; the active consent/submission generation is revalidated after ACK.
- **Ad consent revocation — migrated:** the exact consent grant/version is the operation generation; the route re-locks and compares the complete snapshot after ACK before writing preference/history rows.
- **Gift order consent withdrawal — migrated:** the route now performs a lock-free preflight, derives a stable operation ID from the gift order lifecycle, obtains and persists the matching Ledger ACK, then reacquires participant safety locks and revalidates account/order eligibility inside the apply transaction. Order cancellation, address-vault ciphertext revocation, audit event and deduplicated notification are committed atomically. PostgreSQL route-level failure/concurrency tests are still required before treating this migration as validated.
- **Temporary gift-address draft consent withdrawal — migrated:** the endpoint captures the exact active grant event without locks, persists a deterministic `gift_address_draft_consent_withdrawn` intent, obtains the independent Ledger ACK without holding PostgreSQL locks, then reacquires participant/order/consent locks and verifies the same grant lifecycle before deleting the live encrypted draft and appending the local withdrawal event atomically. A Ledger failure leaves the ciphertext and grant untouched; retries reuse the same event ID. The new event is included in Worker/D1/export/mapping contracts, but remains inventory-only and is not authorized for domain replay.

Do not treat a stale preflight result as authorization to apply after ACK. If state changed while the Ledger request was in flight, abort the apply transaction and leave the operation acknowledged for explicit reconciliation; never silently apply to a different lifecycle.

## Remaining work

- **Release blocker — validate the deployed database authority boundary:** the DML-only `vow_app_runtime` role, runtime LOGIN provisioning script, Compose connection split, and migrations 271–276 are implemented. Before release, provision `vow_app_runtime_login`, set `VOW_RUNTIME_DATABASE_URL` for every API/worker service, and run the full PostgreSQL privilege checks with that actual login against the exact Compose topology. Confirm no API/worker retains the bootstrap owner credential. The migration checks defer login-specific validation when the LOGIN is absent, so that deployment check remains mandatory.
- **Release blocker — database-verifiable ACK authorization:** design a non-forgeable acknowledgement proof and a transaction-scoped authorization mechanism that runtime roles cannot spoof. Every protected privacy-domain mutation must be bound to an acknowledged operation with matching event type, subject, resource and lifecycle generation. Custom GUCs alone are not an authorization boundary because a caller can set them.
- **Release blocker — provider verification documents:** their external storage objects have no dedicated purge queue, worker, immutable obligation/completion receipt or physical verifier. Migration 255 now rejects direct document-row deletion so the storage locator cannot be discarded prematurely; this is a fail-closed stopgap, not a completed erasure workflow. Provider-document erasure and physical account cleanup remain unavailable until that pipeline is implemented and tested.
- Add PostgreSQL-backed route-level tests for every migrated path: Ledger outage before ACK, database failure after ACK, stale lifecycle change during ACK, duplicate HTTP retry, and concurrent requests.
- The lease-based ACK repair worker now retries `pending` delivery with bounded backoff. Still add event-specific apply reconciliation for `acknowledged` operations whose domain transaction failed; the generic worker deliberately never performs destructive domain mutations.
- Audit any other privacy-critical event paths outside `server/index.js` and ensure they cannot bypass ACK-gated operations.
- Run CI and Browser E2E on the same exact HEAD with checkout SHA verified; then Android/iOS native builds and virtual-device smoke checks on the validated SHA.

No Production, VPS, external Ledger provisioning or payment activation is part of this branch.


## Ad consent revocation migration

The `PUT /api/ads/consent` route now sends every detected withdrawal of an
existing ad purpose through the ACK-gated operation coordinator. The preflight
read is lock-free; it captures the exact consent row lifecycle using the stored
policy version and `updated_at`. The deterministic operation ID is scoped to
that lifecycle, so HTTP retries reuse the same intent rather than generating a
new event.

After the independent Ledger ACK is durably stored, the apply transaction
reacquires the active-account and consent-row locks and compares the complete
consent snapshot with the preflight snapshot. If a re-consent or another
preference write won during the Ledger round-trip, the callback aborts with
`ad_consent_state_changed_retry`; the acknowledged operation remains available
for reconciliation and cannot revoke the newer consent. Preference upsert and
history insertion remain in the same PostgreSQL transaction.

Non-revoking writes retain their normal transaction, but repeat the revocation
check after acquiring the row lock. If a concurrent write turns the request
into a revocation, the route returns HTTP 409 and requires a retry through the
ACK-gated path. No database lock is held while waiting for the Ledger.

Unit coverage now exercises master/dependent/category withdrawal detection,
stable lifecycle generation, and snapshot-change detection. A dedicated
PostgreSQL-backed route/concurrency test is still required before this route
can be considered fully integration-verified.


## L3 consent withdrawal migration

The `DELETE /api/identity/l3/consent` route now uses a lock-free preflight to
capture the current grant generation (`consent_version` + exact PostgreSQL
`granted_at` text). An active grant is withdrawn only after the matching
deterministic operation receives a durable Ledger ACK. No account, consent,
submission, or token lock is held during the network request.

After ACK, the apply transaction reacquires the same user safety/account locks
used by grant and upload flows, locks the current consent row, and verifies the
exact grant and withdrawal timestamps. It then atomically records the
withdrawal audit event, revokes outstanding upload tokens, transitions
submissions, and preserves/requeues durable media-purge jobs. A grant or other
lifecycle change during the Ledger round-trip returns
`identity_l3_consent_state_changed_retry`; the acknowledged operation remains
unapplied for reconciliation and cannot revoke a newer grant.

When consent was already withdrawn, the route still performs idempotent token
and media cleanup without emitting a duplicate Ledger event. The route has
structural regression coverage for ACK ordering, lifecycle revalidation, token
revocation, audit insertion, and purge handling. PostgreSQL-backed concurrent
route tests and the full CI/E2E runs remain outstanding.


### Migration ordering correction

The ACK-gated operations schema is installed by
`244_privacy_recovery_ack_gated_operations.sql`. The earlier draft filename
used sequence number 241, which already exists in the base branch for the L3
replay migration; it was replaced so the new migration follows existing
migrations 241–243 without a duplicate sequence number.


## Multi-resource voice-intro erasure

A batch coordinator, `runAckGatedPrivacyRecoveryBatch`, now supports operations
that must all be acknowledged before any domain mutation is allowed. It
persists every immutable intent, obtains and durably stores every individual
Ledger ACK, then locks all operation rows in stable UUID order. Only when every
operation is acknowledged does it execute the domain callback and mark every
operation applied in the same PostgreSQL transaction. A partial Ledger outage
therefore leaves acknowledged/pending intents resumable and does not partially
erase the resource set.

The `DELETE /api/profiles/me/voice-intro` route uses this batch for the clip
erasure event and, when a current consent grant exists, its separate withdrawal
event. The apply transaction revalidates the exact clip ID/path/creation time
and consent version/grant/withdrawal timestamps after all ACKs. It then records
the consent withdrawal event, queues encrypted-file purging, and deletes the
clip row atomically. Re-consent, clip replacement, or another lifecycle change
during the ACK round-trip returns `voice_intro_state_changed_retry` rather than
erasing a newer resource.

The batch coordinator has unit coverage for a partial Ledger outage, retry
from already-persisted ACKs, all-or-nothing domain apply, and completed-batch
idempotency. The voice route has structural regression coverage. PostgreSQL
route-level concurrency tests and full CI/E2E validation remain outstanding.


## Profile photo erasure migration

The profile update route now captures the exact removed photo asset set before
contacting the Ledger, without holding PostgreSQL row locks. Each removed asset
gets a deterministic operation ID scoped to the owner, asset ID and immutable
upload creation timestamp. The batch coordinator obtains and persists all
Ledger ACKs before running the profile update.

The apply transaction reacquires the gift/account safety lock, revalidates the
retained photo ownership and compares every removed asset's ID, storage path and
exact creation timestamp against the preflight snapshot. A concurrent replacement
or asset-set change aborts the transaction with a retryable conflict. Profile
mutation, photo metadata deletion and durable physical-purge queue insertion
commit together with all batch operations marked applied. The route no longer
uses the legacy privacy outbox.

## Account erasure migration

Paddle checkout and subscription cancellation/reconciliation remain outside
the privacy Ledger apply callback. Once provider-side reconciliation is complete,
the route releases both session-level checkout and account-safety advisory locks
before requesting the Ledger ACK. The deterministic operation ID is scoped to
the account UUID and immutable account creation timestamp.

The apply callback reacquires transaction-scoped checkout, account-safety and
account-reuse locks, then revalidates the active account identity, account
generation, current billing/checkout state and L3 private-media purge
prerequisites. It atomically queues private photo and voice-intro purges,
suspends gift orders and revokes gift-address references, tombstones/anonymizes
the account, removes permitted consent and engagement records, and records the
90-day account-reuse restriction. The operation is marked applied in the same
transaction. A Ledger outage prevents the destructive callback while the account remains fail-closed in the pending state, available for retry with the same operation identity. A stale account
or billing snapshot returns a retryable conflict. No PostgreSQL advisory lock
is held while waiting for the remote Ledger.


### Account deletion pending guard migration

Migration `245_account_deletion_pending_guard.sql` adds
`users.deletion_pending_at`. Before releasing account locks for the Ledger
round-trip, the route atomically marks the account suspended and records this
timestamp. Ordinary authenticated API requests, web/mobile login and mobile
refresh fail closed while the marker exists. Only an authenticated DELETE
`/api/account` retry is allowed through, so the same deterministic operation
can resume after a Ledger or PostgreSQL outage without reopening the account.
The successful apply transaction tombstones the account; the marker remains
as historical fail-closed state.


## Pending Ledger ACK resumer

Migration `246_privacy_recovery_ack_resumer_leases.sql` adds a lease token,
lease expiry, bounded attempt counter, next-attempt time and sanitized last
error code to each operation. `resumePendingPrivacyRecoveryLedgerAcks`
claims due `pending` rows in a short PostgreSQL transaction using
`FOR UPDATE SKIP LOCKED`, commits the lease, and only then sends the exact
persisted event payload to the independent Ledger. The HTTP request is never
made while a database transaction or row lock is held.

A matching ACK transitions the row to `acknowledged` and clears the lease.
Failures clear the lease and schedule bounded exponential backoff; if the
worker crashes or cannot persist the result, the lease expires and another
worker can safely resend the same immutable event ID. Concurrent route
requests and workers are safe because Ledger delivery is idempotent by event
ID and lease ownership is checked on every state update.

Run manually with `npm run privacy:reconcile-ledger-acks` as an operator
fallback after configuring the database and Ledger environment. The command
repairs Ledger ACK delivery only; it does not execute route-specific domain
callbacks. An `acknowledged` operation whose domain transaction previously
failed still needs its originating route retry or a separately reviewed
event-specific reconciler. No automatic destructive mutation is performed by
this generic worker.


## Acknowledged operations awaiting domain application

The ACK worker result includes `acknowledgedAwaitingApply`, a database-wide
count of operations durably ACKed but not yet applied. This is an operational
visibility signal, not proof that those operations are safe to replay. Alert
on a non-zero or aging backlog and resolve it through the matching
domain-specific reconciler or authenticated retry. The count intentionally
contains no user, resource or storage identifiers.

## ACK repair worker activation

The pending-intent ACK repair interval is wired into the API process. Compose
passes both `PRIVACY_RECOVERY_LEDGER_REQUIRED` and
`PRIVACY_RECOVERY_ACK_RESUMER_ENABLED` to the API service; each defaults to
`true` in the Compose environment and can be explicitly disabled by setting
the corresponding variable to `false`. The interval runs only when both
effective container values are exactly `true`. It claims at most 25 due
intents every 15 seconds, commits its lease before contacting the Ledger, and
uses bounded retry metadata.

Before a production deployment, provide the real Ledger URL, HMAC secret and
pseudonym key through the secret manager, verify the Ledger endpoint and alert
on oldest pending age, backlog size and repeated sanitized delivery failures.
Do not assume setting a host `.env` value works unless Compose passes it into
the API environment. If either flag is disabled, automatic ACK repair is off;
the one-shot command remains an operator fallback. The worker repairs durable
ACK state only; it does not perform route-specific account/photo/voice/L3
mutations. Those mutations remain gated by the original deterministic
operation ID and must be resumed by the corresponding authenticated retry or
event-specific reconciliation path. This PR changes configuration and
documentation only; it does not deploy or enable anything on Production.


## Audited operator requeue for terminal delivery and purge failures

Migration `270_privacy_recovery_operator_requeue.sql` adds two isolated
NOLOGIN/NOINHERIT roles: `vow_privacy_recovery_operator` (the only role
granted procedure execution) and
`vow_privacy_recovery_requeue_executor` (the narrowly privileged owner of
the SECURITY DEFINER procedures and transition guards). The executor has
only SELECT/UPDATE access to the two queue tables and SELECT/INSERT access
to the audit table; it is never granted to a runtime or operator login.

A DBA must provision a dedicated non-superuser, non-owner operator login and
explicitly grant it membership in `vow_privacy_recovery_operator`. Do not
grant either role to the API, worker, migration, shared application or
PostgreSQL bootstrap login. The procedures reject superusers and owners of
the protected tables. The Compose service definitions now point API and workers at the separate
`VOW_RUNTIME_DATABASE_URL`; the deployment must provision `vow_app_runtime_login`
and supply that credential before starting them. Verify the effective login
boundary on the deployed database; never substitute the bootstrap owner URL.

The repository now includes `scripts/provision-privacy-recovery-operator.sql` for this one-time DBA step. Run it only against the intended database after migration 270, using a fresh role name and an administrator connection that is not retained by the application:

```bash
psql "$OPERATOR_DATABASE_URL" -X -v ON_ERROR_STOP=1 \
  -v operator_login=vow_privacy_operator_incident01 \
  -f scripts/provision-privacy-recovery-operator.sql
```

The script creates a new `LOGIN NOINHERIT` role with no elevated attributes, prompts interactively for its password (so the secret is not placed in command arguments or shell history), grants only the operator group with `SET TRUE` and `INHERIT FALSE`, and grants database CONNECT. It refuses an existing login, rejects unsafe group attributes, and verifies that the login has exactly that one membership, that no other principal can assume either the operator login or its group, and that the login is not an owner of the protected queue/audit relations. If verification fails, do not use the login; revoke the membership and drop the new role through the DBA process. Keep the operator credential separate from every API, worker, migration, backup and bootstrap credential.

The only supported state resets are the SECURITY DEFINER functions
`requeue_privacy_recovery_ledger_outbox` and
`requeue_identity_l3_media_purge_job`. They require the original login
identity, a ticket reference and a bounded reason. The CLI assumes the
NOLOGIN operator role for the call while the audit records the original
login:

```bash
npm run privacy:operator-requeue -- outbox <event-uuid> <ticket-ref> "Verified Ledger endpoint and repaired credentials" --confirm
npm run privacy:operator-requeue -- l3 <purge-job-uuid> <ticket-ref> "Confirmed encrypted storage root is healthy" --confirm
```

The outbox operation accepts only `dead` rows and preserves the exact event
UUID and JSON payload; it resets only retry/lease/error state. The L3 operation
accepts only `failed` jobs whose submission is still in a terminal lifecycle
state. It takes the same `gift-safety-user` advisory lock as upload, consent
withdrawal and purge processing, preserves job/submission/user identity, and
resets only retry/lease/error state. Each transition and its audit row commit
in the same transaction. Database triggers reject either transition without
a matching same-transaction audit row; the audit table rejects UPDATE, DELETE
and TRUNCATE.

Before requeueing, the operator must diagnose and repair the underlying cause.
Do not requeue permanent L3 validation/malware failures merely to force another
attempt; this procedure is for corrected operational failures such as restored
storage availability. Requeue does not itself run the worker, prove physical
deletion, or close the recovery gate. Verify the subsequent worker result and
physical absence independently. Never use ad-hoc SQL to change queue states.
The database owner/superuser remains outside this protection boundary.


The authenticated consent-withdrawal route retains a separate automatic retry
path for failed L3 purge jobs. The database guard permits that path only when
the same user has a matching immutable withdrawal event for the current
consent version and the submission remains terminal with its encrypted object
key. It appends an `identity_l3_consent_retry` audit row in the same
transaction. This preserves the existing retry behavior without allowing
arbitrary failed-to-queued updates.
