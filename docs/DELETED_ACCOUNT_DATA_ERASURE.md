# Deleted-account data erasure

When an account transitions to `users.status = 'deleted'`, database-level safeguards provide a backstop even when the transition does not originate from the HTTP deletion handler.

The database trigger:
- Replaces the email with a unique, non-deliverable tombstone address and clears the password hash, phone number/verification timestamp, trial and Premium entitlements.
- Scrubs birth date, gender, location, biography, photo URLs, occupation, education, languages, relationship intent, child/family disclosures, family values and profile visibility.
- Retains immutable safety-screening evidence with `user_ref`, an exact copy of the original `users.id` UUID. This is directly linkable personal data, not an opaque or pseudonymous snapshot; the live `user_id` remains linked to the tombstone and becomes null only on physical user-row deletion. It deletes photo metadata and places each private photo path in `private_photo_purge_queue`; the private-photo worker must unlink the file and the queue backlog/failures must be monitored.
- Moves in-flight L3 submissions to a terminal withdrawn/revoked state so the existing L3 media-purge trigger enqueues encrypted media for deletion. The L3 purge worker must complete the job; retain the object key until deletion is confirmed.
- Makes the deleted-account tombstone terminal. It cannot be reactivated because its identity fields have intentionally been erased; a returning user must register a new account.

## Private-media purge operations

The private photo and encrypted voice-introduction purge workers are separate one-shot jobs. Run them from the deployment scheduler after migrations are applied, with the same mounted private storage volumes used by the API:

```bash
npm run photos:purge
npm run voice-intros:purge
```

Both workers process bounded batches and retain failed queue rows for exponential-backoff retry. Exit code `0` means the batch had no deletion failures; a non-zero exit must trigger scheduler alerting. The photo worker exits with code `2` when any item was retried after a filesystem failure; configuration/database failures exit non-zero. The voice worker follows the same failure-signalling contract.

Monitor all durable purge queues (private photos, private voice introductions and L3 media) with the consolidated read-only operations report after migrations are applied:

```bash
npm run ops:health
```

The report includes pending/due/retrying counts, oldest-item age and failed jobs. It can also check the latest encrypted PostgreSQL, private-photo and private-voice backup artifacts when `OPS_POSTGRES_BACKUP_DIR`, `OPS_PRIVATE_PHOTO_BACKUP_DIR` and `OPS_PRIVATE_VOICE_BACKUP_DIR` point to their respective backup directories. Unconfigured off-host backup directories are reported as `not_configured`, not as verified backups. The default warning/critical thresholds are defined in `scripts/ops-health-report.js`; scheduler alerts should be wired to its exit code (`0` healthy, `1` warning, `2` critical). Use a read-only database role for this report. It does not modify queue rows or delete files.

A zero queue count confirms only that the database queue is empty; it does not prove that all backups, replicas, object-store versions, or external copies have expired. Include private media volumes and backup retention in the approved erasure process. Do not configure these jobs on the existing shared VPS until the Vow service volumes, database credentials, and scheduler isolation are explicitly provisioned.

## L3 audit evidence migration prerequisite

Migration `134_deleted_profile_personal_data_purge.sql` checks for legacy deleted-account L3 submissions that have no remaining media object but still have media-access audit events. If such evidence exists and migration `136_adjustment_and_l3_access_evidence.sql` is not recorded as applied, migration 134 aborts before changing schema or data. Apply migration 136 through the approved deployment procedure, then rerun the migration runner. Do not manually insert a row into `schema_migrations` to bypass this check.

A clean-database CI migration run does not prove that migration 136 has been applied to a deployed database containing historical L3 records. Verify the target database's migration journal before release.

## Important boundary

The database trigger is a safety backstop, **not a replacement for the authenticated account-deletion workflow**. The HTTP workflow additionally cancels Paddle billing where required, revokes sessions, removes local identity-verification and consent records only when no unresolved external Didit session handle remains, clears account preferences and interaction records, redacts the deleted user's messages, closes matches, and applies gift-payment safety reconciliation. Any future administrative/background deletion workflow must call the same deletion service or explicitly perform these additional steps. A direct SQL status update alone does not cancel an external Paddle subscription.

## Didit provider erasure

When an account has any Didit session, verification record, event or ambiguous session reservation, the account-deletion request persists an `identity_verification_erasure_jobs` obligation. It cancels recurring Paddle billing first, suspends the account with `deletion_pending_at`, and returns `identity_verification_provider_purge_pending` (or the review-required state) until provider erasure is complete; only the exact account-deletion endpoint can retry while suspended. The obligation has no foreign key to `users`, so it survives local account deletion and retains the original, directly linkable `vendor_data` user UUID, the current generation's `instruction_id`, retry/lease metadata and minimal completion counters.

The `didit-erasure` Compose worker claims jobs with a lease and the same per-account advisory lock used by Didit session creation and account deletion. It lists every Didit session for the exact `vendor_data`, deletes sessions using `deletion_instruction: privacy_erasure` and generation-scoped idempotency keys, persists the provider's explicit no-template-retained receipt, re-lists to verify session absence, deletes the Didit User entity with a generation-scoped key, and re-lists once more before marking the obligation complete. If a previously requested session is absent but its privacy-erasure receipt was not persisted, the worker replays the same idempotency key; a 404 without that receipt moves the job to operator review and cannot be counted as successful erasure. A retryable provider failure is deferred with bounded exponential backoff; a regulatory hold or exhausted retries requires operator review. A completed job is a prerequisite for local account erasure, not a provider-issued erasure certificate. Keep the Didit `instruction_id` for provider audit correlation.

A late session creation racing the worker reopens a completed obligation with a new deletion generation, new Didit `instruction_id` and new idempotency keys before the local session can be persisted. Operator requeue after review is also generation-advancing and ticket-audited; it must be used only after documented provider-side reconciliation (for example, a Didit support case confirming the outstanding biometric-template state), never just to clear a stuck queue. Prior-generation receipts remain immutable audit history; retries within one generation reuse the same keys. Once an erasure job exists, Vow refuses new Didit verification sessions for that account. Do not treat a missing local session UUID as proof that Didit has no session: the worker always reconciles by `vendor_data`.

Vow does not programmatically add Didit face-blocklist entries. Didit documents those entries as independently managed objects that survive session deletion; any entry created manually in the Didit Console must be reviewed separately and must not be silently removed as part of account deletion because it may represent an independent fraud/safety decision. The Didit privacy-erasure instruction purges retained biometric templates, but its successful response is not an erasure certificate. See [Didit Delete Session API](https://docs.didit.me/sessions-api/delete-session) and [Didit face/blocklist lifecycle](https://docs.didit.me/entities/users/faces-and-biometrics).

Account deletion must not wait for a verified non-renewing Lady Premium fixed term to expire. A one-time 12-month entitlement has no recurring provider obligation; deletion may proceed and the tombstone removes access. The workflow checks the fixed-term entitlement ledger both before the external billing step and again inside the ACK-gated transaction. A future `premium_until` without an active fixed-term record or a known Paddle subscription remains a fail-closed billing reconciliation hold. Active recurring subscriptions are canceled before deletion.

## Partner-service bookings

The base schema gives `service_booking_requests.match_id` and `requested_by` `ON DELETE RESTRICT` references. A booking therefore retains both a relationship locator and the direct UUID of the requesting account. This is separate from gift-order evidence and is not covered by merely closing a match or redacting messages. The account-deletion flow must fail closed rather than physically deleting a user row while a booking still references it. Do not cascade-delete or null the booking references until cancellation/completion, provider/payment reconciliation, dispute evidence, and an approved retention schedule are represented by a tested replacement model. Booking rows may contain request notes, so access control and any eventual content-redaction policy must be reviewed separately from identifier pseudonymization.

## Retained reports and moderation provenance

User reports are deliberately retained as safety evidence. Their `reporter_ref` and `reported_user_ref` fields are exact copies of the original `users.id` UUIDs. They have no foreign keys, but removing the FK does not make an exact UUID opaque or anonymous. The live `reporter_id` and `reported_user_id` references may be nulled by account deletion while the immutable snapshots remain directly linkable.

Human moderation audit rows similarly retain `moderator_ref`, an exact copy of the moderator's `users.id` UUID. For report decisions, `details.targetUserId` also records the exact target UUID; `target_id` stores the report UUID and links the audit event back to retained report evidence. These values remain linkable personal data even after live moderator/report FKs are nulled. Do not describe these UUID snapshots as opaque or pseudonymous, and do not delete or rewrite the safety evidence to simulate anonymization. Any future replacement requires a versioned pseudonymous-reference design that preserves moderation accountability, status-transition verification, replay/export compatibility and an approved jurisdiction-specific retention schedule.

## Retained message and relationship references

The authenticated deletion workflow replaces each authored message body with a fixed deletion marker and closes every match involving the account. It does **not** remove the message row, its `sender_id`, its `match_id`, or the participant UUIDs in `matches.user_a_id/user_b_id`. Closing a match and redacting a body reduce exposure but do not make the retained conversation/relationship history anonymous. These identifiers can still connect the retained row to the deleted account and, through the match, to the other participant.

The base schema also defines cascading foreign keys from `messages.match_id` to `matches.id`, from `messages.sender_id` to `users.id`, and from `matches.user_a_id/user_b_id` to `users.id`. A physical user-row DELETE can therefore cascade through matches and messages, including the other participant's retained conversation context; it is not a safe subject-only erasure operation. The repository does not define an approved retention period or a complete policy for preserving the other participant's conversation context while irreversibly unlinking the deleted author. Therefore, do not null these references, delete the conversation/match evidence, or substitute a reversible hash and call it anonymization. Treat the remaining sender and participant UUIDs as direct, linkable personal data and a physical-erasure/retention blocker until a versioned subject-reference design, export/replay compatibility, safety/dispute requirements and jurisdiction-specific retention schedule are approved. The message-body deletion marker is not proof that the full message record has been anonymized.

## Gift-order and consent evidence

The account tombstone path deletes temporary gift-address drafts and encrypted vault payloads, clears the live address pointer where the order's fulfilment state permits it, and retains order/payment/consent/access evidence. Gift-order events, temporary-address consent events and vault-access events are audit records, not address storage: they must not contain address fields, phone numbers, coordinates, ciphertext or delivery instructions. Their actor snapshots (`actor_ref`) currently retain the original UUID values. These are direct, linkable identifiers—not pseudonyms or opaque references. Live actor foreign keys may be nulled by account erasure without rewriting the snapshots, so the audit tables still retain identifying data. Do not describe this as anonymization. Replacing these UUID snapshots requires a versioned keyed-pseudonym migration, controlled key custody/rotation, replay/export compatibility, and an approved retention schedule; until then this is an explicit privacy and physical-erasure blocker.

The event tables are protected against row mutation and bulk truncation. This does not establish a retention period. The repository currently has no approved automatic expiry policy for retained gift financial/consent evidence, so do not delete it by ad-hoc SQL or infer that a tombstone may be physically removed merely because profile data was scrubbed.

Physical deletion of the user row is also deliberately blocked while retained gift evidence still has restrictive ownership edges: `gift_delivery_orders.sender_id` and `recipient_id` reference `users` with `ON DELETE RESTRICT`, and `gift_address_draft_consent_events.recipient_user_id` does the same. These are not actor FKs with an existing nullable snapshot path. Do not change them to `SET NULL`, delete the evidence, or pseudonymize the UUIDs until an approved retention schedule, stable non-reversible subject-reference design, dispute/reconciliation requirements, and complete replay/export semantics are specified and tested. This means account tombstoning and profile-data scrubbing can complete while physical user-row deletion remains blocked; that is an intentional fail-closed boundary, not proof of completed physical erasure.

## External identity-verification provider sessions

The Didit integration creates remote verification sessions with `vendor_data` set to the Vow user UUID and stores the returned provider session ID in local verification/reservation/event rows. Didit documents an official session-erasure API: `DELETE /v3/session/{session_id}/delete/` with `deletion_instruction: "privacy_erasure"` and a durable `instruction_id`. A successful response is `200` and must report a non-retained biometric outcome; `503` is retryable and `409` can indicate a finalized regulatory report that prevents deletion. The API requires a key with `delete:sessions`. Its `privacy_erasure` instruction deletes the session and every retained biometric template anchored to that Didit User.

After the provider create request has settled, ambiguous session-creation outcomes are reconciled through Didit's exact `vendor_data` filter on `GET /v3/sessions/`. The worker follows only canonical HTTPS pagination URLs on `verification.didit.me`, so a session whose create response was lost can still be discovered. If the create request remains unresolved beyond the 60-second grace period, the worker stops in `review`; it does not infer that the request failed or delete the remote User. A ticketed operator must first obtain provider-side confirmation that the create request has settled, then use the reservation-reconciliation function described below. The next worker generation lists `vendor_data` again and erases any session it finds. The durable `identity_verification_erasure_jobs` table has no FK to `users` and retains the original, directly linkable vendor/user UUID, stable `instruction_id`, lease, retry and state fields after local account deletion. Reservation rows are also retained as restricted, linkable provider-session evidence through account tombstoning; they are not anonymous and remain subject to an approved retention policy. The runtime cannot delete them, and any still-ambiguous `reserved` row blocks physical user-row deletion.

The always-on `didit-erasure` Compose worker uses a dedicated `vow_didit_erasure_worker_login`, not the general API runtime login. After migrations, provision it with `psql -v worker_login=vow_didit_erasure_worker_login -f scripts/provision-didit-erasure-worker-login.sql`, set `VOW_DIDIT_ERASURE_DATABASE_URL` in the deployment environment, and keep the credential separate from `VOW_RUNTIME_DATABASE_URL`. The worker role can advance only the Didit erasure job and receipt tables and read the minimal session-reservation metadata; the API runtime can enqueue/read jobs but cannot update their status or forge provider receipts. The worker shares the per-account advisory lock with account deletion and session creation. A fresh unresolved create reservation receives a bounded 60-second grace period. If it remains unresolved after that, the worker moves the job to `review` and does not delete the Didit User or mark the saga complete. Age is not proof that a provider request failed: the worker will not infer absence from an old reservation or from a missing local session UUID. A definitive typed Didit rejection is retained as a `rejected` reservation state; an ambiguous timeout remains `reserved` until provider-side reconciliation. After Didit confirms that the create request has settled, a dedicated privacy-recovery operator may reconcile all stale reservations and requeue the erasure generation with a ticket. The worker enumerates sessions by exact `vendor_data` and unions the provider results with UUIDs from a worker-only view of locally confirmed created reservations. This catches a session that has been created and recorded locally but is temporarily absent from Didit's listing. It deletes every discovered or located session with `deletion_instruction: privacy_erasure` and stable idempotency keys, stores per-session provider receipts, and re-lists to verify absence. The database rejects completion while any reservation remains `reserved` or any created reservation lacks an `absence_verified` receipt for the current generation. Only then does the worker delete the Didit User entity, store the User deletion receipt, and perform a final session-absence check. It processes a bounded number of sessions per lease and retries transient failures with capped exponential backoff. Regulatory holds and non-retryable provider responses enter `review`; the account deletion route remains fail-closed until the job is completed. If a late session creation races the worker, the session-creation route reopens the job before it can persist the new local mapping. An existing erasure job permanently blocks new Didit sessions for that account.

A successful Didit response is not an erasure certificate. Keep the durable `instruction_id` and the local receipt ledger for provider audit correlation. Didit documents that session deletion does **not** delete the parent User, that deleting the User does **not** delete sessions, and that independently managed blocklist entries survive session deletion. Vow does not call Didit's Lists API or create its own blocklist entries; entries added manually in the Didit Console remain a separate operator-controlled fraud/safety decision and are not silently removed by account deletion. A finalized regulatory report is a provider-side hold and must enter review rather than being bypassed.

A job in `review` cannot be changed directly by the application runtime. After the provider hold or other permanent cause has been resolved, a dedicated non-owner member of `vow_privacy_recovery_operator` must requeue it through the audited database function, supplying a ticket and a reason of at least 12 characters:

```sql
SET ROLE vow_privacy_recovery_operator;
SELECT public.requeue_identity_verification_erasure_job(
  '<vendor_data UUID>',
  'PRIV-1234',
  'Didit confirmed the regulatory hold was released'
);
RESET ROLE;
```

The function acquires the same per-account advisory lock, appends an immutable row to `privacy_recovery_operator_requeue_audit`, and requeues without resetting the monotonic attempt counter or changing provider identity/receipts. The runtime login cannot execute this function or fabricate the audit. Never requeue a regulatory hold until Didit has confirmed it is cleared.

An old ambiguous session-create reservation is a distinct review cause. After Didit confirms that the outstanding create request has settled, resolve stale reservations and requeue the erasure generation in one audited transaction:

```sql
SET ROLE vow_privacy_recovery_operator;
SELECT public.reconcile_didit_session_creation_reservations(
  '<vendor_data UUID>',
  'PRIV-1234',
  'Didit confirmed the outstanding session-create request has settled'
);
RESET ROLE;
```

This function only resolves reservations older than 60 seconds, records each reservation in the append-only operator audit, and calls the generation-advancing Didit requeue in the same transaction. It does not assert that no Didit session exists: the worker must enumerate `vendor_data` again and physically erase any session it finds. The API runtime cannot delete reservations or mark them reconciled. Never use this procedure without documented provider-side confirmation that the create request is no longer in flight.

## Provider verification documents

Provider verification rows contain private object-storage keys, not document bytes. Deleting a document row before confirming external-object deletion would lose the only locator needed to purge the file. Direct DELETE and TRUNCATE (including cascading TRUNCATE of provider rows) are therefore blocked. Updates that change `private_storage_key` or `provider_id`, or transfer a provider account to another user while documents remain attached, are also blocked; ordinary review metadata updates remain allowed. This prevents replacing the only locator or reassigning ownership while the old external object has no purge obligation. The repository does not yet provide a durable provider-document purge queue, storage adapter, worker, or physical-deletion completion receipt. Provider documents and their owning provider/user rows must remain until that workflow is implemented and verified; do not bypass the guard or claim provider-document erasure is complete. The authenticated account-deletion endpoint now checks for attached provider documents before any external Paddle cancellation and checks again inside the ACK-gated deletion transaction while holding the account row lock. It returns `409 provider_verification_document_purge_unavailable` and leaves the account undeleted until the physical-purge workflow exists; the check does not expose the storage key. The second check prevents a provider/document insertion from racing the destructive transaction. Provider creation, provider ownership changes and document insertion also acquire the same `gift-safety-user:<user UUID>` PostgreSQL advisory lock used by account deletion, then verify that the account is still active under a row lock. This closes the interval between the initial preflight and Paddle cancellation: a concurrent writer waits for deletion to commit its pending state, then fails closed instead of attaching a new document after preflight.

Before release, the provider workflow must define the storage backend and private root/bucket, enqueue a durable purge obligation before removing the document pointer, use bounded leases/retries, verify object absence, record an immutable completion receipt, and include replicas/versioned objects and backup expiry in the erasure evidence. No retention duration is assumed here.

## Limited retention and legal review

A minimal non-discoverable relational tombstone remains for referential integrity. Paddle customer/subscription and transaction references, user reports, moderation decisions, gift-order/payment evidence and related audit records may be needed for payment reconciliation, disputes, abuse investigations or legal obligations. They must be access-restricted and retained only for an approved, jurisdiction-specific period. The repository does not yet define those retention periods; obtain legal approval before production launch. This document is not a legal determination that records may be kept indefinitely.

## Physical user-row deletion: cross-cutting FK audit

The schema has three materially different deletion behaviors. They must not be treated as equivalent evidence of anonymization:

| FK behavior | Verified examples | Erasure consequence |
| --- | --- | --- |
| `ON DELETE CASCADE` | Disposable profile/preferences/likes; `matches.user_a_id/user_b_id`; `messages.match_id/sender_id`; provider ownership in the original schema | Cascades are acceptable only for disposable account-owned state. A physical delete through `matches` can also remove the other participant's match and message context; redacting the deleted sender's message body and closing the match does not make that cascade subject-only. Provider cascades are separately intercepted while private verification documents exist. |
| `ON DELETE RESTRICT` | `service_booking_requests.requested_by/match_id`; gift-order `sender_id/recipient_id/match_id`; Paddle checkout/history, transaction and entitlement evidence; photo/voice metadata; partner-provider/document ownership | These references intentionally block physical deletion while the referenced booking, financial/safety evidence, or private-object locator remains. Resolve through a dedicated tested lifecycle; do not bypass by deleting evidence or changing FK actions. |
| `ON DELETE SET NULL` plus retained snapshot | User-report live reporter/target FKs; moderation actor FK; gift-event actor FK and other audited actor references | The live pointer may be cleared by the FK action, but the immutable snapshot is still the exact original UUID in several tables. This preserves provenance; it is not anonymization or irreversible pseudonymization. |

The normal account-deletion operation is a tombstone-and-scrub workflow, not proof that the `users` row can be physically deleted. Physical deletion must remain fail-closed wherever a restrictive reference, unresolved provider obligation, private-object locator, or cross-subject cascade can destroy evidence or another participant's context. A complete production erasure claim also requires a separately approved, jurisdiction-specific retention schedule and verified expiry of backups/replicas. No retention duration is inferred by this audit.


## Current authenticated deletion route versus physical purge

The current `DELETE /api/account` implementation is a tombstone workflow. In its ACK-gated transaction it redacts the deleted user's message bodies, closes affected matches, scrubs the profile, revokes mobile sessions, and changes the user row to `status = 'deleted'`; it does not issue `DELETE FROM users` or `DELETE FROM matches`. The retained `messages.sender_id`, `messages.match_id`, `matches.user_a_id`, and `matches.user_b_id` references therefore remain directly linkable after this route succeeds.

This distinction is intentional and important for operational claims: a successful account-deletion response confirms the authenticated tombstone/scrub lifecycle and its required external ACKs, not physical removal of the user row, relationship graph, retained evidence, or every backup/replica. The restrictive booking and evidence FKs are primarily guards against a later physical-row purge; they do not mean the tombstone route itself physically deletes those referenced rows. Any future physical purge must have its own explicit admission checks and cross-participant preservation tests.

## L3 decision-event preservation

The L3 workflow's append-only `identity_l3_decision_events` ledger was previously linked to both `identity_l3_submissions` and `users` with `ON DELETE CASCADE`. The account-deletion route removes media-free submission rows after tombstoning, so those cascades could erase the corresponding creation, processing, moderation, withdrawal, revocation and expiry history despite the ledger's append-only trigger and TRUNCATE guard.

Migration 296 changes the two live references to nullable `ON DELETE SET NULL` FKs and stores immutable `submission_ref` and `user_ref` UUID snapshots. The database trigger permits only nested FK-driven nulling of those live columns; direct UPDATE/DELETE remains rejected. The approved/rejected/revoked actor checks now compare against the immutable subject snapshot, so the evidence remains internally valid after the live user reference is cleared. This is provenance preservation, not anonymization: the UUID snapshots remain directly linkable identifiers.
