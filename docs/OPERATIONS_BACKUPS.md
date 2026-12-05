# PostgreSQL backup and restore runbook

## Create a backup

Use a deployment secret manager for DATABASE_URL and BACKUP_AGE_RECIPIENT; do not commit credentials. Install PostgreSQL client tools and age on a trusted Linux backup host. Generate an age recipient key pair and keep the private identity offline or in a dedicated secret manager; only the public recipient belongs in BACKUP_AGE_RECIPIENT.

## Runtime writer admission for the application stack

Before starting any API or worker container, provision one persistent host lock directory shared by every Compose service built from the API image. Do not place it under `/run` or another volatile filesystem: the maintenance marker must survive a host reboot so an interrupted deletion/restore cannot silently reopen writers.

```bash
# Choose and record one numeric GID consistently across every host.
PRIVACY_RECOVERY_WRITER_GID='<numeric-writer-group-id>'
PRIVACY_RECOVERY_WRITER_LOCK_DIR=/var/lib/vow-privacy-admission
groupadd --system --gid "$PRIVACY_RECOVERY_WRITER_GID" vow-privacy-writers
install -d -o root -g "$PRIVACY_RECOVERY_WRITER_GID" -m 2750 "$PRIVACY_RECOVERY_WRITER_LOCK_DIR"
install -o root -g "$PRIVACY_RECOVERY_WRITER_GID" -m 0640 /dev/null "$PRIVACY_RECOVERY_WRITER_LOCK_DIR/writers.lock"
```

Set `PRIVACY_RECOVERY_WRITER_GID` and `PRIVACY_RECOVERY_WRITER_LOCK_DIR` in the protected Compose environment. Compose mounts the pre-existing directory read-only into every API, migration, retention and purge container, adds only the configured supplementary group, and refuses to create a missing host path. The API image entrypoint acquires the shared lock before running any command; each database-writing Node entrypoint independently verifies the inherited FD 9 and fails closed when invoked directly. The guard activates whenever `NODE_ENV=production` (or `PRIVACY_RECOVERY_REQUIRE_ADMISSION=true`), so host-managed production services must also set `PRIVACY_RECOVERY_WRITER_LOCK_FILE=/var/lib/vow-privacy-admission/writers.lock` and `PRIVACY_RECOVERY_WRITER_GID` and launch through `privacy-recovery-admission.sh writer -- ...`. A direct `node ...` or `npm run ...` production launch without FD 9 is rejected. Runtime scripts remain root-owned inside the image.

Do not start or restart the application stack until the host directory and lock file have the exact ownership and modes above. The Docker daemon administrator can always override container entrypoints or mount arbitrary files; therefore restrict Docker socket/context access to the trusted deployment and maintenance operators. The admission protocol protects ordinary Compose starts, automatic restarts and direct Node invocations by the unprivileged service account; it is not a security boundary against a hostile host root or Docker administrator.

Before any backup, provision the dedicated writer-admission lock on the trusted host. The lock directory must be owned by root and the configured writer group with mode `2750`; the lock file must be root-owned by that group with mode `0640`. Add the backup service account to the group and set the numeric GID. The drain controller is required for maintenance mode; a backup writer only needs the lock and group configuration.

```bash
export PRIVACY_RECOVERY_WRITER_LOCK_FILE=/var/lib/vow-privacy-admission/writers.lock
export PRIVACY_RECOVERY_WRITER_GID='<numeric-writer-group-id>'
export BACKUP_DIR=/secure/backups
export BACKUP_RETENTION_DAYS=30
export BACKUP_AGE_RECIPIENT='age1...'
npm run backup:postgres
```

The npm entrypoint invokes `privacy-recovery-admission.sh writer`; the backup script independently verifies that inherited FD 9 refers to the configured lock inode and carries a live shared flock. Direct/manual invocation of `scripts/backup-postgres.sh` without that descriptor fails closed. The shared lock remains held for the complete pg_dump-to-age stream, so exclusive privacy maintenance cannot begin while the backup is reading the database. `backup:private-media` and `backup:bundle` use the same admission protocol; the bundle holds one exclusive snapshot lock across PostgreSQL, all three media volumes and Ledger capture. Do not remove the FD checks or call the underlying scripts outside the admission wrapper.

The script streams pg_dump directly into age, so plaintext database contents are not written to disk. It creates a custom-format encrypted backup with `--no-tablespaces`; source-cluster tablespace names and filesystem locations are not carried into the archive. Restore independently passes `pg_restore --no-tablespaces` as defense in depth, so a staging restore cannot select or create objects in a source tablespace merely because that tablespace exists in the target cluster. It restricts local permissions, writes a SHA-256 checksum and removes encrypted local backups past the configured retention. It refuses to run without age and a recipient. A local backup is not a disaster-recovery plan: copy the encrypted artifact to off-site/object storage with restricted access and lifecycle policies.

## Separate Compose media volumes — complete v5 bundle coverage

The Compose stack stores private photos, voice introductions and encrypted Identity L3 documents in three separate named volumes: `private_photos`, `private_voice_intros` and `private_identity_l3`. In production Compose, `PRIVATE_MEDIA_REQUIRE_MOUNT=true` is set on the API and media workers; the API validates both photo and voice mountpoints and enforces `0700` roots before opening its listener, while each purge/orphan worker repeats the check before processing. The v5 `backup:bundle` format captures all three separately under one exclusive writer-admission barrier and records the PostgreSQL snapshot's highest acknowledged/applied Ledger sequence separately from the external export watermark. Supply their mounted paths as `PHOTO_STORAGE_DIR`, `VOICE_INTRO_STORAGE_DIR` and `IDENTITY_L3_STORAGE_DIR`; all three must be real, non-overlapping directories. The manifest authenticates the three independent encrypted archives together with PostgreSQL and the full encrypted Privacy Ledger export. The backup preflight also refuses to create a v5 bundle while `provider_verification_documents` contains any rows: this category has no repository-owned storage adapter, archive root, physical-purge worker or restore attestation yet. Do not bypass that refusal or delete the metadata rows to make a backup pass; first implement and verify the provider's actual private-object lifecycle. A database-only backup is not a complete backup for those records.

Coordinated v4/v5 bundles now have local root-level retention. After the new snapshot is fully written and synced, `backup-bundle.sh` runs `expire-backup-bundles.mjs`; `BACKUP_BUNDLE_RETENTION_DAYS` defaults to 30 and must be a positive integer. It creates a private `.bundle-retention.lock`; restore holds a shared `flock` from before manifest validation until all restore inputs have been snapshotted, for the entire restore, while retention holds the exclusive lock for verification and deletion. Provision/preserve this lock file with the backup root and do not remove or replace it while backups or restores may run. When upgrading an existing backup root that predates the lock, provision it once before restoring:

```bash
: "${OPS_BACKUP_BUNDLE_DIR:?Set the protected backup bundle root}"
lock_file="$OPS_BACKUP_BUNDLE_DIR/.bundle-retention.lock"
if [[ ! -e "$lock_file" && ! -L "$lock_file" ]]; then
  (umask 077; set -o noclobber; : > "$lock_file") 2>/dev/null || true
fi
test -f "$lock_file" && test ! -L "$lock_file" && test "$(stat -c '%h' -- "$lock_file")" = "1"
chmod 600 -- "$lock_file"
``` The pass never removes the current snapshot, recent bundles, symlinks, incomplete directories, or bundles whose HMAC-authenticated manifest, manifest checksum, five artifact digests, or sidecars fail verification. Invalid old bundles are retained for investigation and cause a non-zero command result. This local policy does not replace the separately configured and verified off-host lifecycle policy.

Before reading any media, `backup-bundle.sh` verifies that all three configured source roots are actual mountpoints; a missing volume or empty overlay directory is not accepted as a successful backup. The standalone media-backup script applies the same mount check and rejects source hardlinks, which the restore format deliberately does not accept. Backup artifacts are fsynced before success, and retention refuses hardlinked artifacts rather than unlinking only one name.

A v4/v5 restore creates one isolated staging root with `private-photo/`, `private-voice-intro/` and `identity-l3/` children. Each child and the root receive a `.vow-restore-pending` marker. Keep the whole root isolated, map each child to its corresponding staging volume, and run the privacy replay and physical verifier against all three roots plus a separate empty L3 scratch root before any activation. Standalone `backup:private-media` remains available for an individual volume, but it must not be represented as a complete Vow backup. This procedure does not prove erasure from historical backups, off-site replicas or storage-provider version history; backup retention and deletion obligations require a separately defined policy.

## Restore drill

A restore must target a newly provisioned, isolated staging database. The wrapper never creates, drops, truncates or cleans a database: it checks that the target has no user schemas or objects and refuses to continue otherwise. It also verifies the connected database name uses the dedicated `vow_restore_test` or `vow_restore_dst_` naming convention, so a normal application/production database name is rejected before restore. Do not point it at the live application database.

The restore path uses three separate identities; do not reuse one role for all stages:

1. A short-lived bootstrap/admin identity provisions the database and roles. It is never supplied to `pg_restore` or the verifier.
2. A dedicated `NOLOGIN` owner role owns the empty staging database and all restored objects. A dedicated restore LOGIN is granted exactly one membership in that owner role with `INHERIT FALSE, SET TRUE` and no admin option. The owner role itself must have no memberships and must be granted to no role other than this restore LOGIN. The login must not be a superuser, database/schema creator, or have TEMP or direct object write privileges. The wrapper verifies both sides of this membership boundary and runs `pg_restore --role="$RESTORE_OWNER_ROLE"`; it refuses to proceed if the owner is not the database owner, is login-capable/elevated, has inherited roles, is shared with another grantee, or the restore login inherits owner rights.
3. A separate read-only verifier LOGIN is provisioned after restore. Grant it only the required SELECT privileges on restored schemas, relations and sequences. It must not be a member of owner or restore roles and must not have TEMP, CREATE, or write privileges. The privacy-recovery target guard remains strict; do not run it as the restore login or owner.

Example provisioning SQL (replace suffixes and use a secret manager for the password; run as the isolated staging bootstrap administrator):

```sql
CREATE ROLE vow_restore_owner_example NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE vow_restore_login_example LOGIN PASSWORD '<secret>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT vow_restore_owner_example TO vow_restore_login_example WITH INHERIT FALSE, SET TRUE;
CREATE DATABASE vow_restore_dst_example OWNER vow_restore_owner_example;
GRANT CONNECT ON DATABASE vow_restore_dst_example TO vow_restore_login_example;
REVOKE TEMPORARY ON DATABASE vow_restore_dst_example FROM PUBLIC;
```

The database owner role receives its database/schema ownership capabilities; the restore LOGIN does not inherit them. Do not grant the verifier membership in either role. After restore, provision a separate verifier with direct read-only grants to the restored public schema (including the Ledger outbox, automatic intent, ACK-gated operation and `privacy_recovery_restore_imports` provenance tables), and validate it through an independent connection before any inventory/replay operation:

```sql
CREATE ROLE vow_restore_verify_example LOGIN PASSWORD '<secret>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT CONNECT ON DATABASE vow_restore_dst_example TO vow_restore_verify_example;
GRANT USAGE ON SCHEMA public TO vow_restore_verify_example;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO vow_restore_verify_example;
REVOKE TEMPORARY ON DATABASE vow_restore_dst_example FROM vow_restore_verify_example;
```

The verifier must have no role memberships, schema/database CREATE, TEMP, table/column writes or sequence write privileges, and no EXECUTE access to user-defined SECURITY DEFINER functions or procedures. The all-table SELECT grant is intentional: the restore gate checks the full privacy state, including `privacy_recovery_ledger_intents`, `privacy_recovery_ledger_outbox` and `privacy_recovery_operations`, and fails if any intent/outbox delivery or ACK-gated operation remains incomplete.

Keep the age identity out of the application host and shell history. Supply it through a protected secret file and use a separate `RESTORE_DATABASE_URL` so the restore target cannot be confused with the application's `DATABASE_URL`:

```bash
sha256sum --check /secure/backups/vow-postgres-YYYYMMDDTHHMMSSZ.dump.age.sha256
RESTORE_DATABASE_URL='postgresql://vow_restore_login_example@staging-db/vow_restore_test' \
RESTORE_OWNER_ROLE='vow_restore_owner_example' \
RESTORE_CONFIRM_STAGING=I_UNDERSTAND_THIS_IS_A_DISPOSABLE_STAGING_DATABASE \
ARCHIVE_FILE=/secure/backups/vow-postgres-YYYYMMDDTHHMMSSZ.dump.age \
AGE_IDENTITY_FILE=/secure/keys/vow-backup-identity.txt \
bash scripts/restore-postgres.sh
```

The wrapper requires Python 3 to snapshot the archive, checksum and identity through `O_NOFOLLOW` file descriptors into a private mode-0700 temporary directory. It bounds the archive to 1 TiB, checksum sidecar to 4 KiB and identity file to 64 KiB, and verifies SHA-256 against those immutable copies before connecting to PostgreSQL. The temporary identity directory entry is unlinked after opening an inherited descriptor for `age`, so forced process termination does not leave a copied key pathname behind. It requires an empty target, then streams age decryption directly to `pg_restore`; the remaining private input snapshots are removed on exit. It does not write a plaintext dump to disk and does not use `--clean`, `DROP DATABASE`, or overwrite existing objects. It uses `--role="$RESTORE_OWNER_ROLE" --exit-on-error --single-transaction --no-owner --no-acl` so restored objects belong to the dedicated NOLOGIN owner and a failed restore rolls back instead of leaving a partially restored staging database; pipeline failures are fatal. Never put the private identity or database password in a command committed to the repository.

Automated regression coverage is included in `npm test`: `scripts/restore-postgres.test.js` exercises checksum, empty-target and pipeline failure handling with isolated fake client commands; `scripts/restore-postgres.integration.test.js` performs a real encrypted backup and restore against disposable PostgreSQL databases using `age`, `pg_dump` and `pg_restore`, with a non-inheriting restore LOGIN and NOLOGIN database/object owner. `scripts/restore-postgres-roles.integration.test.js` separately proves the PostgreSQL 16 role membership, object ownership and read-only verifier boundaries. The CI job installs these tools and runs the integration drill when `DATABASE_URL` is configured. It verifies restored rows and confirms that a second restore into a now-non-empty target is refused without changing existing data. A production-grade restore drill must additionally verify application invariants and record elapsed recovery time.

Verify schema/migrations, account access, profiles, matches, messages, photo metadata and billing state. Do not restore production data into an unapproved development environment. Delete staging copies after verification. The database restore does not restore private media; use the separate private-media restore procedure and reconcile deletion tombstones, consent and moderation state before enabling access.

## Automatic privacy Ledger ACK repair

The API contains a separate ACK-saga resumer for `privacy_recovery_operations`. It is not the transactional Ledger outbox worker: the outbox worker delivers staged events, while the ACK resumer revisits operations whose Ledger acknowledgement was persisted but whose domain-application step did not finish. The API interval runs one bounded batch of up to 25 operations every 15 seconds and uses the durable operation lease/claim protocol; it does not hold PostgreSQL row locks while making Ledger HTTP requests.

Compose passes both switches explicitly to the API container:

- `PRIVACY_RECOVERY_LEDGER_REQUIRED=true` keeps the Ledger dependency mandatory and fail-closed.
- `PRIVACY_RECOVERY_ACK_RESUMER_ENABLED=true` enables the in-process ACK repair interval, but it only starts when the Ledger-required flag is also true.

Keep both enabled in a deployment that uses the external Privacy Ledger. Do not set either flag on the separate `privacy-recovery-outbox` service; that service must only run the outbox delivery loop. The API defaults both values to true in Compose, but production configuration should still state them explicitly in the protected environment and verify the resolved Compose configuration before rollout. If the Ledger endpoint or credentials are missing/invalid, the Ledger-required path must remain unavailable rather than silently falling back to local-only privacy mutations.

Monitor the `privacy_recovery_ack_gated_operations` row in `npm run ops:health`. It reports pending and acknowledged-but-unapplied work, including the oldest outstanding operation age, without exposing user identifiers. The existing health thresholds warn when outstanding work is at least 60 minutes old and become critical at 24 hours; any failed health report must page/notify the responsible operator through the configured monitoring channel. Run the health report every 15 minutes or faster. A non-zero backlog is not automatically evidence of failure if a Ledger round-trip is in progress, but an increasing count or an oldest-age alert requires investigation. The one-shot `npm run privacy:reconcile-ledger-acks` command is an operator diagnostic/recovery fallback, not a replacement for the API interval.

A deployment/configuration regression test asserts that both flags are passed to `api` and that the outbox worker does not receive the ACK-resumer switch. The API resumer is deliberately opt-in at the application-code level and does not run merely because the outbox worker is active.

## Backup and deletion-queue health report

Run the read-only operations report from a trusted scheduler or monitoring runner with a read-only PostgreSQL account and access to the encrypted backup directories:

```bash
DATABASE_URL='postgresql://ops_reader@db-host/vow_app' \
OPS_BACKUP_BUNDLE_DIR=/secure/backups/vow-bundles \
BACKUP_MANIFEST_HMAC_SECRET='...' \
npm run ops:health
```

The report covers private-photo and voice purge queues, identity-L3 purge jobs, automatic gift-address Ledger intents, Ledger outbox delivery, ACK-gated privacy operations and gift-address TTL. It returns pending/due/retrying/failed counts, oldest outstanding work and maximum attempts without exposing user IDs or storage paths. Provision the scheduler's database account with only the grants required by this aggregate query:

```sql
CREATE ROLE vow_ops_reader LOGIN PASSWORD '<secret>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT CONNECT ON DATABASE vow_app TO vow_ops_reader;
GRANT USAGE ON SCHEMA public TO vow_ops_reader;
GRANT SELECT (created_at, next_attempt_at, attempts)
  ON private_photo_purge_queue, private_voice_intro_purge_queue TO vow_ops_reader;
GRANT SELECT (created_at, status, next_attempt_at, attempts)
  ON identity_l3_media_purge_jobs TO vow_ops_reader;
GRANT SELECT (created_at, status, next_attempt_at, lease_expires_at, attempts)
  ON privacy_recovery_ledger_outbox TO vow_ops_reader;
GRANT SELECT (created_at) ON privacy_recovery_ledger_intents TO vow_ops_reader;
GRANT SELECT (created_at, status) ON privacy_recovery_operations TO vow_ops_reader;
GRANT SELECT (expires_at) ON gift_address_drafts TO vow_ops_reader;
REVOKE TEMPORARY ON DATABASE vow_app FROM vow_ops_reader;
```

Do not grant this role membership in the application owner role or any write privileges. It also requires the v5 bundle root, authenticates the latest manifest with `BACKUP_MANIFEST_HMAC_SECRET`, verifies checksums for PostgreSQL, photo, voice, L3 and Ledger archives, and measures the completed snapshot age. Legacy per-volume backup directories remain optional supplemental checks.

Exit codes are suitable for cron/monitoring integration: `0` healthy, `1` warning, `2` critical or report failure. Defaults warn when a queue has more than 100 pending jobs or its oldest job is at least 60 minutes old; failed L3 purge jobs and work older than 24 hours are critical. Backup age warns at 26 hours and becomes critical at 48 hours. Thresholds are configurable in `scripts/ops-health-report.js`.

The health report re-hashes all five artifacts in the latest bundle and verifies its manifest HMAC on each run; it does not decrypt them. `backup:verify` checks every retained v4/v5 bundle and can additionally authenticate/decrypt every archive. Run it after backup creation and before off-site replication:

```bash
npm run backup:verify
```

This command verifies every v4/v5 bundle's HMAC-authenticated manifest, all five archive digests and sidecar filenames, rejects symlinks, and fails on missing/malformed/mismatched artifacts. Exit code `0` means the complete bundle is configured and verified; `1` means a verification failure; `2` means the complete bundle is missing or configuration is incomplete. Schedule it after backup creation and before off-site replication; continue to perform isolated restore drills. When `AGE_IDENTITY_FILE` points to a regular, non-symlink age identity, the verifier also authenticates all five encrypted payloads: PostgreSQL through `pg_restore --list`, media through `tar --list`, and Ledger through the NDJSON export verifier. Decrypted content is never written to disk. Without that identity the report explicitly returns `cryptographic_validation: not_configured`, so checksum/HMAC verification alone must not be represented as proof of decryptability or restore readiness.
 An unset backup directory is reported as `not_configured`, not as proof that a backup exists.

Healthchecks.io's Hobbyist plan is $0 and includes 20 monitored jobs, but the provider describes it as intended for personal infrastructure; its FAQ says commercial use is tolerated while expecting businesses to eventually upgrade. Treat it as a development/pre-launch option only unless the provider confirms suitability for Vow. Create one check for the Vow operations report and store its base Ping URL as a secret named `OPS_HEALTHCHECKS_PING_URL` on the trusted scheduler. The report sends a success POST only when healthy and a `/fail` signal for warning/critical results; it sends only aggregate queue counts and backup freshness metadata, not user IDs or filesystem paths. The integration accepts HTTPS URLs on `hc-ping.com` only.

Set `OPS_BACKUP_BUNDLE_DIR` and `BACKUP_MANIFEST_HMAC_SECRET` in the protected scheduler environment. Keep `OPS_REQUIRE_BACKUPS=true` so a missing or unauthenticated complete bundle is critical. Example protected cron schedule (15-minute cadence):

```cron
# /etc/vow/ops.env (mode 0600) contains DATABASE_URL, OPS_BACKUP_BUNDLE_DIR,
# BACKUP_MANIFEST_HMAC_SECRET, OPS_HEALTHCHECKS_PING_URL and OPS_REQUIRE_BACKUPS=true
*/15 * * * * cd /srv/vow && set -a && . /etc/vow/ops.env && set +a && npm run ops:health
```

Configure the Healthchecks check for a 15-minute schedule with a suitable grace period. Do not put the ping URL or database credentials in the repository or command history; use a protected environment file or secret manager. The ping is outbound, so no inbound port or public PostgreSQL access is required.

The repository does not activate a scheduler, webhook, external monitoring account or database exposure. Before launch, run the report from a trusted external scheduler/monitoring runner (or a protected host cron) using secrets. Do not expose PostgreSQL publicly just to make monitoring work; prefer a private tunnel or an outbound agent.

## Production checklist

- Schedule the script using the deployment scheduler or cron; scheduling is not enabled automatically by this repository.
- Alert on failed or missing backups.
- Keep database backups encrypted, access-controlled and separate from the application host.
- Keep the complete v5 bundle (PostgreSQL, all three private media volumes and Ledger export) off-host; use a separate encrypted replica with versioning and lifecycle rules where available.
- Define recovery point objective, recovery time objective, retention and deletion policy.
- Run a restore drill before public launch and regularly afterward.

## Encrypted private-media backup

The application stores private photos and voice introductions in separate persistent volumes. Back them up separately from PostgreSQL using the same off-host age recipient policy:

```bash
chmod +x scripts/backup-private-media.sh
PRIVATE_MEDIA_DIR=/srv/vow/private-media \\
BACKUP_DIR=/secure/backups/private-media \\
BACKUP_RETENTION_DAYS=30 \\
BACKUP_AGE_RECIPIENT='age1...' ./scripts/backup-private-media.sh
```

Run once for each private-media volume (for example, the photo volume and the voice-introduction volume). The script rejects a symlinked root and symlinks within the tree, streams a tar archive directly into age without writing a plaintext archive, restricts artifact permissions, writes a SHA-256 checksum, and applies local retention. The backup directory must be outside the source media tree. Store the age identity separately from both the application host and encrypted backups.

### Consistent backup window

A standalone PostgreSQL dump and media archive do not form a coordinated snapshot. `npm run backup:bundle` uses the root-only `snapshot` admission mode. Configure `PRIVACY_RECOVERY_DRAIN_EXECUTABLE` and `PRIVACY_RECOVERY_RESUME_EXECUTABLE` as separate root-owned, singly-linked, non-writable controller scripts: the first stops every long-lived writer service, and the second starts them again. Snapshot mode creates the sticky marker, runs the drain controller, and holds the exclusive admission lock across all captures. It starts writer services while the marker and lock still block admission; only after the resume controller returns successfully does it remove the marker and release the lock. The resume controller must not wait for writer readiness. If capture or resume fails, the marker remains and writer admission stays closed; on resume failure the helper invokes the drain controller again. This quiesces only processes that use the shared admission helper; direct SQL sessions, external schedulers or host-level writers that bypass it must be stopped separately. Record the UTC time and exact artifact names. Do not describe the result as a provider-level atomic snapshot.

### Restore private media into an isolated staging directory

First verify the artifact checksum. Restore only into a new, empty directory on an isolated host; do not extract directly over a live volume:

```bash
sha256sum --check /secure/backups/private-media/vow-private-media-YYYYMMDDTHHMMSSZ.tar.age.sha256
install -d -m 0700 /srv/vow/restore/private-media
age --decrypt --identity /secure/keys/vow-backup-identity.txt \\
  /secure/backups/private-media/vow-private-media-YYYYMMDDTHHMMSSZ.tar.age \\
  | tar --extract --file=- --directory=/srv/vow/restore/private-media --no-same-owner --no-same-permissions
```

Prefer the automated restore wrapper so checksum verification and staging-directory safeguards are applied consistently:

```bash
mkdir -p /srv/vow/restore
ARCHIVE_FILE=/secure/backups/private-media/vow-private-media-YYYYMMDDTHHMMSSZ.tar.age \\
AGE_IDENTITY_FILE=/secure/keys/vow-backup-identity.txt \\
RESTORE_DESTINATION=/srv/vow/restore/private-media \\
bash scripts/restore-private-media.sh
```

The destination must be a new path beneath an existing, real (non-symlink) parent directory. The script verifies the SHA-256 digest before decryption, requires private regular non-symlink archive/checksum/identity files (no group/other access), refuses existing destinations (including symlinks), creates the staging directory with mode 0700, and streams age output directly into tar without writing a plaintext archive. The encrypted input snapshot is capped at 20 GiB by default before it is copied to temporary storage; set `RESTORE_MAX_ENCRYPTED_ARCHIVE_BYTES` to a positive byte count up to 1 TiB when a verified backup legitimately exceeds that default. The copy loop enforces the limit even if the source file grows after its initial `fstat`. The decrypted tar preflight also defaults to a 20 GiB aggregate regular-file budget, a 2 GiB per-file budget, and 1,000,000 filesystem entries, with configurable `RESTORE_MAX_UNPACKED_MEDIA_BYTES`, `RESTORE_MAX_MEDIA_FILE_BYTES` and `RESTORE_MAX_MEDIA_ENTRIES` caps (each bounded to 1 TiB or 10,000,000 entries as appropriate); member paths are limited to 4,096 UTF-8 bytes. Sparse files and GNU/SCHILY sparse extensions are rejected so logical expansion cannot bypass the byte accounting. Tests prove oversized individual members and sparse archives fail before staging extraction. If decryption or extraction fails, it removes the staging directory it created. It never restores over an existing directory. Run it only on an isolated host with a trusted archive and key; after restoration, reconcile deletion tombstones, consent, moderation and application references before mounting any data.

Validate the restored file count, sizes, expected UUID-based filenames, and application metadata references before mounting the restored directory. Restore voice introductions only when the matching dedicated `VOICE_INTRO_ENCRYPTION_KEY` is available; the key is not included in the media archive. Verify authenticated decryption of a controlled test recording with the matching key. Losing or rotating that key without a tested re-encryption/recovery procedure makes existing recordings unreadable.

#### Voice-introduction key escrow and rotation boundary

The voice media encryption key and the age backup identity are separate secrets with different purposes. The age identity decrypts backup archives; `VOICE_INTRO_ENCRYPTION_KEY` decrypts individual voice recordings after the media archive has been restored. Escrow both independently. Never derive one from the other, store either beside the encrypted backups, or put either in Git, CI logs, shell history or the application image.

Generate a dedicated 32-byte key only in a trusted secret-management environment:

```bash
openssl rand -hex 32
```

Store the exact 64-character hexadecimal value in the deployment secret manager and maintain a separately controlled offline recovery copy. Restrict access to the service identity and designated recovery custodians; record key ownership, creation date and recovery procedure without recording the key itself. Before relying on the escrow copy, retrieve it in an isolated recovery environment and authenticate-decrypt a controlled, non-user test recording. Do not print decrypted audio or key material in logs.

**Versioned key envelope is now supported for new writes, but bulk rotation is not yet enabled.** New deployments may configure `VOICE_INTRO_KEYRING` as a JSON object mapping stable key IDs to 64-character hexadecimal AES-256 keys, and `VOICE_INTRO_ACTIVE_KEY_ID` to the key ID used for new recordings. Keep `VOICE_INTRO_ENCRYPTION_KEY` configured with the original legacy key for every existing `VOWVOICE1` recording until the inventory has been migrated and independently verified. New writes use the authenticated `VOWVOICE2` envelope, which binds the key ID into AES-256-GCM additional authenticated data; reads select the matching key by ID. Unknown IDs fail closed. The legacy key and each keyring key are separate secret values and must remain in the secret manager, never in Git or backup archives.

Example shape (use placeholders only; never commit real keys):

```bash
VOICE_INTRO_KEYRING='{"voice-2026-01":"<64-hex-key>","voice-2026-02":"<64-hex-key>"}'
VOICE_INTRO_ACTIVE_KEY_ID='voice-2026-02'
VOICE_INTRO_ENCRYPTION_KEY='<legacy-64-hex-key>'
```

This format support alone does **not** migrate existing recordings or authorize removal of the legacy key. Bulk rotation remains disabled until a separately reviewed migration inventories every retained database reference, decrypts each source, writes and authenticates a staged versioned ciphertext, verifies all staged files, then safely switches file/metadata references with a recoverable journal and rollback window. Keep the old key available until the migration is complete and the rollback window is formally closed. Do not rotate by simply changing an environment variable. If the key is suspected compromised, suspend voice upload/playback and follow an approved incident-specific migration; do not silently discard old key material.


#### Identity L3 key escrow and rotation boundary

The encrypted Identity L3 volume is protected by a second encryption layer inside the age-encrypted backup archive. The age identity decrypts the archive; the V3 keyring resolves per-object AES-256-GCM keys, while `IDENTITY_L3_ENCRYPTION_KEY` remains the legacy V2 key for objects without a key ID. These are independent recovery secrets. Escrow the age identity, every retained V3 key, the active key ID and the legacy V2 key separately from the archives and from voice-introduction keys. Never store key material beside the encrypted archives, in Git, CI logs, shell history or the application image.

Legacy L3 objects use the `VOWL3V2` envelope (magic, 12-byte nonce, AES-256-GCM ciphertext and 16-byte tag) and have no key ID. New writes with a configured keyring use the `VOWL3V3` envelope, which embeds a stable key ID and authenticates the complete header plus server-generated object key as AES-256-GCM additional authenticated data. Reads support both formats: V2 uses the retained legacy `IDENTITY_L3_ENCRYPTION_KEY`; V3 resolves the embedded key ID from `IDENTITY_L3_ENCRYPTION_KEYRING`. Successfully decrypting the bundle with age does **not** prove that restored L3 objects are readable. A recovery copy is not considered verified until an isolated restore drill authenticates and decrypts controlled synthetic L3 objects from every retained envelope/key ID. Do not use a real person's identity document as a test fixture, and do not log plaintext or key material.

**Key selection is now versioned, but bulk re-encryption is not implemented.** Changing `IDENTITY_L3_ACTIVE_KEY_ID` changes the key used for new uploads only; it does not rotate existing objects. Do not remove an old key until an inventory proves no retained V3 object or recoverable backup needs it, and until an isolated restore drill succeeds. Legacy V2 objects remain dependent on the original `IDENTITY_L3_ENCRYPTION_KEY`. A future bulk re-encryption workflow still requires an inventory of every retained database reference and physical object, staged re-encryption with authentication checks, a recoverable journal/rollback window, and proof that all dependent backups remain recoverable. If compromise is suspected, suspend L3 upload/review access and use an approved incident-specific recovery plan; do not discard the old key.

### Read-only voice recording inventory

Before planning any re-encryption, run the inventory from a trusted host that can reach the database and the mounted private voice volume:

```bash
DATABASE_URL='...' VOICE_INTRO_STORAGE_DIR=/srv/vow/private-voice npm run voice-intros:inventory
```

The command opens a PostgreSQL `REPEATABLE READ READ ONLY` transaction and reads only `storage_path` values from `profile_voice_intros` and `private_voice_intro_purge_queue`. It scans UUID-named encrypted files in the configured voice directory, reads only a short ciphertext header, and reports aggregate counts for legacy `VOWVOICE1`, versioned `VOWVOICE2` key IDs, missing references, queued files, orphan files, malformed envelopes and unsafe paths. It does not decrypt audio, print user IDs or file paths, write database rows, modify files, or remove anything. Exit code 2 indicates missing references, unsafe paths or malformed ciphertext; exit code 1 indicates a configuration/runtime failure.

Run it with a least-privilege database account that can only `SELECT` from the two voice tables. The database transaction is explicitly read-only as a second guard. Review any discrepancy and reconcile deletion/consent state before authorizing a separate migration. Inventory counts are a snapshot, not a lock: pause uploads, replacements, moderation transitions and purge workers during a future migration window, then take a fresh inventory immediately before it starts. This inventory is not proof that any key can decrypt a recording; it only identifies envelope versions and key IDs.

### Deletion and retention safety

Backups are immutable historical copies and may contain media that has since been deleted from the live service. Restrict access, use short documented retention, and expire off-site copies according to the approved privacy/deletion policy. A restore must not silently re-publish old media: keep the restored service isolated, replay account-deletion and media-purge tombstones from a separately retained deletion ledger where available, and reconcile against current consent and moderation state before enabling access. Do not restore a historical media volume into a live service without this reconciliation.

## Recovery validation

A backup is not considered verified merely because the command exited successfully. A restore drill must use a fresh isolated PostgreSQL database and fresh media directories, verify checksums before decryption, restore both database and media, run schema/migration and application-level integrity checks, and confirm that private media remains inaccessible without authorization and the correct encryption key. Record the recovery point, elapsed restore time, missing/orphaned media counts, and test outcome. Production scheduling, off-site replication, alert delivery, key escrow, and a deletion ledger are deployment responsibilities and are not activated by these scripts.



### Read-only V1 → V2 migration preflight

After the inventory is clean and every purge-queued recording has been reconciled, run the additional authentication preflight from a trusted maintenance host:

```bash
DATABASE_URL='postgresql://voice_ops_reader@db-host/vow_app' \
VOICE_INTRO_STORAGE_DIR=/srv/vow/private-voice \
VOICE_INTRO_KEYRING='{"voice-2026-02":"<64-hex-key>"}' \
VOICE_INTRO_ACTIVE_KEY_ID='voice-2026-02' \
VOICE_INTRO_ENCRYPTION_KEY='<legacy-64-hex-key>' \
npm run voice-intros:migration-preflight
```

Use a database role with only `SELECT` privileges on `profile_voice_intros` and `private_voice_intro_purge_queue`. The command uses a repeatable-read, read-only transaction; opens each retained encrypted file without following symlinks; authenticates V1 with the legacy key or V2 with its key ID; then encrypts and decrypts a candidate V2 envelope in memory to verify the configured active key. Plaintext and temporary candidate buffers are cleared after each record. The report contains aggregate counts only and never emits user IDs, file paths, key IDs or audio bytes.

This is a **preflight only**: it does not create staged files, update references, write a journal, pause workers, or modify database rows. It fails closed on missing/unsafe files, authentication failures, duplicate references, or any reference that is also queued for purge. A successful result is not authorization to migrate and is not a substitute for a coordinated maintenance window and tested backups.

The actual migration remains a separate, explicitly approved operation. Before it is designed or run, uploads, replacements, moderation transitions and purge workers must be paused; take and verify coordinated database/media backups; preserve V1 ciphertext and the legacy key for rollback; and establish a recoverable journal and crash-resume procedure. Never remove V1 ciphertext or the legacy key automatically. Do not run a migration against live or production storage without explicit approval.



## Persistent migration journal and guarded worker

Migrations `234_voice_intro_migration_journal.sql` and `235_voice_intro_migration_worker_leases.sql` provide the durable journal, append-only transition history, optimistic versioning, and fenced worker leases. The repository layer implements atomic claim with `FOR UPDATE SKIP LOCKED`, lease renewal/release, compare-and-swap transitions, and transactional profile-reference switching, rollback, and completion with purge-queue enqueueing.

The guarded worker and encrypted-file helpers are implemented in:

- `server/voiceIntroMigrationWorker.js`
- `server/voiceIntroMigrationRepository.js`
- `server/voiceIntroMigrationFiles.js`
- `server/voiceIntroStorage.js`

The worker processes at most one leased journal row per call to `processNextVoiceIntroMigration(pool, options)`. It authenticates the source ciphertext, stages and authenticates a versioned encrypted file, switches the database reference and journal state atomically, retains the original through the rollback window (24 hours by default), and then enqueues the old ciphertext for the existing purge worker. If staged ciphertext becomes invalid after the reference switch while the original remains authentic, it attempts an atomic reference rollback and queues the staged file for purge. Lease tokens plus monotonically increasing generations fence stale workers.

Filesystem handling rejects symlinked storage-root ancestors, unsafe/non-regular ciphertext files and group/other file permissions. Staged files use deterministic journal UUID names, exclusive creation, mode `0600`, fsync, checksums and authenticated round-trip verification. Plaintext is processed in memory only and buffers are cleared; the migration worker does not write plaintext temporary files.

**Activation remains intentionally disabled.** The worker is a library entrypoint only: it is not registered as a scheduler, API route, application startup task, or executable CLI. Importing it does not run a migration; there is no `--apply` command. CI uses synthetic encrypted fixtures and disposable PostgreSQL only. No user recording, production storage, or live profile reference is modified by these tests.

Before any separately approved live execution, all of the following remain required: escrow and independently recover both legacy and target voice keys; verify coordinated encrypted PostgreSQL and private-media backups and complete an isolated restore drill; confirm persistent storage and backup consistency; pause uploads, replacements, moderation transitions and purge workers for the maintenance window; run the complete procedure against synthetic fixtures; review journal events, reference changes, rollback and purge outcomes; define operational ownership, alerting and a controlled operator entrypoint. Keep the legacy ciphertext and key until the rollback window is formally closed and dependent backups/recovery procedures are verified. Passing CI does not satisfy these deployment gates.

The read-only inventory and V1-to-V2 migration preflight described above remain prerequisites for planning. They do not start the worker, authorize migration, or modify files or database rows. Never connect the worker to live data or schedule it without separate explicit approval.


## Recovery reconciliation gate: deletions and consent withdrawals

A successful PostgreSQL/media restore is not safe to expose merely because both archives decrypt and their checksums match. Restoring a snapshot from before a later account deletion or consent withdrawal can reintroduce an active account, profile/photo metadata, an earlier voice-consent grant, or references to private media that the user subsequently asked to erase.

The in-database purge queues and tombstones are part of the database snapshot. They do not contain deletion or withdrawal events that occurred after that snapshot was taken. A coordinated database/media backup window prevents a mismatched pair of snapshots; it does not prevent an older, otherwise valid recovery point from rolling back later privacy actions.

**Hard gate:** keep every restored environment isolated and unavailable to users until all deletion, media-removal and consent-withdrawal events newer than the restored database recovery point have been replayed and verified. Do not mount restored private media into an application-serving volume, enable discovery/playback, or permit account access before this gate is satisfied.

The repository now contains the signed append client, Cloudflare Worker + D1 ledger source, authenticated export/verification tooling, v4/v5 bundle integration, and an isolated replay coordinator for the currently supported event types. However, the Worker/D1 resource and secrets are not provisioned, and the independent off-host export destination and provider-level PostgreSQL/media snapshot identities are not operationally verified. `account_erasure_requested` also remains unsupported by replay. Consequently, a restore from an older snapshot still cannot be released until the external ledger is provisioned, every event in the selected range is resolved, provider/host isolation evidence is accepted, and the complete isolated restore drill succeeds.

Before Production, provision and operationally verify the implemented recovery mechanism, then complete its remaining acceptance work:
- Provision the independently durable, access-restricted, append-only privacy ledger outside the PostgreSQL backup failure domain, or configure PostgreSQL PITR/WAL archiving with a verified recovery point that includes those transactions.
- Bind each backup set to independently obtained PostgreSQL recovery timestamp/LSN and provider media snapshot/version identifiers; do not use estimated or operator-invented values.
- On restore, determine the event/WAL range after that recovery point, replay the privacy actions idempotently against the isolated staging database and restored media, and verify that deleted accounts remain non-discoverable, withdrawn-consent media remains unavailable, and all required physical purges are completed or durably queued.
- Fail closed if the event source, recovery watermark, media snapshot identity, or replay verification is unavailable or incomplete. Keep the restored environment isolated; do not silently treat missing evidence as an empty deletion backlog.
- Add integration tests that restore a pre-deletion snapshot, replay a later synthetic deletion and consent withdrawal, and prove that the account/media cannot become visible or playable. Also test interrupted replay and safe idempotent retry.

Until external ledger provisioning, provider snapshot identity, host-wide writer isolation, complete event resolution, and the isolated restore drill are independently evidenced, encrypted backup integrity and archive round-trip tests are necessary but not sufficient for a Production recovery claim. No live account data should be used in these tests.


## Off-host privacy recovery ledger design

The Worker + D1 implementation, API append integration, encrypted export tooling, and event contract are documented in [PRIVACY_RECOVERY_LEDGER.md](./PRIVACY_RECOVERY_LEDGER.md) and `privacy-ledger/`. The external Worker/D1 resource, credentials, and separately controlled off-site export destination are not provisioned or active. Provision and verify them before Production; this remains a hard recovery gate. Remote ledger acknowledgement is a prerequisite to committing the covered privacy mutations. An independently retained export is still required before claiming provider-independent disaster recovery.


## Private-media restore archive member safety

The automated `scripts/restore-private-media.sh` wrapper snapshots the encrypted archive, checksum and age identity through no-follow file descriptors. It unlinks the temporary identity pathname after pinning it to an inherited descriptor, so the decryption process does not depend on a persistent copied-key file. It then performs a streaming preflight of the authenticated decrypted tar archive before creating the staging directory or extracting any member. The preflight uses Python's standard-library tar reader and accepts only regular files and directories. It enforces total unpacked file bytes, per-file expanded bytes, entry count and path length limits; rejects GNU/SCHILY sparse-file extensions so logical expansion cannot bypass accounting; and rejects absolute paths, parent-directory traversal, duplicate normalized paths, file/directory path conflicts, symlinks, hardlinks, devices, FIFOs and other special entries. The archive is decrypted a second time for extraction only after the preflight succeeds; neither pass writes a plaintext archive to disk.

This policy matches the private-media backup contract: the media volume is expected to contain only regular files and directories. Do not weaken the restore filter to accommodate links or special files. If the application later requires another object type, design and test an explicit safe representation rather than restoring arbitrary tar link metadata.

Regression tests cover symlink and hardlink members, parent traversal, checksum mismatch, interrupted decryption, existing/symlink destinations, and cleanup of partial staging output. A restore is still restricted to an isolated new directory and must pass deletion/consent reconciliation before the data is mounted or exposed.


## Coordinated PostgreSQL + private-media backup bundles

Use the bundle wrapper when a database snapshot, all three private-media volumes and the full Ledger export must be retained and restored as one named recovery point. It must run with root privileges because it acquires the exclusive snapshot admission lock. It invokes the existing encrypted streaming backup scripts with one shared snapshot ID while cooperative writers are blocked, then writes a v5 manifest that binds the PostgreSQL archive, all three private-media volume archives and the encrypted Privacy Ledger export to their SHA-256 digests, records `privacy_ledger_snapshot_sequence` from the drained PostgreSQL ACK/applied boundary separately from `privacy_ledger_watermark`, and declares `snapshot_consistency=writer_quiesced`. Existing standalone backup commands remain supported and retain their shared-lock semantics.

Create a bundle from a trusted root-capable backup runner (prefix with `sudo` when the operator is not already root):

```bash
export DATABASE_URL='postgresql://backup_role@db-host/vow_app'
export PHOTO_STORAGE_DIR=/srv/vow/private-photos
export VOICE_INTRO_STORAGE_DIR=/srv/vow/private-voice-intros
export IDENTITY_L3_STORAGE_DIR=/srv/vow/private-identity-l3
export BACKUP_AGE_RECIPIENT='age1...'
export BACKUP_MANIFEST_HMAC_SECRET='...'
export PRIVACY_RECOVERY_LEDGER_URL='https://your-ledger.workers.dev'
export PRIVACY_RECOVERY_LEDGER_HMAC_SECRET='...'
export PRIVACY_LEDGER_AGE_RECIPIENT='age1...'
export BACKUP_DIR=/secure/backups/vow-bundles
export PRIVACY_RECOVERY_WRITER_LOCK_FILE=/var/lib/vow-privacy-admission/writers.lock
export PRIVACY_RECOVERY_WRITER_GID=1234
export PRIVACY_RECOVERY_DRAIN_EXECUTABLE=/usr/local/sbin/vow-drain-writers
export PRIVACY_RECOVERY_RESUME_EXECUTABLE=/usr/local/sbin/vow-resume-writers
sudo --preserve-env=DATABASE_URL,PHOTO_STORAGE_DIR,VOICE_INTRO_STORAGE_DIR,IDENTITY_L3_STORAGE_DIR,BACKUP_AGE_RECIPIENT,BACKUP_MANIFEST_HMAC_SECRET,PRIVACY_RECOVERY_LEDGER_URL,PRIVACY_RECOVERY_LEDGER_HMAC_SECRET,PRIVACY_LEDGER_AGE_RECIPIENT,BACKUP_DIR,PRIVACY_RECOVERY_WRITER_LOCK_FILE,PRIVACY_RECOVERY_WRITER_GID,PRIVACY_RECOVERY_DRAIN_EXECUTABLE,PRIVACY_RECOVERY_RESUME_EXECUTABLE npm run backup:bundle
```

The wrapper creates a new private directory per snapshot and refuses to overwrite an existing ID. If any capture fails, it removes the incomplete bundle directory and leaves writer admission closed. The v5 manifest is HMAC-authenticated with `BACKUP_MANIFEST_HMAC_SECRET`; keep this secret separate from the Ledger request HMAC secret and supply the same secret from the trusted restore secret store. Restore verifies the HMAC before trusting any manifest field, then verifies the encrypted PostgreSQL, photo, voice, L3 and full Privacy Ledger exports, including the pinned Ledger watermark and event count. The wrapper publishes `manifest.txt`, `manifest.hmac` and their checksums before the snapshot admission marker can be removed. Keep the complete directory together in off-site storage. The manifest records cooperative writer quiescence, not a provider-level atomic snapshot; host-level writers that bypass admission remain outside the guarantee. Before creating the bundle, `backup:bundle` runs `assert-privacy-ledger-backup-ready.mjs` under the exclusive snapshot barrier. It refuses the snapshot unless automatic Ledger intents are empty, every outbox row is acknowledged (including no dead letters), every ACK-gated operation is applied, and no temporary gift-address draft has expired. Drain the outbox and resolve failures before retrying; otherwise PostgreSQL could contain a committed privacy mutation whose event is not yet present in the pinned external Ledger export. The under-barrier preflight recheck uses the dedicated safe-abort exit status: because no archive has been created, the admission wrapper starts the writer services again and reopens admission only after the resume controller succeeds. The package-level preflight runs before the wrapper, so a known backlog is rejected without stopping writers at all. Any later capture/resume failure retains the sticky maintenance marker and remains an operator-recovery condition.

Restore PostgreSQL and all three media volumes into isolated staging targets:

```bash
BACKUP_BUNDLE_DIR=/secure/backups/vow-bundles/<snapshot-id> \
BACKUP_MANIFEST_HMAC_SECRET='...' \
AGE_IDENTITY_FILE=/secure/escrow/vow-age-identity.txt \
RESTORE_DATABASE_URL='postgresql://vow_restore_login_example@db-host/vow_restore_dst_example' \
RESTORE_OWNER_ROLE='vow_restore_owner_example' \
RESTORE_CONFIRM_STAGING=I_UNDERSTAND_THIS_IS_A_DISPOSABLE_STAGING_DATABASE \
RESTORE_DESTINATION=/srv/vow/restore-staging/private-media \
npm run restore:bundle
```

The restore wrapper verifies the authenticated v4/v5 manifest and all five artifact digests (PostgreSQL, photo, voice, L3 and Ledger) before invoking the existing PostgreSQL and media restore guards. Legacy v1/v2 bundles remain unauthenticated and less consistent; v3 bundles cover one media root only and require a valid manifest HMAC. If PostgreSQL restore succeeds but a media-volume restore fails, keep the database staging target isolated; the wrapper removes an incomplete v4/v5 media staging root on normal failure, while an interrupted restore leaves its pending marker for operator cleanup. The multi-volume staging root and each media child receive `.vow-restore-pending` and must not be mounted or activated until the privacy-Ledger replay and physical-verification gates are satisfied. The integration test uses disposable PostgreSQL databases, synthetic files, and a temporary age identity; it does not access live user data or activate a backup schedule. The final read-only media/privacy verifier must be invoked with the authenticated v5 bundle directory (`node scripts/verify-private-media-privacy-recovery.js <authenticated-v5-bundle-directory>`), with `BACKUP_MANIFEST_HMAC_SECRET` and `PRIVACY_LEDGER_AGE_IDENTITY_FILE` supplied from the isolated restore secret store. It derives the snapshot/export watermarks from the HMAC-verified manifest and independently compares the complete staged PostgreSQL event range to the decrypted archive; do not pass hand-entered sequence values or treat the low-level staging result as an archive provenance attestation.


## Transactional privacy recovery Ledger outbox

Every API-side privacy recovery event is now inserted into `privacy_recovery_ledger_outbox` using the same PostgreSQL transaction as the domain mutation. The row contains only the stable event UUID and pseudonymized event payload; raw user/resource identifiers are not copied into the delivery queue. A transaction rollback therefore removes both the domain change and its pending Ledger event.

The default Compose deployment runs the private `privacy-recovery-outbox` worker every 15 seconds after migrations; the one-shot command remains available for controlled operations:

```bash
npm run privacy-ledger:outbox-worker
```

Do not expose the worker as a public HTTP endpoint. The Compose worker is attached only to the backend database network and outbound Ledger egress. It claims work with `FOR UPDATE SKIP LOCKED`, a per-claim lease token and bounded lease expiry; retries always send the original event UUID and payload. Ledger acceptance is recorded only after a valid durable acknowledgement with a positive sequence number. Failed events use bounded exponential backoff and move to `dead` after 12 attempts; alert on any dead row or sustained pending backlog. The worker also stages automatic gift-address consent withdrawals from the transactional intent table before delivering the outbox batch.

Read-only queue checks:

```sql
SELECT status, count(*) AS events, min(created_at) AS oldest_created_at,
       max(attempts) AS max_attempts
FROM privacy_recovery_ledger_outbox
GROUP BY status
ORDER BY status;
```

Before enabling production recovery, configure the Ledger URL, HMAC secret and pseudonym key in the deployment secret manager, apply migrations, run the worker against a staging Ledger, and test rollback, retry, duplicate delivery, lease expiry and dead-letter alerting.


### Identity L3 encryption key rotation

Identity L3 supports a versioned V3 envelope. Configure `IDENTITY_L3_ENCRYPTION_KEYRING` as a JSON object mapping stable key IDs to 64-character hexadecimal keys, and set `IDENTITY_L3_ACTIVE_KEY_ID` to the key used for new uploads. Retain every key ID referenced by existing V3 objects. Keep `IDENTITY_L3_ENCRYPTION_KEY` set to the original single-key value while any legacy V2 objects remain: V2 has no key ID, so it cannot be decrypted from the keyring alone. Changing the active key ID affects new uploads only; it does not re-encrypt existing objects. Back up key material separately in an approved secrets manager or escrow and verify recovery before retiring any old key. Never put key material in the backup bundle, repository, or database.


### PostgreSQL runtime login boundary

Migrations continue to connect with the database bootstrap/owner account. Every API and background service in Compose uses the separately provisioned `VOW_RUNTIME_DATABASE_URL`; it must not point at `POSTGRES_USER`. Migration 271 creates the non-login `vow_app_runtime` group with DML (SELECT/INSERT/UPDATE/DELETE) on existing application tables, USAGE/SELECT on sequences, and matching default privileges for objects created by the migration owner. It does not grant ownership, schema CREATE, TRUNCATE, role administration, or database creation. For first-time setup, leave `VOW_RUNTIME_DATABASE_URL` empty and run `docker compose run --rm migrate` (only the migration service uses the bootstrap URL). Then copy the provisioning script into the database container and execute it interactively as the bootstrap DBA: `docker compose cp scripts/provision-runtime-database-login.sql db:/tmp/provision-runtime-database-login.sql`, followed by `docker compose exec db psql -U "${POSTGRES_USER:-vow_user}" -d "${POSTGRES_DB:-vow_app}" -v runtime_login=vow_app_runtime_login -f /tmp/provision-runtime-database-login.sql`. The psql prompt requests the new password twice. Set `VOW_RUNTIME_DATABASE_URL` to `postgresql://vow_app_runtime_login:<URL-encoded-password>@db:5432/<database>` before starting the full Compose stack. Runtime services receive an empty URL if this variable is omitted; they will fail closed rather than falling back to the bootstrap owner. Do not put the bootstrap password in the runtime URL. This is a shared least-privilege runtime group for current API/workers, not yet per-service table-level isolation; further splitting requires a verified SQL-access matrix for each worker.

### Dedicated privacy recovery operator login

Migration 270 creates the `vow_privacy_recovery_operator` NOLOGIN group but intentionally grants it to no application or worker account. Provision one dedicated human-operated login only after migrations have completed, using a trusted DBA session. The provisioning script prompts for the password, grants CONNECT to the database selected by that psql session, verifies that the login has exactly the intended non-inheriting `SET ROLE` membership, and commits role creation and grants atomically. A failed or interrupted run rolls back the new role; it does not leave a partially provisioned login.

```bash
docker compose cp scripts/provision-privacy-recovery-operator.sql db:/tmp/provision-privacy-recovery-operator.sql
docker compose exec db psql -U "${POSTGRES_USER:-vow_user}" -d "${POSTGRES_DB:-vow_app}" \\
  -v operator_login=vow_privacy_operator_incident01 \\
  -f /tmp/provision-privacy-recovery-operator.sql
```

Use a unique login name matching `vow_privacy_operator_<lowercase-id>` and store its password in the approved secret manager. Do not grant this role to runtime services, migrations, or the bootstrap account. For an approved incident, supply the dedicated login in `DATABASE_URL` only to the one-shot `npm run privacy:operator-requeue -- <outbox|l3> <target-uuid> <ticket-ref> \"<reason>\" --confirm` command. The command executes `SET ROLE vow_privacy_recovery_operator`; the database functions enforce same-transaction append-only audit and immutable target identity. Never use ad-hoc SQL to reset terminal jobs.
 Migration 272 also removes the database-level `TEMPORARY` grant from `PUBLIC` (PostgreSQL's default) and removes `EXECUTE` on existing `public`-schema functions from `PUBLIC`; it disables the migration owner's default `PUBLIC EXECUTE` grant for future functions. These are database-wide ACL changes, not role-local revokes. Review any trusted operator/maintenance accounts that legitimately need temporary tables or public-function execution and grant those privileges explicitly to those roles after migration. Never restore either grant to `PUBLIC` or to `vow_app_runtime`. The migration checks effective runtime privileges with PostgreSQL's `has_database_privilege` and `has_function_privilege`, including privileges inherited through `PUBLIC`.
