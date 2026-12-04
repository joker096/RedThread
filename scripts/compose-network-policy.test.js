import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Docker database network is isolated from the public web proxy container', async () => {
  const compose = await readFile(new URL('../compose.yaml', import.meta.url), 'utf8');
  const lines = compose.split(String.fromCharCode(10));
  const serviceBlock = name => {
    const start = lines.indexOf(`  ${name}:`);
    assert.ok(start >= 0, `missing compose service: ${name}`);
    let end = lines.findIndex((line, index) =>
      index > start && /^(?:[a-z][a-z0-9-]*:|  [a-z][a-z0-9-]*:)$/.test(line)
    );
    if (end < 0) end = lines.length;
    return lines.slice(start + 1, end).join(String.fromCharCode(10));
  };
  const networksFor = name => {
    const line = serviceBlock(name).split(String.fromCharCode(10))
      .find(value => value.trimStart().startsWith('networks:'));
    assert.ok(line, `missing explicit network assignment for ${name}`);
    const value = line.trim().slice('networks:'.length).trim();
    assert.ok(value.startsWith('[') && value.endsWith(']'), `invalid network list for ${name}`);
    return value.slice(1, -1).split(',').map(item => item.trim());
  };

  assert.deepEqual(networksFor('db'), ['backend']);
  assert.deepEqual(networksFor('migrate'), ['backend']);
  assert.deepEqual(networksFor('ad-event-retention'), ['backend']);
  assert.deepEqual(networksFor('female-profile-exposure-retention'), ['backend']);
  assert.deepEqual(networksFor('account-reuse-retention'), ['backend']);
  assert.deepEqual(networksFor('privacy-recovery-outbox'), ['backend', 'egress']);
  assert.deepEqual(networksFor('didit-erasure'), ['backend', 'egress']);
  const diditErasureWorker = serviceBlock('didit-erasure');
  assert.match(diditErasureWorker, /cap_drop: \[ALL\]/);
  assert.match(diditErasureWorker, /no-new-privileges:true/);
  assert.match(diditErasureWorker, /read_only: true/);
  assert.match(diditErasureWorker, /DIDIT_ENVIRONMENT/);
  assert.match(diditErasureWorker, /DIDIT_API_KEY/);
  assert.match(diditErasureWorker, /VOW_DIDIT_ERASURE_DATABASE_URL/);
  assert.doesNotMatch(diditErasureWorker, /VOW_RUNTIME_DATABASE_URL/);
  assert.match(diditErasureWorker, /DIDIT_ERASURE_BATCH_SIZE/);
  assert.match(diditErasureWorker, /process-didit-erasure.js/);
  assert.match(diditErasureWorker, /sleep 30/);
  assert.match(diditErasureWorker, /migrate:\n        condition: service_completed_successfully/);
  assert.doesNotMatch(diditErasureWorker, /^    ports:/m);
  assert.doesNotMatch(diditErasureWorker, /profiles:/,
    'Didit privacy erasure must run in the default deployment, not an optional profile');
  assert.deepEqual(networksFor('private-media-orphan-sweep'), ['backend']);
  const mediaOrphanWorker = serviceBlock('private-media-orphan-sweep');
  assert.match(mediaOrphanWorker, /cap_drop: \[ALL\]/);
  assert.match(mediaOrphanWorker, /no-new-privileges:true/);
  assert.match(mediaOrphanWorker, /read_only: true/);
  assert.match(mediaOrphanWorker, /PHOTO_STORAGE_DIR/);
  assert.match(mediaOrphanWorker, /VOICE_INTRO_STORAGE_DIR/);
  assert.match(mediaOrphanWorker, /process-private-media-orphan-sweep.js/);
  assert.match(mediaOrphanWorker, /sleep 3600/);
  assert.match(mediaOrphanWorker, /private_photos:\/app\/uploads\/private-photos/);
  assert.match(mediaOrphanWorker, /private_voice_intros:\/app\/uploads\/private-voice-intros/);
  assert.doesNotMatch(mediaOrphanWorker, /ports:/);

  const privacyRecoveryWorker = serviceBlock('privacy-recovery-outbox');
  assert.match(privacyRecoveryWorker, /cap_drop: \[ALL\]/);
  assert.match(privacyRecoveryWorker, /no-new-privileges:true/);
  assert.match(privacyRecoveryWorker, /read_only: true/);
  assert.match(privacyRecoveryWorker, /PRIVACY_RECOVERY_LEDGER_URL/);
  assert.match(privacyRecoveryWorker, /PRIVACY_RECOVERY_LEDGER_HMAC_SECRET/);
  assert.match(privacyRecoveryWorker, /PRIVACY_RECOVERY_LEDGER_PSEUDONYM_KEY/);
  assert.match(privacyRecoveryWorker, /PRIVACY_RECOVERY_LEDGER_REQUIRED/);
  assert.doesNotMatch(privacyRecoveryWorker, /PRIVACY_RECOVERY_ACK_RESUMER_ENABLED/,
    'the API-owned ACK resumer must not run in the outbox worker');
  assert.match(privacyRecoveryWorker, /process-privacy-recovery-outbox.js/);
  assert.match(privacyRecoveryWorker, /sleep 15/);
  assert.match(privacyRecoveryWorker, /migrate:\n        condition: service_completed_successfully/);
  assert.doesNotMatch(privacyRecoveryWorker, /^    ports:/m,
    'the privacy Ledger worker must not publish a host port');
  const accountReuseWorker = serviceBlock('account-reuse-retention');
  assert.match(accountReuseWorker, /cap_drop: \[ALL\]/);
  assert.match(accountReuseWorker, /no-new-privileges:true/);
  assert.match(accountReuseWorker, /ACCOUNT_REUSE_CLEANUP_BATCH_SIZE/);
  assert.match(accountReuseWorker, /sleep 3600/);
  assert.match(accountReuseWorker, /migrate:\n        condition: service_completed_successfully/);
  const exposureRetentionWorker = serviceBlock('female-profile-exposure-retention');
  assert.match(exposureRetentionWorker, /cap_drop: \[ALL\]/);
  assert.match(exposureRetentionWorker, /no-new-privileges:true/);
  assert.match(exposureRetentionWorker, /FEMALE_PROFILE_EXPOSURE_CLEANUP_BATCH_SIZE/);
  assert.match(exposureRetentionWorker, /sleep 3600/);
  assert.match(exposureRetentionWorker, /migrate:\n        condition: service_completed_successfully/);
  assert.doesNotMatch(exposureRetentionWorker, /profiles:/,
    'daily exposure privacy cleanup must remain enabled in the default deployment');
  assert.deepEqual(networksFor('gift-address-draft-purge'), ['backend']);
  const giftDraftPurgeWorker = serviceBlock('gift-address-draft-purge');
  assert.match(giftDraftPurgeWorker, /cap_drop: \[ALL\]/);
  assert.match(giftDraftPurgeWorker, /no-new-privileges:true/);
  assert.match(giftDraftPurgeWorker, /GIFT_ADDRESS_DRAFT_PURGE_BATCH_SIZE/);
  assert.match(giftDraftPurgeWorker, /process-gift-address-draft-purge.js/);
  assert.match(giftDraftPurgeWorker, /sleep 60/);
  assert.match(giftDraftPurgeWorker, /migrate:\n        condition: service_completed_successfully/);
  assert.doesNotMatch(giftDraftPurgeWorker, /ports:/);
  assert.deepEqual(networksFor('gift-request-expiry'), ['backend']);
  assert.deepEqual(networksFor('identity-l3-expiry'), ['backend']);
  assert.deepEqual(networksFor('clamav'), ['backend']);
  assert.deepEqual(networksFor('identity-l3-worker'), ['backend']);
  assert.deepEqual(networksFor('identity-l3-purge-worker'), ['backend']);
  assert.deepEqual(networksFor('private-voice-intro-purge'), ['backend']);
  const clamav = serviceBlock('clamav');
  const l3Worker = serviceBlock('identity-l3-worker');
  const l3PurgeWorker = serviceBlock('identity-l3-purge-worker');
  const l3ExpiryWorker = serviceBlock('identity-l3-expiry');
  assert.match(clamav, /profiles: \["identity-l3"\]/);
  assert.doesNotMatch(clamav, /^    ports:/m, 'ClamAV must never publish its scanner port to the host');
  assert.match(clamav, /CLAMD_CONF_StreamMaxLength: 120M/);
  assert.match(clamav, /CLAMD_CONF_TemporaryDirectory: \/tmp/);
  assert.match(clamav, /tmpfs:\n      - \/tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777/,
    'ClamAV must keep streamed plaintext in bounded ephemeral storage');
  assert.match(l3Worker, /profiles: \["identity-l3"\]/);
  assert.match(l3Worker, /private_identity_l3:\/app\/uploads\/private-identity-l3:ro/,
    'the processing worker must mount encrypted media read-only');
  assert.match(l3Worker, /cap_drop: \[ALL\]/);
  assert.match(l3Worker, /no-new-privileges:true/);
  assert.match(l3Worker, /IDENTITY_L3_REQUIRE_MOUNT: "true"/,
    'the processing worker must refuse an unmounted persistent media volume');
  assert.match(l3Worker, /IDENTITY_L3_TEMP_DIR: \/run\/identity-l3-tmp/,
    'the processing worker must use a separate plaintext scratch directory');
  assert.match(l3Worker, /tmpfs:\n      - \/run\/identity-l3-tmp:rw,noexec,nosuid,nodev,size=256m,mode=0700,uid=1000,gid=1000/,
    'the worker scratch directory must be a bounded private tmpfs owned by the unprivileged node user');
  assert.match(l3Worker, /clamav:\n        condition: service_healthy/,
    'the worker must wait for a healthy malware scanner');
  assert.match(l3ExpiryWorker, /cap_drop: \[ALL\]/);
  assert.match(l3ExpiryWorker, /no-new-privileges:true/);
  assert.match(l3ExpiryWorker, /IDENTITY_L3_EXPIRY_BATCH_SIZE/);
  assert.doesNotMatch(l3ExpiryWorker, /profiles:/,
    'approval and pending-review expiry must continue while optional processing is disabled');
  assert.match(l3PurgeWorker, /--purge-only/);
  assert.match(l3PurgeWorker, /cap_drop: \[ALL\]/);
  assert.match(l3PurgeWorker, /no-new-privileges:true/);
  assert.match(l3PurgeWorker, /IDENTITY_L3_REQUIRE_MOUNT: "true"/,
    'the always-on purge worker must refuse an unmounted media volume');
  assert.doesNotMatch(l3PurgeWorker, /profiles:/,
    'privacy purge must remain active even when the optional L3 processing profile is disabled');
  assert.match(l3PurgeWorker, /private_identity_l3:\/app\/uploads\/private-identity-l3(\n|$)/,
    'the isolated purge worker requires write access to unlink encrypted media');
  assert.doesNotMatch(l3PurgeWorker, /clamav:/,
    'the purge-only worker must not depend on or access the malware scanner');
  assert.deepEqual(networksFor('api'), ['backend', 'frontend', 'egress']);

  const admissionServices = [
    'migrate', 'ad-event-retention', 'female-profile-exposure-retention',
    'account-reuse-retention', 'privacy-recovery-outbox', 'didit-erasure', 'private-media-orphan-sweep',
    'gift-address-draft-purge', 'gift-request-expiry', 'identity-l3-worker',
    'identity-l3-purge-worker', 'identity-l3-expiry', 'private-photo-purge',
    'private-voice-intro-purge', 'voice-intro-migration', 'api'
  ];
  for (const name of admissionServices) {
    const block = serviceBlock(name);
    assert.match(block, /<<: \*privacy-admission-env/,
      name + ' must enable the fail-closed runtime admission environment');
    assert.match(block, /group_add:[\s\S]*?PRIVACY_RECOVERY_WRITER_GID/,
      name + ' must join only the dedicated shared lock group');
    assert.match(block, /volumes:[\s\S]*?\*privacy-admission-volume/,
      name + ' must mount the host-owned admission lock directory read-only');
  }
  const migrationService = serviceBlock('migrate');
  assert.ok(migrationService.includes('command: ["node", "scripts/migrate.js"]'),
    'migrations must run Node directly so FD 9 is preserved across exec');
  const dockerfileAdmission = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfileAdmission, /PRIVACY_RECOVERY_REQUIRE_ADMISSION=true/);
  assert.ok(dockerfileAdmission.includes('ENTRYPOINT ["bash", "scripts/privacy-recovery-admission.sh", "writer", "--"]'),
    'overriding CMD must not bypass the shared admission wrapper');

  const photoPurgeWorker = serviceBlock('private-photo-purge');
  assert.doesNotMatch(photoPurgeWorker, /VOICE_INTRO_STORAGE_DIR|VOICE_INTRO_ENCRYPTION_KEY|private_voice_intros:/,
    'the photo purge worker must not receive or mount private voice introduction media');
  const voicePurgeWorker = serviceBlock('private-voice-intro-purge');
  assert.match(voicePurgeWorker, /restart: unless-stopped/);
  assert.match(voicePurgeWorker, /cap_drop: \[ALL\]/);
  assert.match(voicePurgeWorker, /no-new-privileges:true/);
  assert.match(voicePurgeWorker, /VOICE_INTRO_STORAGE_DIR: \/app\/uploads\/private-voice-intros/);
  assert.match(voicePurgeWorker, /VOICE_INTRO_PURGE_BATCH_SIZE/);
  assert.match(voicePurgeWorker, /process-private-voice-intro-purge.js/);
  assert.match(voicePurgeWorker, /sleep 60/);
  assert.match(voicePurgeWorker, /Private voice introduction purge failed; retrying on the next minute/,
    'a transient purge failure must be logged and retried on the next scheduled cycle');
  assert.match(voicePurgeWorker, /private_voice_intros:\/app\/uploads\/private-voice-intros/);
  assert.match(voicePurgeWorker, /migrate:\n        condition: service_completed_successfully/);
  assert.doesNotMatch(voicePurgeWorker, /VOICE_INTRO_ENCRYPTION_KEY/,
    'the deletion worker must not receive the media encryption key');
  const api = serviceBlock('api');
  const web = serviceBlock('web');
  assert.ok(api.includes('IDENTITY_L3_STORAGE_DIR: /app/uploads/private-identity-l3'));
  assert.ok(api.includes('VOICE_INTRO_STORAGE_DIR: /app/uploads/private-voice-intros'),
    'the API must mount and use the private voice introduction storage root');
  assert.ok(api.includes('VOICE_INTRO_ENCRYPTION_KEY: ${VOICE_INTRO_ENCRYPTION_KEY:-}'),
    'only the API may receive the voice introduction encryption key');
  assert.equal((compose.match(/^      - private_voice_intros:\/app\/uploads\/private-voice-intros$/gm) || []).length, 4,
    'API, purge worker, orphan reconciler, and opt-in migration runner must share exactly the same named private volume');
  assert.ok(api.includes('ACCOUNT_REUSE_HMAC_KEY: ${ACCOUNT_REUSE_HMAC_KEY:-}'));
  assert.ok(api.includes('PRIVACY_RECOVERY_LEDGER_REQUIRED: ${PRIVACY_RECOVERY_LEDGER_REQUIRED:-true}'),
    'the API must receive the fail-closed Ledger requirement flag');
  assert.ok(api.includes('PRIVACY_RECOVERY_ACK_RESUMER_ENABLED: ${PRIVACY_RECOVERY_ACK_RESUMER_ENABLED:-true}'),
    'the API must receive the ACK resumer enablement flag');
  assert.ok(api.includes('IDENTITY_L3_ENCRYPTION_KEY: ${IDENTITY_L3_ENCRYPTION_KEY:-}'));
  assert.match(api, /cap_drop: \[ALL\]/);
  assert.match(api, /no-new-privileges:true/);
  assert.ok(api.includes('IDENTITY_L3_REQUIRE_MOUNT: "true"'));
  assert.ok(api.includes('IDENTITY_L3_TEMP_DIR: /run/identity-l3-tmp'));
  assert.ok(api.includes('GOOGLE_CLIENT_ID: ${GOOGLE_CLIENT_ID:-}'), 'Google client ID must reach only the API container');
  assert.doesNotMatch(web, /^      GOOGLE_CLIENT_ID:/m, 'Google client ID must not be injected into the web container');
  assert.match(api, /tmpfs:\n      - \/run\/identity-l3-tmp:rw,noexec,nosuid,nodev,size=256m,mode=0700,uid=1000,gid=1000/,
    'moderator plaintext staging must use a bounded private tmpfs');

  assert.ok(api.includes('private_identity_l3:/app/uploads/private-identity-l3'));
  assert.doesNotMatch(web, /IDENTITY_L3_ENCRYPTION_KEY|IDENTITY_L3_TEMP_DIR|private_identity_l3|VOICE_INTRO_ENCRYPTION_KEY|private_voice_intros/,
    'L3 media storage and encryption key must be API-only');
  assert.deepEqual(networksFor('web'), ['frontend']);

  const diditVariables = [
    'DIDIT_ENVIRONMENT',
    'DIDIT_SANDBOX_KEY_CONFIRMED',
    'DIDIT_LIVE_KEY_CONFIRMED',
    'DIDIT_API_KEY',
    'DIDIT_WORKFLOW_ID',
    'DIDIT_APPLICATION_ID',
    'DIDIT_WEBHOOK_SECRET',
    'DIDIT_WEBHOOK_SECRET_PREVIOUS'
  ];
  for (const name of diditVariables) {
    assert.match(api, new RegExp('^      ' + name + ':', 'm'),
      name + ' must be passed only to the server API container');
    assert.doesNotMatch(web, new RegExp('^      ' + name + ':', 'm'),
      name + ' must never be exposed to the web container');
  }
  assert.ok(api.includes('DIDIT_ENVIRONMENT: ${DIDIT_ENVIRONMENT:-sandbox}'));
  assert.ok(api.includes('DIDIT_SANDBOX_KEY_CONFIRMED: ${DIDIT_SANDBOX_KEY_CONFIRMED:-false}'));
  assert.ok(api.includes('DIDIT_LIVE_KEY_CONFIRMED: ${DIDIT_LIVE_KEY_CONFIRMED:-false}'));

  assert.ok(compose.includes(`  backend:
    internal: true`));
  assert.ok(compose.includes(`  frontend:
    internal: true`));
  assert.ok(compose.includes(`  private_voice_intros:
`), 'voice intro data must use a named persistent volume');
  assert.doesNotMatch(serviceBlock('db'), /^    ports:/m,
    'PostgreSQL must not publish a host port');
});

test('Nginx streams L3 video uploads without plaintext disk buffering', async () => {
  const nginx = await readFile(new URL('../docker/nginx.conf', import.meta.url), 'utf8');
  const dockerfile = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.doesNotMatch(nginx, /root \/usr\/share\/nginx\/html|index\\.html|try_files/,
    'the mobile API gateway must not serve a public SPA');
  assert.doesNotMatch(dockerfile, /COPY --from=build \/app\/dist \/usr\/share\/nginx\/html/,
    'the Nginx image must not package the Vow web frontend');
  assert.match(nginx, /Cross-Origin-Opener-Policy.*same-origin-allow-popups/, 'GIS popup isolation must be configured on the static document response');
  const vite = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  assert.match(vite, /Cross-Origin-Opener-Policy.*same-origin-allow-popups/, 'local development must use the same GIS popup policy');
  const uploadStart = nginx.indexOf('location = /api/identity/l3/upload {');
  assert.notEqual(uploadStart, -1, 'L3 upload must have a dedicated exact-match Nginx location');
  const uploadEnd = nginx.indexOf('\n    }', uploadStart);
  assert.ok(uploadEnd > uploadStart, 'L3 upload location must be closed');
  const uploadBlock = nginx.slice(uploadStart, uploadEnd);
  assert.match(uploadBlock, /client_max_body_size 110m;/);
  assert.match(uploadBlock, /client_body_timeout 180s;/);
  assert.match(uploadBlock, /proxy_request_buffering off;/,
    'plaintext video bodies must stream directly to the API, never to Nginx disk buffers');
  assert.match(uploadBlock, /proxy_send_timeout 180s;/);
  assert.match(uploadBlock, /proxy_read_timeout 180s;/);

  const genericStart = nginx.indexOf('location /api/ {');
  assert.notEqual(genericStart, -1);
  const genericEnd = nginx.indexOf('\n    }', genericStart);
  const genericApiBlock = nginx.slice(genericStart, genericEnd);
  assert.match(genericApiBlock, /client_max_body_size 9m;/,
    'the larger video limit must not weaken unrelated API request limits');
});
