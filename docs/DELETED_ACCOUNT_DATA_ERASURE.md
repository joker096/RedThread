# Deleted-account data erasure

When an account transitions to `users.status = 'deleted'`, database-level safeguards provide a backstop even when the transition does not originate from the HTTP deletion handler.

The database trigger:
- Replaces the email with a unique, non-deliverable tombstone address and clears the password hash, phone number/verification timestamp, trial and Premium entitlements.
- Scrubs birth date, gender, location, biography, photo URLs, occupation, education, languages, relationship intent, child/family disclosures, family values and profile visibility.
- Retains immutable safety-screening evidence with its opaque `user_ref` snapshot; the live `user_id` remains linked to the tombstone and becomes null only on physical user-row deletion. It deletes photo metadata and places each private photo path in `private_photo_purge_queue`; the private-photo worker must unlink the file and the queue backlog/failures must be monitored.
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

When an account has any Didit session, verification record, event or ambiguous session reservation, the account-deletion request persists an `identity_verification_erasure_jobs` obligation and returns `identity_verification_provider_purge_pending`. The obligation has no foreign key to `users`, so it survives local account deletion and retains only the opaque `vendor_data` UUID, a stable `instruction_id`, retry/lease metadata and non-PII completion counters.

The `didit-erasure` Compose worker claims jobs with a lease and the same per-account advisory lock used by Didit session creation and account deletion. It lists every Didit session for the exact `vendor_data`, deletes sessions using `deletion_instruction: privacy_erasure` and stable idempotency keys, re-lists to verify session absence, deletes the Didit User entity, and re-lists once more before marking the obligation complete. A retryable provider failure is deferred with bounded exponential backoff; a regulatory hold or exhausted retries requires operator review. A completed job is a prerequisite for local account erasure, not a provider-issued erasure certificate. Keep the Didit `instruction_id` for provider audit correlation.

A late session creation racing the worker reopens a completed obligation before the local session can be persisted. Once an erasure job exists, Vow refuses new Didit verification sessions for that account. Do not treat a missing local session UUID as proof that Didit has no session: the worker always reconciles by `vendor_data`.

Vow does not programmatically add Didit face-blocklist entries. Didit documents those entries as independently managed objects that survive session deletion; any entry created manually in the Didit Console must be reviewed separately and must not be silently removed as part of account deletion because it may represent an independent fraud/safety decision. The Didit privacy-erasure instruction purges retained biometric templates, but its successful response is not an erasure certificate. See [Didit Delete Session API](https://docs.didit.me/sessions-api/delete-session) and [Didit face/blocklist lifecycle](https://docs.didit.me/entities/users/faces-and-biometrics).

Account deletion must not wait for a verified non-renewing Lady Premium fixed term to expire. A one-time 12-month entitlement has no recurring provider obligation; deletion may proceed and the tombstone removes access. The workflow checks the fixed-term entitlement ledger both before the external billing step and again inside the ACK-gated transaction. A future `premium_until` without an active fixed-term record or a known Paddle subscription remains a fail-closed billing reconciliation hold. Active recurring subscriptions are canceled before deletion.

## Gift-order and consent evidence

The account tombstone path deletes temporary gift-address drafts and encrypted vault payloads, clears the live address pointer where the order's fulfilment state permits it, and retains order/payment/consent/access evidence. Gift-order events, temporary-address consent events and vault-access events are audit records, not address storage: they must not contain address fields, phone numbers, coordinates, ciphertext or delivery instructions. Their actor snapshots (`actor_ref`) currently retain the original UUID values. These are direct, linkable identifiers—not pseudonyms or opaque references. Live actor foreign keys may be nulled by account erasure without rewriting the snapshots, so the audit tables still retain identifying data. Do not describe this as anonymization. Replacing these UUID snapshots requires a versioned keyed-pseudonym migration, controlled key custody/rotation, replay/export compatibility, and an approved retention schedule; until then this is an explicit privacy and physical-erasure blocker.

The event tables are protected against row mutation and bulk truncation. This does not establish a retention period. The repository currently has no approved automatic expiry policy for retained gift financial/consent evidence, so do not delete it by ad-hoc SQL or infer that a tombstone may be physically removed merely because profile data was scrubbed.

Physical deletion of the user row is also deliberately blocked while retained gift evidence still has restrictive ownership edges: `gift_delivery_orders.sender_id` and `recipient_id` reference `users` with `ON DELETE RESTRICT`, and `gift_address_draft_consent_events.recipient_user_id` does the same. These are not actor FKs with an existing nullable snapshot path. Do not change them to `SET NULL`, delete the evidence, or pseudonymize the UUIDs until an approved retention schedule, stable non-reversible subject-reference design, dispute/reconciliation requirements, and complete replay/export semantics are specified and tested. This means account tombstoning and profile-data scrubbing can complete while physical user-row deletion remains blocked; that is an intentional fail-closed boundary, not proof of completed physical erasure.

## External identity-verification provider sessions

The Didit integration creates remote verification sessions with `vendor_data` set to the Vow user UUID and stores the returned provider session ID in local verification/reservation/event rows. Didit documents an official session-erasure API: `DELETE /v3/session/{session_id}/delete/` with `deletion_instruction: "privacy_erasure"` and a durable `instruction_id`. A successful response is `200` and must report a non-retained biometric outcome; `503` is retryable and `409` can indicate a finalized regulatory report that prevents deletion. The API requires a key with `delete:sessions`. Its `privacy_erasure` instruction deletes the session and every retained biometric template anchored to that Didit User.

Ambiguous session-creation outcomes can be reconciled because Didit supports exact `vendor_data` filtering on `GET /v3/sessions/`; paginate by following the provider's `next` URL until it is null, and accept only canonical HTTPS URLs on `verification.didit.me`. This allows an erasure worker to discover a session whose create response was lost before a local session ID was persisted. The provider API adapter now exists in `server/diditErasure.js` and is covered by mocked contract tests. It enumerates exact `vendor_data` sessions with an allowlisted pagination URL, requests `privacy_erasure` with idempotency keys, validates the provider's no-template-retained receipt, and exposes the separate Didit User deletion call. The integration still lacks the durable bounded worker, lease/retry state, immutable remote-completion receipts, and a verified blocklist-retention decision. The current account-deletion gate therefore remains fail-closed while any Didit session reservation, session mapping or associated provider event remains.

Session deletion does **not** delete the parent Didit User, and the User deletion endpoint does **not** delete sessions; the eventual workflow must delete all discovered sessions first with `privacy_erasure`, then delete the Didit User by exact `vendor_data`. Didit also documents that session deletion leaves blocklist entries in place. Automatic declines can create face, document, email and phone blocklist entries; the Lists API can remove entries, but doing so would discard fraud-prevention evidence. The repository has no approved retention basis/period or explicit operator decision for these external blocklist records. This is a separate erasure-policy blocker: do not silently retain or delete them. A finalized regulatory report is another provider-side hold; surface it for review and do not bypass it.

The provider HTTP adapter is implemented and contract-tested, but it is not yet a complete erasure workflow: there is no durable bounded worker, lease/retry state, immutable remote-completion receipt, or approved blocklist/regulatory-retention policy. Until those pieces are implemented and verified, the endpoint returns `409 identity_verification_provider_purge_unavailable` before any Paddle cancellation and repeats the check inside the ACK-gated deletion transaction. Never delete local handles before remote deletion is confirmed.

## Provider verification documents

Provider verification rows contain private object-storage keys, not document bytes. Deleting a document row before confirming external-object deletion would lose the only locator needed to purge the file. Direct DELETE and TRUNCATE (including cascading TRUNCATE of provider rows) are therefore blocked. Updates that change `private_storage_key` or `provider_id`, or transfer a provider account to another user while documents remain attached, are also blocked; ordinary review metadata updates remain allowed. This prevents replacing the only locator or reassigning ownership while the old external object has no purge obligation. The repository does not yet provide a durable provider-document purge queue, storage adapter, worker, or physical-deletion completion receipt. Provider documents and their owning provider/user rows must remain until that workflow is implemented and verified; do not bypass the guard or claim provider-document erasure is complete. The authenticated account-deletion endpoint now checks for attached provider documents before any external Paddle cancellation and checks again inside the ACK-gated deletion transaction while holding the account row lock. It returns `409 provider_verification_document_purge_unavailable` and leaves the account undeleted until the physical-purge workflow exists; the check does not expose the storage key. The second check prevents a provider/document insertion from racing the destructive transaction. Provider creation, provider ownership changes and document insertion also acquire the same `gift-safety-user:<user UUID>` PostgreSQL advisory lock used by account deletion, then verify that the account is still active under a row lock. This closes the interval between the initial preflight and Paddle cancellation: a concurrent writer waits for deletion to commit its pending state, then fails closed instead of attaching a new document after preflight.

Before release, the provider workflow must define the storage backend and private root/bucket, enqueue a durable purge obligation before removing the document pointer, use bounded leases/retries, verify object absence, record an immutable completion receipt, and include replicas/versioned objects and backup expiry in the erasure evidence. No retention duration is assumed here.

## Limited retention and legal review

A minimal non-discoverable relational tombstone remains for referential integrity. Paddle customer/subscription and transaction references, user reports, moderation decisions, gift-order/payment evidence and related audit records may be needed for payment reconciliation, disputes, abuse investigations or legal obligations. They must be access-restricted and retained only for an approved, jurisdiction-specific period. The repository does not yet define those retention periods; obtain legal approval before production launch. This document is not a legal determination that records may be kept indefinitely.
