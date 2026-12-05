# Privacy recovery ledger

Status: Worker/D1 source, API append integration, and encrypted export tooling are implemented in the repository; the external Worker/D1 resource, secrets, and off-site export destination are not provisioned or production-ready.

## Decision

Use a small Cloudflare Worker + D1 database as an off-host privacy-event ledger, separate from the Vow PostgreSQL database and the Eurobyte VPS. Keep the event API independent of the Vow public/mobile API. Do not put profile content, email, phone, addresses, media paths, consent text, IP addresses, user-agent strings, or raw payment identifiers in this ledger.

Cloudflare Workers Free currently documents 100,000 requests/day and a 10 ms CPU limit. D1 Free currently documents 500 MB per database and 7 days of Time Travel; the Free plan enforces daily row read/write limits and rejects queries after a limit is reached. Workers Paid starts at $5/month. The ledger must treat any quota, availability, or authentication error as a hard failure; never fall back to a local-only outbox for an operation that requires a durable privacy event. See the official limits, pricing, and D1 FAQ:
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/d1/platform/limits/
- https://developers.cloudflare.com/d1/reference/faq/

D1 is off-host relative to the current Vow database/VPS, but it is not a second cloud-provider failure domain. Before Production, add an independently stored encrypted export of the ledger (or a second provider) and periodically prove that it can be restored. D1 Time Travel alone is not a long-term privacy-event archive.

## Event contract

The ledger accepts only a strict allowlist of versioned event types:
- `account_erasure_requested`
- `voice_intro_consent_withdrawn`
- `voice_intro_erasure_requested`
- `private_photo_erasure_requested`
- `identity_l3_consent_withdrawn`
- `ad_consent_revoked`
- `gift_order_consent_withdrawn`
- `gift_address_draft_consent_withdrawn` (temporary encrypted address-draft consent; mapped, replayed through the dedicated executor, and checked by the media verifier)

Each event contains:
- a caller-generated UUID `event_id` for idempotency;
- `schema_version`;
- an allowlisted `event_type`;
- `subject_ref`: HMAC-SHA-256 of the internal user UUID using a dedicated stable ledger pseudonym key;
- `resource_ref`: HMAC-SHA-256 of an internal resource UUID; it is mandatory for both `gift_order_consent_withdrawn` and `gift_address_draft_consent_withdrawn`, and absent for subject-only events;
- caller-supplied UTC `occurred_at` and a server-recorded UTC `received_at`.

Never store raw UUIDs or the HMAC key in D1. The pseudonym key is separate from the request-authentication secret and must be escrowed separately. Losing either key makes reliable replay/matching impossible. Key rotation requires a versioned key identifier and dual-key lookup/replay window; do not silently replace a key.

The Worker verifies an HMAC-authenticated request over the exact raw body, rejects stale timestamps and oversized/unknown fields, enforces idempotency on `event_id`, and writes an append-only row. Updates and deletes are rejected by database triggers. Reads are authenticated, paginated by a monotonically increasing server sequence, and return the highest sequence as the ledger watermark. Repeated submission of the same event ID and identical payload is success; reuse with a different payload is a conflict.

## Ordering and fail-closed semantics

For an erasure or consent withdrawal:
1. Authenticate the user, validate password/ownership, acquire the same safety locks, and validate all domain preconditions first.
2. Compute pseudonymous references locally. Do not yet commit the destructive state change.
3. Append the privacy event to the remote ledger and wait for an authenticated durable acknowledgement.
4. Only after acknowledgement, execute and commit the existing PostgreSQL state transition, including consent state, media purge queue, session revocation, and related safety/billing logic.
5. If the remote ledger is unavailable, over quota, rejects the event, or the acknowledgement is ambiguous, do not perform the destructive PostgreSQL transition. Return a retryable error and alert operations.
6. If the remote event was accepted but the PostgreSQL transaction later fails, treat the remote event as an irrevocable privacy instruction. Retry the corresponding operation in the live database; on restore, replay it conservatively. This may result in a privacy action being applied even when the original API call did not return success; it must never result in restoring access or consent.

This ordering deliberately prefers a conservative extra deletion/revocation over resurrecting data or consent. Event append must be idempotent so retries are safe. Domain-specific preconditions (for example, gift dispatch/payment safety and Paddle cancellation) must be checked before appending an event; do not turn the ledger into a bypass around those workflows.

## Backup consistency and Ledger export boundary

New v4 bundles use the root-only `snapshot` admission mode. A trusted drain controller stops all long-lived cooperative writer services, the helper obtains the exclusive admission lock, and the PostgreSQL dump, separate private-photo, voice-intro and encrypted L3 archives, plus the full encrypted Privacy Ledger export are captured before writer services are resumed. The resume controller starts services while the marker and exclusive lock still block admission; the marker is removed and lock released only after startup succeeds. If capture or resume fails or the process is interrupted, the marker remains and writer admission stays closed. The v5 manifest binds all five encrypted artifacts to their SHA-256 digests, records both the PostgreSQL snapshot's highest acknowledged/applied Ledger sequence (`privacy_ledger_snapshot_sequence`) and the complete external export watermark, and authenticates the manifest with a separate HMAC secret. Backup refuses a snapshot sequence ahead of the export watermark. Restore verifies the HMAC, the snapshot/export sequence relationship and the Ledger export contents/watermark before restoring any staging target. v4 bundles remain readable for compatibility, but they do not contain the explicit snapshot sequence and must be treated as legacy/unbound for any manifest-bound replay or restore attestation.

This is a coordinated cooperative writer-quiescence boundary, not a provider-level atomic snapshot. Direct SQL sessions, external schedulers, or host-level writers that bypass the shared admission helper remain outside the guarantee and must be isolated separately. The manifest does not yet contain a PostgreSQL WAL/LSN recovery point or immutable media snapshot/version IDs. Do not populate those fields with operator-supplied estimates. Until those provider-level identifiers and the host isolation gate are independently established, the restored environment remains isolated and cannot be considered release-ready. v3 bundles retain a single-media archive; v2 bundles retain their explicit `best_effort_non_atomic` declaration; legacy v1 bundles remain `legacy_unverified`.

## Restore protocol

Before a restore can be considered release-ready, its manifest must record:
- snapshot creation time and PostgreSQL WAL/LSN recovery point;
- private photo, voice and L3 media snapshot/version identifiers;
- the PostgreSQL snapshot's acknowledged/applied Ledger sequence and the full exported Ledger watermark (v5 records both values and includes the encrypted export; v4 has only the export watermark and is insufficient for a manifest-bound replay attestation).

A restored database and all restored private media remain isolated. Fetch every ledger event after the manifest watermark, verify signatures/schema/order, and replay idempotently before enabling API traffic, discovery, media serving, moderator playback, or user sessions. Treat erasure and withdrawal events as sticky deny instructions: a restored snapshot must never reinstate an earlier grant. If a user later re-granted a consent after the backup watermark, require a fresh explicit grant after restore rather than inferring it from the older snapshot. Replay must use the same domain deletion/withdrawal services and preserve billing, gift-safety, audit-retention and purge-queue invariants. Reconcile media separately: never mount a restored media volume into serving paths until all post-snapshot deletion events are applied and media objects are confirmed unavailable or queued for purge.

Fail closed if the manifest, ledger, keys, media snapshot IDs, event pagination, or replay verification is missing or inconsistent. Record the final ledger sequence and a signed restore attestation. Only then may an operator explicitly release the restored environment.

## Provisioning and remaining acceptance tests

- Provision the external Worker and D1 database, apply the schema/migrations in order, deploy the repository Worker, and run the local deterministic Worker tests.
- Verify the deployed HMAC authentication, timestamp skew rejection, request-size/schema allowlists, idempotency, immutable rows, authenticated paginated export and watermark with synthetic events.
- Verify the existing API integration for the supported explicit privacy mutations using synthetic accounts and failure injection. Each ACK-gated operation must receive remote acknowledgement before its PostgreSQL mutation and require the Ledger in Production. Database-enforced automatic gift-address-draft withdrawals use a local restricted intent and transactional outbox; they must never block an urgent safety transition on remote availability.
- Failure tests: remote unavailable, quota exceeded, invalid HMAC, stale timestamp, duplicate event, conflicting duplicate, DB rollback after remote acknowledgement, partial replay, replay retry, missing page, invalid sequence, wrong pseudonym key, and restore with post-snapshot erasure/withdrawal.
- End-to-end restore drill: create snapshot, perform erasure and each consent withdrawal, restore the older snapshot in an isolated disposable database, replay ledger events, and prove deleted accounts remain inaccessible, consent remains withdrawn, media remains unavailable, and replay can be repeated safely.
- Configure an independently controlled off-site export destination and prove a restore from that export. Cloudflare D1 alone is not sufficient evidence of provider-independent disaster recovery.

## Operational boundary

This repository change does not create a Cloudflare account, deploy a Worker, create a D1 database, set secrets, or enable Production. Those actions require account access and credentials that are not present in the repository. Until the service is provisioned, configured, and tested, the existing recovery gate remains mandatory and the system must not claim privacy-safe disaster recovery.

## Encrypted ledger export implementation

The repository now includes `scripts/export-privacy-ledger.mjs` and the `npm run privacy-ledger:export` command. It reads the full event history using authenticated pages pinned to one immutable watermark, checks every sequence is contiguous from 1 through that watermark, and fails closed on missing pages, changing watermarks, malformed events, or API errors. The Worker supports the signed `through` query parameter so events appended during a multi-page export cannot silently change the export boundary.

The exporter writes a manifest followed by NDJSON events directly into the `age` process stdin. It does not persist plaintext ledger contents. It writes an encrypted archive and SHA-256 sidecar to a protected local directory. An operator must copy both artifacts to independently controlled offsite/immutable storage and verify the checksum. This code does not provision a Worker, configure secrets, upload artifacts, or enable a schedule.

This is an export primitive, not a complete restore/replay implementation. The production recovery gate remains closed until an isolated restore tool validates the encrypted archive and manifest, matches pseudonym keys, replays all applicable events idempotently into restored PostgreSQL and media, and proves the restored state cannot re-expose erased data or withdrawn consent.

## Isolated PostgreSQL staging (not domain replay)

Migration `187_privacy_recovery_event_staging.sql` adds an immutable PostgreSQL staging table for off-host events. `server/privacyRecoveryReplay.js` stages only events newer than the snapshot watermark in one transaction, and treats exact repeats as idempotent while rejecting sequence/event-ID collisions with different content. The supported final verification command now takes the authenticated v5 bundle directory, not caller-supplied sequence numbers: it verifies the manifest HMAC/sidecars, Ledger archive digest/sidecar, age decryption and complete NDJSON sequence, then compares every staged PostgreSQL event in the post-snapshot range to the exact canonical event from that archive before checking replay receipts/effects and physical media absence. Its result includes the snapshot ID, manifest SHA-256 and Ledger archive SHA-256. UPDATE and DELETE remain blocked by database triggers. The low-level staging function is not itself proof that an arbitrary caller-supplied event array came from the archive; only the bundle-bound final verifier establishes that correspondence.

This stage is deliberately non-destructive: it does not map pseudonymous references to user/resource IDs or apply any domain action.

The operator import entry point is `node scripts/import-privacy-recovery-bundle.mjs <authenticated-v5-bundle-directory>` (also exposed as `npm run privacy-recovery:import-bundle -- <authenticated-v5-bundle-directory>`). It requires a non-production process, `PRIVACY_RECOVERY_RESTORE_ISOLATED=true`, a staging-only `DATABASE_URL`, `BACKUP_MANIFEST_HMAC_SECRET`, `PRIVACY_LEDGER_AGE_IDENTITY_FILE`, and the exact restore database/role/confirmation settings. It authenticates and decrypts the bundle before opening a PostgreSQL connection, then stages only the events and snapshot sequence returned by the v5 bundle verifier using the dedicated replay login. The restore wrapper writes an immutable `privacy_recovery_restore_imports` snapshot marker only after it has verified the HMAC and all five artifact digests, restored PostgreSQL, and restored the three private-media volumes. The marker binds the snapshot ID, complete manifest digest, Ledger archive digest, snapshot sequence and export watermark. The replay login receives only SELECT on this table; it cannot forge or modify the restore marker. The importer refuses to stage if the marker is absent or any digest/boundary differs. Before provisioning the replay login or running the importer, apply the current database migrations (including migration 297) under the dedicated restore owner and run the replay-role grant script; migration 297 installs immutable UPDATE/DELETE guards and excludes the marker from the shared application runtime. A repeated import is idempotent only when every stored digest and sequence boundary matches. The command reports the snapshot ID and archive/manifest digests. It does not apply domain actions or release the restore target. The read-only final verifier must be run against the same bundle afterward; it re-verifies the archive and compares every staged event with the archive before accepting receipts/effects and physical media absence. This is a content-provenance check, not a signed operator attestation or a substitute for independent host/provider snapshot evidence. It is a durable quarantine/import step, not replay completion. The separate replay coordinator currently supports seven event types: private-photo erasure, voice-intro erasure, voice-intro consent withdrawal, L3 consent withdrawal, temporary gift-address-draft consent withdrawal, gift-order consent withdrawal, and ad-consent revocation. Account erasure remains unsupported and blocks the whole requested replay range before the first domain write. A restored environment must remain isolated until every imported event is supported, media reconciliation and verification pass, the host isolation prerequisite is evidenced, and an end-to-end recovery drill is complete. The import helper must only receive events from a successfully checksum-verified and age-decrypted archive.



## Read-only pseudonym mapping (no replay)

`server/privacyRecoveryMapping.js` implements the next recovery gate. It uses the exact HMAC-SHA256 derivation used by the live API (the raw UUID string as UTF-8 input and the configured pseudonym key) to match staged subject references to restored users and resource references to the correct restored entity collection:
- voice-introduction erasure → `profile_voice_intros.id`;
- private-photo erasure → `photo_assets.id`;
- gift-order consent withdrawal → `gift_delivery_orders.id`;
- gift-address-draft consent withdrawal → `gift_delivery_orders.id`; the dedicated executor locks and revalidates the order, removes the draft, appends the withdrawal and records the replay receipt/effect transactionally;
- account erasure, voice consent withdrawal, L3 consent withdrawal and ad-consent revocation → subject only.

The function is read-only and accepts candidate rows supplied by a caller; it performs no SQL, filesystem or network operations. Every event is classified as matched, unmatched, ambiguous, or missing a required resource reference. It never guesses across entity types and returns null identifiers for unresolved matches. The pseudonym key must be the same key used when the event was appended. A wrong key therefore yields unmatched references and cannot silently select a different account.

This mapping function remains read-only: it does not modify restored records or invoke purge workers. The separate replay coordinator/executor supports exactly the seven implemented event types and validates the entire ordered range before its first write. If any event is unsupported or unresolved, the range is blocked and no supported prefix is partially applied. L3 media cleanup remains a subject-level workflow: the executor locates every retained L3 submission for the mapped user and enqueues its purge jobs rather than assuming the event identifies one submission.


## Separate read-only inventory and replay database roles

The inventory and domain executor must not share a PostgreSQL role. The inventory uses a dedicated read-only login and `assertPrivacyRecoveryRestoreTarget`. The replay coordinator/executor uses a separate `vow_restore_replay_*` login and `assertPrivacyRecoveryReplayTarget`; the earlier read-only guard must never be used for a mutating replay transaction.

Provision the replay login through the database administrator on the disposable staging cluster. It must be a direct login role with no memberships, no superuser/CREATEDB/CREATEROLE/REPLICATION/BYPASSRLS attributes, no database TEMP or CREATE privileges, and no ownership of restored objects. Grant it CONNECT to the staging database only. Do not grant the replay role to any other role.

For example, create it with a newly generated password stored only in the staging secret manager:

```sql
CREATE ROLE vow_restore_replay_<suffix>
  LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS PASSWORD '<staging-secret>';
GRANT CONNECT ON DATABASE vow_restore_dst_<suffix>
  TO vow_restore_replay_<suffix>;
REVOKE TEMPORARY ON DATABASE vow_restore_dst_<suffix> FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO vow_restore_replay_<suffix>;
```


After migrations have completed, connect to the staging database through the dedicated restore login, switch to the NOLOGIN database owner, and grant the reviewed table/sequence scope:

```sh
psql "$RESTORE_DATABASE_URL" -X -v ON_ERROR_STOP=1 \
  -v owner_role="vow_restore_owner_<suffix>" \
  -v replay_role="vow_restore_replay_<suffix>" \
  -f scripts/grant-privacy-recovery-replay-role.sql
```

The SQL file grants SELECT only on the rows/tables needed for mapping and trigger validation, and INSERT/UPDATE/DELETE only on the replay executor's explicit allowlist. It grants USAGE (not UPDATE/setval) on the corresponding audit/purge sequences. It grants no TRUNCATE, REFERENCES, TRIGGER, DDL, database creation, TEMP or SECURITY DEFINER execution privileges. The runtime replay guard checks the effective grants, rejects writes outside the public-schema allowlist, rejects relation ownership and fails closed if any forbidden privilege is present.

For the replay command, `DATABASE_URL` must authenticate as that dedicated replay login and `PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE` must name the same `vow_restore_replay_*` role. For inventory, use a separate read-only login and set the same variable to that read-only role in the inventory process environment. Never point either role at Production. A role name or environment flag alone is not isolation: verify the actual database/user identity and the independent host-level isolation prerequisites before replay.

## Isolated read-only recovery inventory

The command `npm run privacy-recovery:inventory` produces a mapping-readiness report from an already restored, isolated PostgreSQL staging database. It requires all of the following: `PRIVACY_RECOVERY_RESTORE_ISOLATED=true`, a non-production `NODE_ENV`, `DATABASE_URL`, and the original `PRIVACY_RECOVERY_LEDGER_PSEUDONYM_KEY`. It opens a repeatable-read, read-only transaction and reads only IDs from users, voice intros, photos and gift orders plus staged privacy events.

The report contains candidate counts, event-type/status aggregates and unresolved ledger sequence numbers. It never emits raw user/resource IDs, pseudonym references, storage paths, addresses or event payloads. A sequence gap or any unresolved/ambiguous mapping prevents a ready result. The command performs no SQL writes, domain actions, filesystem operations, media deletion, consent changes or account changes.

This is still only a preflight inventory. A ready report is not permission to release the restored environment. The current executor handles private-photo erasure, voice-intro erasure, voice-intro consent withdrawal, L3 consent withdrawal, gift-address-draft consent withdrawal, gift-order consent withdrawal, and ad-consent revocation. The distinct event `account_erasure_requested` remains unsupported and blocks the full replay range before any event is applied. Ad-consent replay conservatively turns every ad purpose off and appends a fresh immutable all-off history snapshot because the Ledger event does not encode which individual purpose was revoked; a new explicit grant is required after restore. Gift-order replay acquires the same user and pair safety locks as the live withdrawal, rechecks the recipient/order state and inactive payment status, atomically marks the order cancelled at the Ledger event time, clears the address-vault pointer, revokes the encrypted vault entry, and appends the withdrawal audit event. It refuses active/uncertain payment states and does not claim a payment void or refund. Account deletion must not be reduced to deleting a users row. Account-erasure replay remains blocked because the live flow first reconciles/cancels Paddle billing outside the destructive transaction, then suspends gift orders, removes or anonymizes a broad set of dependent records, and is still constrained by restrictive gift-order/user references. Provider verification documents currently have a database retention guard but no repository-owned upload/storage adapter, physical purge worker, or immutable purge-completion receipt; the `private_storage_key` column alone is not proof of an addressable storage object. Neither domain may be declared physically erased until its full external and database lifecycle is implemented and verified.


## Transactional delivery from the application database

Application mutations do not call the external Ledger while a PostgreSQL transaction is open. Explicit ACK-gated application operations persist their pseudonymized payload before the domain mutation and apply the mutation only after the remote Ledger acknowledgement. Database-enforced automatic gift-address-draft withdrawals use `privacy_recovery_ledger_intents`: the consent-history insert and intent are committed in the same PostgreSQL transaction. The outbox worker first converts these short-lived internal UUID references into HMAC-pseudonymized immutable outbox payloads and deletes the staging rows in the same transaction. It then delivers the outbox asynchronously using stable event IDs and retry-safe acknowledgements. Explicit recipient withdrawals are excluded from the trigger queue because they already use the ACK-gated path. During replay of `gift_address_draft_consent_withdrawn`, the executor sets transaction-local replay context containing the imported event ID and the exact mapped recipient/order UUIDs. Migration 258 requires all three values to match the new consent event and verifies that the imported Ledger event is either the exact draft-withdrawal event or the enclosing gift-order withdrawal that caused the trigger. Migration 259 extends the immutable replay receipt/effect allowlists to include gift-order and subject-only ad-consent outcomes. Migration 260 replaces the shared gift-draft cleanup path used by order transitions, account suspension/deletion, match closure, block/report and high-risk screening. It revokes every currently granted temporary-address consent even when no encrypted draft row exists; each system withdrawal is durably staged for Ledger delivery. Migration 261 serializes those safety cleanups with the draft INSERT scope guard by locking affected order rows in stable order before cleanup. An event ID alone, or a context naming another recipient/order, is rejected. The replay inserts a withdrawal with a NULL actor, preserving unknown actor provenance. During replay of `gift_order_consent_withdrawn`, the executor records the recipient as the actor because the live operation is explicitly initiated and ACK-gated by that recipient; it retains the immutable order purchase facts and leaves payment state untouched. The default Compose deployment runs `privacy-recovery-outbox` with a 15-second polling cycle, waits for migrations, uses the shared privacy-writer admission lock, and has only backend database plus outbound Ledger network access.

The payload contains a stable UUID, schema version, event type, HMAC pseudonym references and occurrence timestamp. Raw user/resource identifiers are not persisted in the outbox payload. The same UUID and byte-equivalent JSON payload are reused for every delivery attempt, so the Ledger can safely deduplicate a request accepted remotely when the client lost the acknowledgement.

The private one-shot worker (`npm run privacy-ledger:outbox-worker`) claims rows with `FOR UPDATE SKIP LOCKED`, a 60-second lease and a unique lease token. It sends only after claim commit, records a row as acknowledged only after validating the Ledger's accepted response and positive sequence, and uses bounded exponential retry. After 12 unsuccessful attempts, a row becomes `dead` and requires operator investigation; it is never silently deleted. Lease tokens prevent an expired worker from overwriting a newer worker's state.

The default Compose deployment now runs the private `privacy-recovery-outbox` service every 15 seconds. It waits for migrations, uses the shared writer-admission lock, has no published ports, and is attached only to the backend database network and outbound Ledger egress. The one-shot `npm run privacy-ledger:outbox-worker` command remains available for controlled operations. The operations health report includes pending, processing, retrying and dead-letter counts for this outbox. Alert on any dead row, sustained backlog or missing Ledger configuration.

Before any live use, apply the complete ordered migration set (including the outbox, automatic-withdrawal intent, replay-context and provenance migrations), configure all three Ledger secrets through the deployment secret manager, and verify transaction rollback, retry, duplicate delivery, worker lease expiry, and dead-letter alerting against a staging Ledger. Production remains disabled until account-erasure replay and all independent recovery prerequisites are completed.


## Physical private-media verification command

After replay has completed and every purge worker has finished, run the read-only verifier against the isolated restored database and its isolated private-media mounts:

```sh
PRIVACY_RECOVERY_RESTORE_ISOLATED=true \
PHOTO_STORAGE_DIR=/isolated/restore/photos \
VOICE_INTRO_STORAGE_DIR=/isolated/restore/voice-intros \
IDENTITY_L3_STORAGE_DIR=/isolated/restore/identity-l3 \
IDENTITY_L3_TEMP_DIR=/isolated/restore/identity-l3-temp \
node scripts/verify-private-media-privacy-recovery.js <authenticated-v5-bundle-directory>
```

The command also requires `BACKUP_MANIFEST_HMAC_SECRET`, `PRIVACY_LEDGER_AGE_IDENTITY_FILE`, a non-production `NODE_ENV`, a staging-only `DATABASE_URL`, and the explicitly configured isolated restore target. It derives both Ledger sequence boundaries from the authenticated v5 manifest and no longer accepts them as command-line values. It reads all four configured roots, including a separate empty L3 plaintext scratch root, even when a particular store has no purge obligations in the selected range. Independently of the replay event range, it rejects retained voice intros without current active voice consent, retained L3 submissions or unexpired upload tokens without current active L3 consent, and any profile photo URL that does not resolve to an asset owned by that profile. It checks immutable purge obligations/completions against the restored database and inventories every generated UUID-named object in the photo, voice and L3 roots. Each object must correspond to a live restored database reference, every live database locator must have a matching file, and every profile photo URL must resolve to a photo asset owned by that profile. Objects named by a purge obligation or pending purge queue are rejected if still present; missing live files, unknown/orphaned UUID files or unrecognized entries fail closed. All private photo, voice and L3 purge queues must be empty before verification can pass. The L3 scan also rejects abandoned `.tmp-<UUID>` encrypted-upload staging entries, including when there are zero L3 purge obligations. The command never deletes files or starts workers. Before running it, execute `npm run gifts:address-drafts:purge` in the isolated restore environment; the verifier independently rejects any gift-address draft whose persisted `expires_at` is already past, because expiry may have occurred after the backup watermark without producing a separate external withdrawal event.

Live photo and voice-intro uploads hold a per-object PostgreSQL advisory lock from before file publication through the transaction outcome. The hourly `private-media-orphan-sweep` Compose worker uses the same lock, waits at least 24 hours, and checks both live metadata and purge queues before unlinking an unreferenced generated object. Voice-intro sweep is paused while any migration journal row is active, so staged migration ciphertext is not mistaken for an orphan. If a COMMIT acknowledgement is lost, the file is retained; after the original transaction releases its lock, the sweeper either observes the committed database reference and preserves the file or removes the stale unreferenced object. The worker has no published ports and only the backend network plus the two private media volumes.

Use only disposable isolated restore mounts. A successful result proves directory-entry absence for the covered generated object names; it does **not** prove physical block overwrite, removal from storage snapshots/replicas, or erasure from backup archives. Those require separately inventoried and verified retention/replication controls. Keep the restored environment isolated until the complete replay, backup/media reconciliation and independent restore attestation have passed.
