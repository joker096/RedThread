import { assertPrivacyRecoveryAdmission } from './privacyRecoveryAdmissionGuard.js';
import { hasProviderVerificationDocumentsForUser } from './providerVerificationDocumentPurge.js';
import { ensureDiditErasureJobForUser, hasDiditErasureJobForUser, hasUnpurgedIdentityProviderSessionsForUser } from './identityVerificationProviderPurge.js';
assertPrivacyRecoveryAdmission();
import 'dotenv/config';
import { lstat, readFile, unlink } from 'node:fs/promises';
import { queuePrivatePhotoPurges } from './photoPurge.js';
import { decryptVoiceIntro, encryptVoiceIntro, parseVoiceIntroEncryptionKeyring, persistVoiceIntroReview, queuePrivateVoiceIntroPurges, resolvePrivateVoiceIntroPath, validateVoiceIntro, ensurePrivateVoiceIntroStorageRoot } from './voiceIntroStorage.js';
import { VOICE_INTRO_CONSENT_VERSION, isCurrentVoiceIntroConsentVersion } from './voiceIntroConsent.js';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { validateAdEventPayload, classifyDuplicateAdEvent, hasExplicitAdConsent, evaluateAdEventFrequency, isAdEventCollectionEnabled } from './adEvents.js';
import { evaluateAdCampaignEligibility, isCampaignCountryAllowed, resolveProfileCountryCode } from './adCampaignRegistry.js';
import { AD_EVENT_FREQUENCY_COUNTS_SQL } from './adEventFrequencyQuery.js';
import { revokeGiftAddressVaultEntry, normalizeGiftAddress } from './giftAddressVault.js';
import { decryptGiftAddressDraft, encryptGiftAddressDraft, GIFT_ADDRESS_DRAFT_CONSENT_VERSION, GIFT_ADDRESS_DRAFT_TTL_MS, parseGiftAddressDraftKeyring } from './giftAddressDraft.js';
import { lockGiftAddressDraftOrder, withdrawGiftAddressDraft } from './giftAddressDraftService.js';
import { validateGiftDecisionInput } from './giftDecisionInput.js';
import { projectGiftOrderStatus } from './giftOrderStatusProjection.js';
import { normalizeGiftRequestInput } from './giftRequestInput.js';
import { createGiftOrderRequest, listGiftCatalogForMatch, acquireGiftOrderRateLocks, acquireGiftSafetyPairLock, acquireGiftSafetyUserLocks, recipientGiftAcceptanceLimitReached, expireStaleGiftRequestsForPair, enqueueExpiredGiftPaymentReconciliation, notifyGiftRequestUpdate, hasPendingRecipientDecline } from './giftOrderCreationService.js';
import { evaluateGiftConsentWithdrawalEligibility, normalizeGiftSafetyAuditReason } from './giftDeliveryPolicy.js';
import { normalizeAdConsentPreferences, serializeAdConsentPreferences, hasAdConsentRevocation, getAdConsentLifecycleGeneration, isSameAdConsentLifecycle, AD_CONSENT_VERSION } from './adConsentPreferences.js';
import { derivePrivacyRecoveryOperationId, runAckGatedPrivacyRecoveryOperation, runAckGatedPrivacyRecoveryBatch } from './privacyRecoveryOperations.js';
import { resumePendingPrivacyRecoveryLedgerAcks } from './privacyRecoveryAckResumer.js';
import { consumeIdentityL3UploadCapability, IDENTITY_L3_CONSENT_NOTICE, IDENTITY_L3_CONSENT_VERSION, IdentityL3UploadTokenError, issueIdentityL3UploadCapability } from './identityL3UploadTokens.js';
import { assertIdentityL3StorageReady, assertIdentityL3TemporaryStorageReady, clearIdentityL3TemporaryFiles, deleteIdentityL3Object, IDENTITY_L3_MAX_MEDIA_BYTES, IdentityL3StorageError, openIdentityL3Stream, parseIdentityL3EncryptionKeyring, storeIdentityL3Stream } from './identityL3Storage.js';
import { sanitizeProfileImage } from './photoSecurity.js';
import { cleanupPrivateMediaUploadAfterFailure } from './privateMediaUploadCleanup.js';
import { acquirePrivateMediaObjectLock, releasePrivateMediaObjectLock } from './privateMediaObjectLock.js';
import { ensurePrivateMediaStorageRoot, writePrivateMediaFileDurably } from './privateMediaStorage.js';
import { moderateProfilePhoto, canModeratorViewPendingPhoto } from './photoModeration.js';
import { createDiditSession, DiditSessionNotCreatedError, isDiditConfigured, isDiditStatus, projectDiditStatus, shouldApplyDiditStatusUpdate, verifyDiditWebhook, isDiditUuid } from './diditIdentity.js';
import { canInteract as canIdentityInteract } from './identityAccessPolicy.js';
import { DIDIT_FREE_MONTHLY_SESSION_LIMIT, releaseDiditSessionReservation } from './diditQuota.js';
import express from 'express';
import { resolveTrustProxyHops } from './trustProxyConfig.js';
import { applyMobileCorsHeaders, createMobileAuthRouter, isAllowedMobileOrigin, readMobileAccessToken } from './mobileAuthRoutes.js';
import { hashMobileToken } from './mobileTokens.js';
import { verifyGoogleIdTokenClaims } from './googleIdToken.js';
import { buildUserDataExport } from './userDataExport.js';
import { screenProfilePrivate, screenTextPrivate } from './privacyScreening.js';
import { withPooledTransaction, rollbackPooledTransaction } from './withPooledTransaction.js';
import { isUnresolvedTimedPremiumWithoutProvider } from './paddleBilling.js';
import { recordDiditSessionDuringErasure } from './diditErasureReservation.js';
import { normalizeMatchMessageHistoryOptions, matchMessageHistoryOrder, toChronologicalMessageHistory } from './matchMessageHistory.js';
import { FEMALE_FREE_DAILY_PROFILE_LIMIT, canCreateFemaleFreeMatch, hasFemalePremiumAccess, remainingFemaleDailyProfiles } from './femaleFreeTierPolicy.js';
import rateLimit from 'express-rate-limit';
import { PostgresRateLimitStore } from './postgresRateLimitStore.js';
import pg from 'pg';
import { isValidAssessment, isValidDealbreakers, assessmentCompatibilityBreakdown, explainAssessmentCompatibility, financialAlignment, ASSESSMENT_VERSION } from './relationshipAssessment.js';
import {
  createAccountReuseDigest,
  createSessionToken,
  hashPassword,
  hashSessionToken,
  isAdultDate,
  isValidEmail,
  normalizeEmail,
  verifyPassword
} from './security.js';

const { Pool } = pg;
const app = express();
// Trust only the explicitly configured number of proxy hops; never arbitrary forwarded headers.
app.set('trust proxy', resolveTrustProxyHops(process.env.TRUST_PROXY_HOPS));
const port = Number.parseInt(process.env.API_PORT || '3001', 10);
const databaseUrl = process.env.DATABASE_URL;
const sessionDurationSeconds = 60 * 60 * 24 * 30;
const sessionCookieName = 'nit_session';
const emailVerificationRequired = process.env.EMAIL_VERIFICATION_REQUIRED === 'true' || (process.env.NODE_ENV === 'production' && process.env.EMAIL_VERIFICATION_REQUIRED !== 'false');
const allowedOrigin = process.env.APP_ORIGIN || 'http://localhost:3000';
const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();

const pool = databaseUrl
  ? new Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      // Integration tests can opt into a bounded query wait to surface lock/query stalls.
      statement_timeout: Number.parseInt(process.env.PG_STATEMENT_TIMEOUT_MS || '0', 10) || undefined,
      ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
    })
  : null;

async function withActiveAccountRead(userId, callback) {
  return withPooledTransaction(pool, async client => {
    await acquireGiftSafetyUserLocks(client, userId);
    const account = await client.query(
      "SELECT 1 FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [userId]
    );
    if (!account.rowCount) return { active: false };
    const value = await callback(client);
    return { active: true, value };
  });
}
async function withActiveModeratorRead(userId, callback) {
  return withActiveAccountRead(userId, async client => {
    const role = await client.query('SELECT role FROM users WHERE id = $1', [userId]);
    if (!['admin', 'moderator'].includes(role.rows[0]?.role)) return { forbidden: true };
    return callback(client);
  });
}


app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  // One-time verification/reset tokens can appear in the URL; never leak them in Referer headers.
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.post('/api/paddle/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  const apiKey = process.env.PADDLE_API_KEY;
  const secret = process.env.PADDLE_WEBHOOK_SECRET;
  if (process.env.PADDLE_ENVIRONMENT !== 'sandbox' || !apiKey || !secret || !Buffer.isBuffer(req.body)) {
    return res.status(503).json({ error: 'paddle_sandbox_webhook_not_configured' });
  }
  const signature = req.get('paddle-signature') || '';
  if (!signature) return res.status(400).json({ error: 'missing_paddle_signature' });

  let event;
  try {
    const { Paddle, Environment } = await import('@paddle/paddle-node-sdk');
    const paddle = new Paddle(apiKey, { environment: Environment.sandbox });
    event = await paddle.webhooks.unmarshal(req.body.toString('utf8'), secret, signature);
  } catch (error) {
    console.warn('Paddle sandbox webhook signature or payload rejected:', error?.message || 'invalid_signature');
    return res.status(400).json({ error: 'invalid_paddle_webhook_signature' });
  }

  try {
    const { processPaddleEvent } = await import('./paddleBilling.js');
    const result = await processPaddleEvent(pool, event);
    const eventType = event.eventType || event.event_type;
    if (result?.reconciliationRequired &&
        ['adjustment.created', 'adjustment.updated'].includes(eventType)) {
      // The immutable webhook/adjustment and reconciliation case are already
      // committed. Log only the provider event ID; never log the raw payload.
      console.warn('Paddle adjustment queued for manual reconciliation:', {
        eventId: event.eventId || event.event_id
      });
    }
    return res.status(200).json({ received: true });
  } catch (error) {
    console.error('Paddle webhook processing failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'paddle_webhook_processing_failed' });
  }
});

app.post('/api/didit/webhook', express.json({ limit: '256kb', strict: true }), async (req, res) => {
  const secret = process.env.DIDIT_WEBHOOK_SECRET;
  if (!isDiditConfigured() || !secret || !req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(503).json({ error: 'didit_webhook_not_configured' });
  }
  const signature = req.get('x-signature-v2') || '';
  const previousSignature = req.get('x-signature-v2-previous') || '';
  const timestampHeader = req.get('x-timestamp') || '';
  if (!verifyDiditWebhook({ payload: req.body, signature, previousSignature, timestampHeader,
    secret, previousSecret: process.env.DIDIT_WEBHOOK_SECRET_PREVIOUS })) {
    return res.status(401).json({ error: 'invalid_didit_webhook_signature' });
  }
  const event = req.body;
  if (event.webhook_type !== 'status.updated') return res.status(200).json({ received: true, ignored: true });
  const eventTime = new Date(Number(event.created_at) * 1000);
  if (event.environment !== process.env.DIDIT_ENVIRONMENT || event.application_id !== process.env.DIDIT_APPLICATION_ID ||
      event.workflow_id !== process.env.DIDIT_WORKFLOW_ID || !isDiditUuid(event.event_id) ||
      !isDiditUuid(event.session_id) || !Number.isSafeInteger(event.created_at) ||
      event.created_at <= 0 || !isDiditStatus(event.status) || !Number.isFinite(eventTime.getTime())) {
    return res.status(400).json({ error: 'invalid_didit_status_event' });
  }
  try {
    await withPooledTransaction(pool, async client => {
      const session = await client.query(
        'SELECT user_id, provider_status, status, provider_event_at FROM identity_verifications WHERE provider = \'didit\' AND provider_environment = $2 AND provider_session_id = $1 FOR UPDATE',
        [event.session_id, event.environment]
      );
      // Do not bind an account from vendor_data; only our persisted session mapping is authoritative.
      if (!session.rowCount) return;
      const inserted = await client.query(
        'INSERT INTO identity_verification_events (event_id, user_id, provider_session_id, provider_event_at) VALUES ($1, $2, $3, $4) ON CONFLICT (event_id) DO NOTHING RETURNING event_id',
        [event.event_id, session.rows[0].user_id, event.session_id, eventTime]
      );
      if (!inserted.rowCount) return;
      const projectedStatus = projectDiditStatus(event.status, event.environment, event.decision);
      if (!shouldApplyDiditStatusUpdate({
        providerStatus: session.rows[0].provider_status,
        status: session.rows[0].status,
        providerEventAt: session.rows[0].provider_event_at
      }, {
        providerStatus: event.status,
        status: projectedStatus,
        providerEventAt: eventTime
      })) return;
      await client.query(
        'UPDATE identity_verifications SET provider_status = $2, status = $3, provider_event_at = $4, updated_at = NOW() WHERE user_id = $1 AND provider_session_id = $5 AND provider_environment = $6 AND (provider_event_at IS NULL OR provider_event_at <= $4)',
        [session.rows[0].user_id, event.status, projectedStatus, eventTime, event.session_id, event.environment]
      );
    });
    return res.status(200).json({ received: true });
  } catch (error) {
    console.error('Didit webhook processing failed:', error?.code || 'unknown_error');
    return res.status(500).json({ error: 'didit_webhook_processing_failed' });
  }
});

app.use(express.json({ limit: '32kb', strict: true }));

app.use('/api', (req, res, next) => {
  const origin = req.get('origin');
  if (origin && isAllowedMobileOrigin(origin)) applyMobileCorsHeaders(origin, res);
  if (req.method === 'OPTIONS') {
    if (origin && isAllowedMobileOrigin(origin)) return res.status(204).end();
    return res.status(403).end();
  }
  return next();
});

app.post('/api/paddle/checkout', validateRequestOrigin, requireSession, async (req, res) => {
  if (process.env.PADDLE_ENVIRONMENT !== 'sandbox') {
    return res.status(503).json({ error: 'paddle_environment_must_be_explicitly_set_to_sandbox' });
  }
  if (!process.env.PADDLE_API_KEY || !process.env.PADDLE_WEBHOOK_SECRET || !process.env.PADDLE_CLIENT_TOKEN || !process.env.PADDLE_CLIENT_TOKEN.startsWith('test_')) {
    return res.status(503).json({ error: 'paddle_sandbox_not_configured' });
  }
  if (req.authUser.gender !== 'female') return res.status(403).json({ error: 'premium_checkout_not_available' });

  const { isPremiumCheckoutBlocked, getPaddlePrice } = await import('./paddleBilling.js');
  if (isPremiumCheckoutBlocked(req.authUser)) {
    return res.status(409).json({ error: 'premium_already_active' });
  }

  const plan = typeof req.body?.plan === 'string' ? req.body.plan : '';
  const plans = {
    '1month': process.env.PADDLE_PRICE_ID_1MONTH,
    '3months': process.env.PADDLE_PRICE_ID_3MONTHS,
    '12months': process.env.PADDLE_PRICE_ID_12MONTHS
  };
  const priceId = plans[plan];
  if (!priceId || !/^pri_[A-Za-z0-9]+$/.test(priceId)) return res.status(503).json({ error: 'paddle_price_not_configured' });
  if (plan === '12months') {
    try {
      const providerPrice = await getPaddlePrice({
        apiKey: process.env.PADDLE_API_KEY,
        environment: process.env.PADDLE_ENVIRONMENT,
        priceId
      });
      if (providerPrice.billingCycle !== null) {
        return res.status(503).json({ error: 'paddle_12month_price_must_be_one_time' });
      }
    } catch (error) {
      console.error('Paddle annual price verification failed:', error?.message || 'unknown_error');
      return res.status(503).json({ error: 'paddle_12month_price_not_verified' });
    }
  }

  let client;
  let attemptStarted = false;
  let checkoutAttemptId = null;
  let providerTransactionId = null;
  let providerRequestStarted = false;
  try {
    const {
      isPremiumCheckoutBlocked,
      getPaddleCheckoutTransaction
    } = await import('./paddleBilling.js');
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`paddle-checkout:${req.authUser.id}`]);
    const userResult = await client.query(
      `SELECT id, gender, status, premium_until, premium_lifetime,
              paddle_subscription_id, paddle_subscription_status
       FROM users WHERE id = $1 FOR UPDATE`,
      [req.authUser.id]
    );
    const user = userResult.rows[0];
    if (!user || user.status !== 'active' || user.gender !== 'female') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'premium_checkout_not_available' });
    }
    if (isPremiumCheckoutBlocked(user)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'premium_already_active' });
    }

    const attemptResult = await client.query(
      `SELECT transaction_id, attempt_id, plan, status
       FROM paddle_checkout_attempts WHERE user_id = $1 FOR UPDATE`,
      [req.authUser.id]
    );
    const existingAttempt = attemptResult.rows[0];
    if (existingAttempt && ['creating', 'completed', 'reconciliation_required'].includes(existingAttempt.status)) {
      await client.query('COMMIT');
      const error = existingAttempt.status === 'creating'
        ? 'paddle_checkout_creating'
        : existingAttempt.status === 'completed'
          ? 'paddle_checkout_processing'
          : 'paddle_checkout_reconciliation_required';
      return res.status(409).json({ error, pendingPlan: existingAttempt.plan });
    }
    if (existingAttempt?.status === 'pending') {
      if (!existingAttempt.transaction_id) {
        await client.query(
          `UPDATE paddle_checkout_attempts SET status = 'reconciliation_required', updated_at = NOW()
           WHERE user_id = $1 AND attempt_id IS NOT DISTINCT FROM $2::uuid`,
          [req.authUser.id, existingAttempt.attempt_id]
        );
        await client.query('COMMIT');
        return res.status(409).json({ error: 'paddle_checkout_reconciliation_required' });
      }
      const providerTransaction = await getPaddleCheckoutTransaction({
        apiKey: process.env.PADDLE_API_KEY,
        environment: process.env.PADDLE_ENVIRONMENT,
        transactionId: existingAttempt.transaction_id,
        expectedUserId: req.authUser.id,
        expectedPlan: existingAttempt.plan,
        expectedAttemptId: existingAttempt.attempt_id
      });
      if (['draft', 'ready'].includes(providerTransaction.status)) {
        await client.query('COMMIT');
        if (existingAttempt.plan !== plan) {
          return res.status(409).json({
            error: 'paddle_checkout_already_pending',
            pendingPlan: existingAttempt.plan
          });
        }
        return res.json({ transactionId: existingAttempt.transaction_id, environment: 'sandbox' });
      }
      if (['completed', 'paid'].includes(providerTransaction.status)) {
        await client.query(
          `UPDATE paddle_checkout_attempts SET status = 'completed', updated_at = NOW()
           WHERE user_id = $1 AND attempt_id IS NOT DISTINCT FROM $2::uuid`,
          [req.authUser.id, existingAttempt.attempt_id]
        );
        await client.query('COMMIT');
        return res.status(409).json({ error: 'paddle_checkout_processing', pendingPlan: existingAttempt.plan });
      }
      if (providerTransaction.status === 'canceled') {
        await client.query(
          `UPDATE paddle_checkout_attempts SET status = 'canceled', updated_at = NOW()
           WHERE user_id = $1 AND attempt_id IS NOT DISTINCT FROM $2::uuid`,
          [req.authUser.id, existingAttempt.attempt_id]
        );
      } else {
        await client.query(
          `UPDATE paddle_checkout_attempts SET status = 'reconciliation_required', updated_at = NOW()
           WHERE user_id = $1 AND attempt_id IS NOT DISTINCT FROM $2::uuid`,
          [req.authUser.id, existingAttempt.attempt_id]
        );
        await client.query('COMMIT');
        return res.status(409).json({ error: 'paddle_checkout_reconciliation_required' });
      }
    } else if (existingAttempt && !['canceled', 'linked'].includes(existingAttempt.status)) {
      await client.query('COMMIT');
      return res.status(409).json({ error: 'paddle_checkout_reconciliation_required' });
    }

    checkoutAttemptId = randomUUID();
    const attemptInsert = await client.query(
      `INSERT INTO paddle_checkout_attempts (user_id, attempt_id, transaction_id, plan, status, created_at, updated_at)
       VALUES ($1, $2, NULL, $3, 'creating', NOW(), NOW())
       ON CONFLICT (user_id) DO UPDATE
       SET attempt_id = EXCLUDED.attempt_id, transaction_id = NULL, plan = EXCLUDED.plan, status = 'creating',
           created_at = NOW(), updated_at = NOW()
       WHERE paddle_checkout_attempts.status IN ('canceled', 'linked')
       RETURNING user_id, attempt_id`,
      [req.authUser.id, checkoutAttemptId, plan]
    );
    if (!attemptInsert.rowCount) {
      await client.query('COMMIT');
      return res.status(409).json({ error: 'paddle_checkout_already_pending' });
    }
    // Set this before sending COMMIT: a lost response can mean the durable
    // creating attempt was committed even though this request sees an error.
    // The catch path reconnects: it cancels this attempt if Paddle was never
    // called, and requires reconciliation if a provider request may have run.
    attemptStarted = true;
    await client.query('COMMIT');

    // Do not pin a database connection while waiting on Paddle's network API.
    // The durable creating attempt is already committed and webhook races are
    // resolved by the immutable attempt ID when the response is persisted.
    client.release();
    client = null;

    // Paddle may have created a transaction once the request is sent, even if
    // its response is lost or malformed; retain the attempt for reconciliation.
    providerRequestStarted = true;
    const response = await fetch('https://sandbox-api.paddle.com/transactions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + process.env.PADDLE_API_KEY,
        'Content-Type': 'application/json',
        'Paddle-Version': '1'
      },
      body: JSON.stringify({
        items: [{ price_id: priceId, quantity: 1 }],
        custom_data: { userId: req.authUser.id, plan, checkoutAttemptId }
      }),
      signal: AbortSignal.timeout(10_000)
    });
    const payload = await response.json().catch(() => null);
    const transaction = payload?.data;
    const transactionId = transaction?.id;
    if (response.ok && typeof transactionId === 'string' &&
        /^txn_[A-Za-z0-9]+$/.test(transactionId) &&
        transaction?.custom_data?.userId === req.authUser.id &&
        transaction?.custom_data?.plan === plan &&
        transaction?.custom_data?.checkoutAttemptId === checkoutAttemptId) {
      // Capture the provider identity before reconnecting to PostgreSQL so a
      // transient pool failure cannot discard the only durable reconciliation key.
      providerTransactionId = transactionId;
    }
    client = await pool.connect();
    if (!response.ok) {
      const nextStatus = response.status >= 500 ? 'reconciliation_required' : 'canceled';
      await client.query(
        `UPDATE paddle_checkout_attempts SET status = $2, updated_at = NOW()
         WHERE user_id = $1 AND attempt_id = $3 AND status = 'creating'`,
        [req.authUser.id, nextStatus, checkoutAttemptId]
      );
      console.error('Paddle sandbox transaction rejected:', response.status, payload?.error?.code || 'unknown_error');
      return res.status(502).json({ error: 'paddle_checkout_session_failed' });
    }
    if (typeof transactionId !== 'string' || !/^txn_[A-Za-z0-9]+$/.test(transactionId) ||
        transaction?.custom_data?.userId !== req.authUser.id ||
        transaction?.custom_data?.plan !== plan ||
        transaction?.custom_data?.checkoutAttemptId !== checkoutAttemptId) {
      await client.query(
        `UPDATE paddle_checkout_attempts SET status = 'reconciliation_required', updated_at = NOW()
         WHERE user_id = $1 AND attempt_id = $2 AND status = 'creating'`,
        [req.authUser.id, checkoutAttemptId]
      );
      return res.status(502).json({ error: 'paddle_checkout_session_failed' });
    }
    const providerStatus = String(transaction.status || '').toLowerCase();
    const attemptStatus = ['draft', 'ready'].includes(providerStatus) ? 'pending'
      : ['completed', 'paid'].includes(providerStatus) ? 'completed'
        : providerStatus === 'canceled' ? 'canceled' : 'reconciliation_required';
    const savedAttempt = await client.query(
      `UPDATE paddle_checkout_attempts
       SET transaction_id = $2, status = $3, updated_at = NOW()
       WHERE user_id = $1 AND attempt_id = $4 AND status = 'creating'
         AND EXISTS (SELECT 1 FROM users WHERE id = $1 AND status = 'active')
       RETURNING transaction_id`,
      [req.authUser.id, transactionId, attemptStatus, checkoutAttemptId]
    );
    if (!savedAttempt.rowCount) {
      // A verified transaction/subscription webhook can win the race and settle
      // the durable attempt before this HTTP response stores the transaction ID.
      // Preserve that provider-confirmed result instead of treating it as an
      // account failure or attempting to cancel an already-linked subscription.
      const linkedAttempt = await client.query(
        `UPDATE paddle_checkout_attempts
         SET transaction_id = COALESCE(transaction_id, $3), updated_at = NOW()
         WHERE user_id = $1 AND plan = $2 AND attempt_id = $4 AND status = 'linked'
           AND (transaction_id IS NULL OR transaction_id = $3)
         RETURNING status`,
        [req.authUser.id, plan, transactionId, checkoutAttemptId]
      );
      if (linkedAttempt.rowCount === 1) {
        return res.status(409).json({ error: 'premium_already_active' });
      }
      const completedAttempt = await client.query(
        `SELECT status FROM paddle_checkout_attempts
         WHERE user_id = $1 AND plan = $2 AND attempt_id = $4
           AND (transaction_id = $3 OR (transaction_id IS NULL AND status = 'reconciliation_required'))
           AND status IN ('completed', 'reconciliation_required', 'canceled')`,
        [req.authUser.id, plan, transactionId, checkoutAttemptId]
      );
      if (completedAttempt.rows[0]?.status === 'completed') {
        return res.status(409).json({ error: 'paddle_checkout_processing' });
      }
      if (completedAttempt.rows[0]?.status === 'reconciliation_required') {
        return res.status(409).json({ error: 'paddle_checkout_reconciliation_required' });
      }
      if (completedAttempt.rows[0]?.status === 'canceled') {
        return res.status(409).json({ error: 'paddle_checkout_cancelled' });
      }
      let providerTransactionStatus = providerStatus;
      if (['draft', 'ready'].includes(providerStatus)) {
        const { cancelPaddleCheckoutTransaction } = await import('./paddleBilling.js');
        const canceledTransaction = await cancelPaddleCheckoutTransaction({
          apiKey: process.env.PADDLE_API_KEY,
          environment: process.env.PADDLE_ENVIRONMENT,
          transactionId,
          expectedUserId: req.authUser.id,
          expectedPlan: plan,
          expectedAttemptId: checkoutAttemptId
        });
        providerTransactionStatus = canceledTransaction.status;
      }

      // The provider response is authoritative even when the account became
      // inactive before it could be persisted. Never leave a confirmed or
      // ambiguous provider transaction attached to a permanent "creating"
      // attempt; retain its exact transaction ID for later reconciliation.
      const recoveredStatus = providerTransactionStatus === 'canceled'
        ? 'canceled'
        : 'reconciliation_required';
      const recovered = await client.query(
        `UPDATE paddle_checkout_attempts
         SET transaction_id = COALESCE(transaction_id, $2),
             status = CASE
               WHEN transaction_id IS NULL OR transaction_id = $2 THEN $4
               ELSE 'reconciliation_required'
             END,
             updated_at = NOW()
         WHERE user_id = $1 AND attempt_id = $3
           AND status = 'creating'
         RETURNING status`,
        [req.authUser.id, transactionId, checkoutAttemptId, recoveredStatus]
      );
      let finalAttemptStatus = recovered.rows[0]?.status;
      if (!finalAttemptStatus) {
        const currentAttempt = await client.query(
          `SELECT status FROM paddle_checkout_attempts
           WHERE user_id = $1 AND attempt_id = $2`,
          [req.authUser.id, checkoutAttemptId]
        );
        finalAttemptStatus = currentAttempt.rows[0]?.status || 'reconciliation_required';
      }
      if (finalAttemptStatus === 'linked') {
        return res.status(409).json({ error: 'premium_already_active' });
      }
      if (finalAttemptStatus === 'completed') {
        return res.status(409).json({ error: 'paddle_checkout_processing' });
      }
      if (finalAttemptStatus === 'canceled') {
        return res.status(409).json({ error: 'paddle_checkout_cancelled' });
      }
      return res.status(409).json({ error: 'paddle_checkout_reconciliation_required' });
    }
    if (attemptStatus === 'pending') return res.json({ transactionId, environment: 'sandbox' });
    if (attemptStatus === 'completed') return res.status(409).json({ error: 'paddle_checkout_processing' });
    if (attemptStatus === 'canceled') return res.status(409).json({ error: 'paddle_checkout_cancelled' });
    return res.status(409).json({ error: 'paddle_checkout_reconciliation_required' });
  } catch (error) {
    if (client) {
      if (client && !await rollbackPooledTransaction(client)) client = null;
    }
    if (attemptStarted) {
      let reconciliationClient = client;
      let releaseReconciliationClient = false;
      try {
        if (!reconciliationClient) {
          reconciliationClient = await pool.connect();
          releaseReconciliationClient = true;
        }
        await reconciliationClient.query(
          `UPDATE paddle_checkout_attempts
            SET transaction_id = COALESCE(transaction_id, $3),
                status = CASE WHEN $4::boolean THEN 'reconciliation_required' ELSE 'canceled' END,
                updated_at = NOW()
            WHERE user_id = $1 AND attempt_id = $2 AND status = 'creating'`,
          [req.authUser.id, checkoutAttemptId, providerTransactionId, providerRequestStarted]
        );
      } catch {
        // Preserve the original checkout error; the attempt remains fail-closed.
      } finally {
        if (releaseReconciliationClient) reconciliationClient?.release();
      }
    }
    console.error('Paddle sandbox checkout request failed:', error?.message || 'unknown error');
    return res.status(502).json({ error: 'paddle_checkout_unavailable' });
  } finally {
    client?.release();
  }
});



app.post('/api/paddle/checkout/cancel', validateRequestOrigin, requireSession, async (req, res) => {
  if (process.env.PADDLE_ENVIRONMENT !== 'sandbox' || !process.env.PADDLE_API_KEY) {
    return res.status(503).json({ error: 'paddle_checkout_cancel_not_configured' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`paddle-checkout:${req.authUser.id}`]);
    const attemptResult = await client.query(
      `SELECT transaction_id, attempt_id, plan, status
       FROM paddle_checkout_attempts WHERE user_id = $1 FOR UPDATE`,
      [req.authUser.id]
    );
    const attempt = attemptResult.rows[0];
    if (!attempt) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'paddle_checkout_not_found' });
    }
    if (attempt.status === 'canceled') {
      await client.query('COMMIT');
      return res.status(204).end();
    }
    if (attempt.status !== 'pending' || typeof attempt.transaction_id !== 'string') {
      await client.query('COMMIT');
      return res.status(409).json({ error: 'paddle_checkout_reconciliation_required' });
    }

    const { cancelPaddleCheckoutTransaction } = await import('./paddleBilling.js');
    const providerTransaction = await cancelPaddleCheckoutTransaction({
      apiKey: process.env.PADDLE_API_KEY,
      environment: process.env.PADDLE_ENVIRONMENT,
      transactionId: attempt.transaction_id,
      expectedUserId: req.authUser.id,
      expectedPlan: attempt.plan,
      expectedAttemptId: attempt.attempt_id
    });
    if (providerTransaction.status !== 'canceled') {
      // A merely paid transaction is not yet provider-completed. Keep it in
      // reconciliation so a delayed transaction.completed webhook can bind
      // the exact attempt; never promote a paid response to completed locally.
      const status = providerTransaction.status === 'completed'
        ? 'completed'
        : 'reconciliation_required';
      await client.query(
        `UPDATE paddle_checkout_attempts SET status = $2, updated_at = NOW()
         WHERE user_id = $1 AND attempt_id IS NOT DISTINCT FROM $3::uuid AND status = 'pending'`,
        [req.authUser.id, status, attempt.attempt_id]
      );
      await client.query('COMMIT');
      return res.status(409).json({
        error: ['completed', 'paid'].includes(providerTransaction.status)
          ? 'paddle_checkout_processing'
          : 'paddle_checkout_reconciliation_required'
      });
    }
    await client.query(
      `UPDATE paddle_checkout_attempts SET status = 'canceled', updated_at = NOW()
       WHERE user_id = $1 AND attempt_id IS NOT DISTINCT FROM $3::uuid
         AND transaction_id = $2 AND status = 'pending'`,
      [req.authUser.id, attempt.transaction_id, attempt.attempt_id]
    );
    await client.query('COMMIT');
    return res.status(204).end();
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Paddle checkout cancellation failed:', error?.message || 'unknown error');
    return res.status(502).json({ error: 'paddle_checkout_cancel_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/paddle/portal', validateRequestOrigin, requireSession, async (req, res) => {
  if (process.env.PADDLE_ENVIRONMENT !== 'sandbox' || !process.env.PADDLE_API_KEY) {
    return res.status(503).json({ error: 'paddle_portal_not_configured' });
  }
  try {
    const read = await withActiveAccountRead(req.authUser.id, async client => {
      const account = await client.query(
        `SELECT paddle_customer_id, paddle_subscription_id
         FROM users
         WHERE id = $1 AND status = 'active'
         FOR SHARE`,
        [req.authUser.id]
      );
      const billing = account.rows[0];
      if (!billing || typeof billing.paddle_customer_id !== 'string' ||
          !/^ctm_[A-Za-z0-9]+$/.test(billing.paddle_customer_id)) {
        return { error: 'paddle_customer_unavailable' };
      }
      if (billing.paddle_subscription_id !== null &&
          (typeof billing.paddle_subscription_id !== 'string' ||
           !/^sub_[A-Za-z0-9]+$/.test(billing.paddle_subscription_id))) {
        return { error: 'paddle_subscription_unavailable' };
      }
      // Keep the account safety lock while the short-lived provider session is
      // created, so deletion cannot complete and then race a portal link issue.
      const { createPaddleCustomerPortalSession } = await import('./paddleBilling.js');
      const portal = await createPaddleCustomerPortalSession({
        apiKey: process.env.PADDLE_API_KEY,
        environment: process.env.PADDLE_ENVIRONMENT,
        customerId: billing.paddle_customer_id,
        subscriptionId: billing.paddle_subscription_id
      });
      return { url: portal.url };
    });
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    if (read.value.error) return res.status(409).json({ error: read.value.error });
    return res.json({ url: read.value.url });
  } catch (error) {
    console.error('Paddle customer portal session failed:', error?.message || 'unknown error');
    return res.status(502).json({ error: 'paddle_portal_unavailable' });
  }
});

app.get('/api/paddle/config', requireSession, (req, res) => {
  if (process.env.PADDLE_ENVIRONMENT !== 'sandbox' ||
      !process.env.PADDLE_API_KEY ||
      !process.env.PADDLE_WEBHOOK_SECRET ||
      !process.env.PADDLE_CLIENT_TOKEN?.startsWith('test_')) {
    return res.json({ configured: false, environment: 'sandbox', plans: [] });
  }
  const plans = [
    { id: '1month', priceId: process.env.PADDLE_PRICE_ID_1MONTH || null, billing: 'month' },
    { id: '3months', priceId: process.env.PADDLE_PRICE_ID_3MONTHS || null, billing: 'quarter' },
    { id: '12months', priceId: process.env.PADDLE_PRICE_ID_12MONTHS || null, billing: 'one-time' }
  ].filter(plan => plan.priceId && /^pri_[A-Za-z0-9]+$/.test(plan.priceId));
  return res.json({ configured: Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_WEBHOOK_SECRET && process.env.PADDLE_CLIENT_TOKEN && plans.length), environment: 'sandbox', clientToken: process.env.PADDLE_CLIENT_TOKEN, plans });
});

const photoStorageDir = path.resolve(process.env.PHOTO_STORAGE_DIR || 'uploads/private-photos');
const voiceIntroStorageDir = path.resolve(process.env.VOICE_INTRO_STORAGE_DIR || 'uploads/private-voice-intros');

async function ensurePrivateVoiceIntroStorageDirectory() {
  await ensurePrivateVoiceIntroStorageRoot(voiceIntroStorageDir, { create: true, mode: 0o700 });
}

const authLimiter = rateLimit({
  ...(pool ? { store: new PostgresRateLimitStore(pool, 'auth') } : {}),
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === 'test' && /^\d+$/.test(process.env.AUTH_RATE_LIMIT || '')
    ? Math.max(10, Math.min(Number.parseInt(process.env.AUTH_RATE_LIMIT, 10), 1000))
    : 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_auth_attempts' }
});
const userDataExportLimiter = rateLimit({
  ...(pool ? { store: new PostgresRateLimitStore(pool, 'user_data_export') } : {}),
  windowMs: 60 * 60 * 1000,
  limit: process.env.NODE_ENV === 'test' && /^\d+$/.test(process.env.USER_DATA_EXPORT_RATE_LIMIT || '')
    ? Math.max(3, Math.min(Number.parseInt(process.env.USER_DATA_EXPORT_RATE_LIMIT, 10), 1000))
    : 3,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_user_data_exports' }
});
const profileActionLimiter = rateLimit({
  ...(pool ? { store: new PostgresRateLimitStore(pool, 'profile') } : {}),
  windowMs: 15 * 60 * 1000,
  limit: Math.max(1, Math.min(1000, Number.parseInt(process.env.PROFILE_ACTION_RATE_LIMIT || '60', 10) || 60)),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_profile_actions' }
});
const identityL3Limiter = rateLimit({
  ...(pool ? { store: new PostgresRateLimitStore(pool, 'identity_l3') } : {}),
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_identity_l3_actions' }
});
const reportLimiter = rateLimit({
  ...(pool ? { store: new PostgresRateLimitStore(pool, 'report') } : {}),
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_reports' }
});

app.use('/api/mobile/auth', createMobileAuthRouter({
  pool,
  authLimiter,
  requireDatabase,
  acquireGiftSafetyUserLocks,
  withActiveAccountRead,
  emailVerificationRequired,
  normalizeEmail,
  isValidEmail,
  verifyPassword,
  hashPassword,
  publicUser,
  createAccountReuseDigest,
  isAdultDate,
  hashSessionToken,
  screenProfilePrivate,
  persistScreening,
  createAccountActionToken,
  emailDeliveryConfigured,
  sendConfiguredEmail,
  accountActionUrl
}));

function emailDeliveryConfigured() {
  const configuredUrl = process.env.APP_URL || process.env.APP_ORIGIN;
  let validPublicUrl = false;
  try {
    const parsed = new URL(configuredUrl);
    validPublicUrl = process.env.NODE_ENV === 'production'
      ? parsed.protocol === 'https:' && !['localhost', '127.0.0.1', 'example.com'].includes(parsed.hostname)
      : ['http:', 'https:'].includes(parsed.protocol);
  } catch { validPublicUrl = false; }
  return process.env.EMAIL_PROVIDER === 'resend' &&
    Boolean(process.env.RESEND_API_KEY) &&
    Boolean(process.env.EMAIL_FROM) &&
    validPublicUrl;
}

async function sendConfiguredEmail({ to, subject, html }) {
  if (!emailDeliveryConfigured()) throw new Error('email_delivery_not_configured');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, html }),
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) {
    const status = response.status;
    throw new Error('email_provider_rejected_request_' + status);
  }
}

async function createAccountActionToken(client, userId, purpose, lifetimeMinutes) {
  const token = createSessionToken();
  await client.query(
    `INSERT INTO account_action_tokens (user_id, purpose, token_hash, expires_at) VALUES ($1, $2, $3, NOW() + ($4::int * INTERVAL '1 minute'))`,
    [userId, purpose, hashSessionToken(token), lifetimeMinutes]
  );
  return token;
}

function accountActionUrl(parameter, token) {
  const base = (process.env.APP_URL || process.env.APP_ORIGIN).replace(/\/+$/, '');
  // Keep one-time tokens in the URL fragment: fragments are never sent in HTTP requests or access logs.
  return base + '/#' + parameter + '=' + encodeURIComponent(token);
}

function requireDatabase(_req, res, next) {
  if (!pool) {
    return res.status(503).json({ error: 'database_not_configured' });
  }
  next();
}

async function validateRequestOrigin(req, res, next) {
  // Only the original session may retry its own pending account deletion.
  const originalRequestPath = String(req.originalUrl || req.url || '').split('?')[0];
  const requestPath = String(req.path || '').split('?')[0];
  const mountedRequestPath = String(req.baseUrl || '').replace(/\/+$/, '') + '/' + requestPath.replace(/^\/+/, '');
  const accountDeletionRetry = req.method === 'DELETE' && (
    req.route?.path === '/api/account' ||
    (req.baseUrl === '/api' && req.route?.path === '/account') ||
    originalRequestPath === '/api/account' ||
    requestPath === '/api/account' ||
    mountedRequestPath === '/api/account'
  );
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).origin === new URL(allowedOrigin).origin) return next();
    } catch {
      return res.status(403).json({ error: 'origin_not_allowed' });
    }
    if (!isAllowedMobileOrigin(origin)) {
      return res.status(403).json({ error: 'origin_not_allowed' });
    }
  }

  // Browser cookie mutations still require the exact configured APP_ORIGIN.
  // Native mutations require a live, unexpired access token and an allowlisted
  // WebView origin (or an Origin-less native HTTP request).
  const mobileToken = readMobileAccessToken(req.get('authorization'));
  if (!mobileToken) {
    return res.status(403).json({ error: origin ? 'origin_not_allowed' : 'origin_required' });
  }
  if (!pool) return res.status(503).json({ error: 'database_not_configured' });
  try {
    const authenticated = await pool.query(
      `SELECT 1
       FROM mobile_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.access_token_hash = $1
         AND s.access_expires_at > NOW()
         AND (
           s.revoked_at IS NULL
           OR ($3::boolean AND u.status = 'suspended'
               AND u.deletion_pending_at IS NOT NULL
               AND s.revoked_reason = 'account_unavailable')
         )
         AND (
           (u.status = 'active' AND u.deletion_pending_at IS NULL)
           OR ($3::boolean AND u.status = 'suspended' AND u.deletion_pending_at IS NOT NULL)
         )
         AND ($2::boolean = FALSE OR u.email_verified_at IS NOT NULL)
       LIMIT 1`,
      [hashMobileToken(mobileToken, 'access'), emailVerificationRequired, accountDeletionRetry]
    );
    if (!authenticated.rowCount) return res.status(401).json({ error: 'not_authenticated' });
    if (origin) applyMobileCorsHeaders(origin, res);
    return next();
  } catch (error) {
    console.error('Request origin authentication failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'request_authentication_failed' });
  }
}

function readSessionToken(req) {
  const cookieHeader = req.headers.cookie || '';
  const prefix = `${sessionCookieName}=`;
  const cookie = cookieHeader.split(';').map(part => part.trim()).find(part => part.startsWith(prefix));
  return cookie ? cookie.slice(prefix.length) : null;
}

function writeSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${sessionCookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionDurationSeconds}${secure}`
  );
}

function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${sessionCookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`
  );
}

function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    gender: row.gender,
    country: row.country,
    city: row.city,
    relationshipIntent: row.relationship_intent
  };
}

async function requireSession(req, res, next) {
  // Express exposes the matched route path once this middleware runs inside
  // the route stack. Prefer it, while retaining the normalized request path
  // for compatible middleware/test adapters. Only the exact DELETE endpoint
  // may authenticate a fail-closed deletion retry.
  // req.path may be router-relative when this middleware is mounted below
  // /api; originalUrl preserves the full endpoint path used by the retry guard.
  const originalRequestPath = String(req.originalUrl || req.url || '').split('?')[0];
  // At the application router level req.path is the canonical pathname. Keep
  // it as an independent exact-match fallback: adapters and mounted middleware
  // can expose an absolute or rewritten originalUrl while preserving req.path.
  const requestPath = String(req.path || '').split('?')[0];
  const mountedRequestPath = `${String(req.baseUrl || '').replace(/\/+$/, '')}/${requestPath.replace(/^\/+/, '')}`;
  const accountDeletionRetry = req.method === 'DELETE' && (
    req.route?.path === '/api/account' ||
    (req.baseUrl === '/api' && req.route?.path === '/account') ||
    originalRequestPath === '/api/account' ||
    requestPath === '/api/account' ||
    mountedRequestPath === '/api/account'
  );
  if (!pool) return res.status(503).json({ error: 'database_not_configured' });

  const authorization = req.get('authorization');
  if (authorization) {
    const mobileToken = readMobileAccessToken(authorization);
    if (!mobileToken) return res.status(401).json({ error: 'not_authenticated' });
    try {
      const mobileResult = await pool.query(
        `SELECT u.id, u.email, u.status, u.deletion_pending_at, u.role, u.email_verified_at,
                'mobile'::text AS auth_source,
                u.female_trial_ends_at, u.premium_until, u.premium_lifetime,
                u.paddle_customer_id, u.paddle_subscription_id, u.paddle_subscription_status,
                pca.status AS paddle_checkout_status, pca.plan AS paddle_checkout_plan,
                u.phone_verified_at, p.display_name, p.gender, p.country, p.city,
                p.relationship_intent, s.id AS session_id, s.revoked_at AS session_revoked_at
         FROM mobile_sessions s
         JOIN users u ON u.id = s.user_id
         JOIN profiles p ON p.user_id = u.id
         LEFT JOIN paddle_checkout_attempts pca ON pca.user_id = u.id
         WHERE s.access_token_hash = $1
           AND s.access_expires_at > NOW()
           AND (
             s.revoked_at IS NULL
             OR ($2::boolean AND u.status = 'suspended'
                 AND u.deletion_pending_at IS NOT NULL
                 AND s.revoked_reason = 'account_unavailable')
           )
         LIMIT 1`,
        [hashMobileToken(mobileToken, 'access'), accountDeletionRetry]
      );
      const mobileUser = mobileResult.rows[0];
      const pendingDeletionRetry = accountDeletionRetry && mobileUser?.status === 'suspended' && Boolean(mobileUser.deletion_pending_at);
      if (mobileUser?.deletion_pending_at && !accountDeletionRetry) {
        return res.status(409).json({ error: 'account_deletion_pending' });
      }
      if (!mobileUser || (!(mobileUser.status === 'active' && !mobileUser.deletion_pending_at) && !pendingDeletionRetry)) {
        return res.status(401).json({ error: 'not_authenticated' });
      }
      if (emailVerificationRequired && !mobileUser.email_verified_at) {
        return res.status(403).json({ error: 'email_verification_required' });
      }
      req.authUser = mobileUser;
      if (!mobileUser.session_revoked_at) {
        await pool.query('UPDATE mobile_sessions SET last_seen_at = NOW() WHERE id = $1', [mobileUser.session_id]);
      }
      return next();
    } catch (error) {
      console.error('Mobile session authentication failed:', error?.message || 'unknown error');
      return res.status(500).json({ error: 'authentication_failed' });
    }
  }

  const token = readSessionToken(req);
  if (!token) return res.status(401).json({ error: 'not_authenticated' });

  try {
    const result = await pool.query(
      `SELECT u.id, u.email, u.status, u.deletion_pending_at, u.role, u.email_verified_at, 'web'::text AS auth_source, u.female_trial_ends_at, u.premium_until, u.premium_lifetime, u.paddle_customer_id, u.paddle_subscription_id, u.paddle_subscription_status, pca.status AS paddle_checkout_status, pca.plan AS paddle_checkout_plan, u.phone_verified_at,
              p.display_name, p.gender, p.country, p.city, p.relationship_intent, s.id AS session_id
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN profiles p ON p.user_id = u.id
        LEFT JOIN paddle_checkout_attempts pca ON pca.user_id = u.id
        WHERE s.token_hash = $1 AND s.expires_at > NOW()
       LIMIT 1`,
      [hashSessionToken(token)]
    );
    const user = result.rows[0];
    const pendingDeletionRetry = accountDeletionRetry && user?.status === 'suspended' && Boolean(user.deletion_pending_at);
    if (user?.deletion_pending_at && !accountDeletionRetry) {
      return res.status(409).json({ error: 'account_deletion_pending' });
    }
    if (!user || (!(user.status === 'active' && !user.deletion_pending_at) && !pendingDeletionRetry)) {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'not_authenticated' });
    }
    if (emailVerificationRequired && !user.email_verified_at) {
      return res.status(403).json({ error: 'email_verification_required' });
    }
    req.authUser = user;
    await pool.query('UPDATE sessions SET last_seen_at = NOW() WHERE id = $1', [user.session_id]);
    return next();
  } catch (error) {
    console.error('Authentication middleware failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'authentication_failed' });
  }
}

async function persistScreening(userId, scope, result, client = pool) {
  // Persist only the minimal classification metadata. Do not persist source text or text-derived hashes.
  await client.query('INSERT INTO user_safety_screenings (user_id, scope, flags, severity, review_status) VALUES ($1, $2, $3::jsonb, $4, $5)', [userId, scope, JSON.stringify(result.flags), result.severity, result.requiresReview ? 'pending' : 'not_required']);
}

async function createNotification(userId, type, metadata = {}, dedupeKey = null, client = pool) {
  await client.query(
    'INSERT INTO user_notifications (user_id, type, metadata, dedupe_key) VALUES ($1, $2, $3::jsonb, $4) ON CONFLICT (user_id, dedupe_key) DO NOTHING',
    [userId, type, JSON.stringify(metadata), dedupeKey]
  );
}

const FEMALE_POLICY_CLOCK_SQL = process.env.NODE_ENV === 'test'
  ? "COALESCE(NULLIF(current_setting('vow.test_policy_now', true), '')::timestamptz, clock_timestamp())"
  : 'clock_timestamp()';

async function reserveFemaleProfileExposure(client, user, profileId) {
  if (user?.gender !== 'female') {
    return { allowed: true, used: null, exposureDate: null, quotaApplied: false };
  }
  // Capture entitlement time and UTC day from one PostgreSQL wall-clock
  // instant after the caller has acquired the account-safety lock.
  const policyClock = await client.query(
    `SELECT policy_now, (policy_now AT TIME ZONE 'UTC')::date AS exposure_date
     FROM (SELECT ${FEMALE_POLICY_CLOCK_SQL} AS policy_now) AS policy_clock`
  );
  const policyNow = new Date(policyClock.rows[0].policy_now).getTime();
  if (hasFemalePremiumAccess(user, policyNow)) {
    return { allowed: true, used: null, exposureDate: null, quotaApplied: false };
  }
  const exposureDate = policyClock.rows[0].exposure_date;
  await client.query(
    `DELETE FROM female_profile_exposures
     WHERE user_id = $1 AND exposure_date < $2::date`,
    [user.id, exposureDate]
  );
  const existing = await client.query(
    `SELECT 1 FROM female_profile_exposures
     WHERE user_id = $1 AND profile_user_id = $2 AND exposure_date = $3::date`,
    [user.id, profileId, exposureDate]
  );
  if (existing.rowCount) {
    const usage = await client.query(
      `SELECT COUNT(*)::int AS used FROM female_profile_exposures
       WHERE user_id = $1 AND exposure_date = $2::date`,
      [user.id, exposureDate]
    );
    return { allowed: true, used: Number(usage.rows[0]?.used || 0), exposureDate, quotaApplied: true };
  }
  const usage = await client.query(
    `SELECT COUNT(*)::int AS used FROM female_profile_exposures
     WHERE user_id = $1 AND exposure_date = $2::date`,
    [user.id, exposureDate]
  );
  const used = Number(usage.rows[0]?.used || 0);
  if (used >= FEMALE_FREE_DAILY_PROFILE_LIMIT) return { allowed: false, used, exposureDate, quotaApplied: true };
  const inserted = await client.query(
    `INSERT INTO female_profile_exposures (user_id, profile_user_id, exposure_date)
     VALUES ($1, $2, $3::date)
     ON CONFLICT (user_id, exposure_date, profile_user_id) DO NOTHING
     RETURNING profile_user_id`,
    [user.id, profileId, exposureDate]
  );
  return { allowed: true, used: used + inserted.rowCount, exposureDate, quotaApplied: true };
}

async function captureFemaleExposurePolicy(client, user) {
  if (user?.gender !== 'female') return { isFreeTier: false, exposureDate: null };
  const clock = await client.query(
    `SELECT policy_now, (policy_now AT TIME ZONE 'UTC')::date AS exposure_date
     FROM (SELECT ${FEMALE_POLICY_CLOCK_SQL} AS policy_now) AS policy_clock`
  );
  const isFreeTier = !hasFemalePremiumAccess(user, new Date(clock.rows[0].policy_now).getTime());
  return {
    isFreeTier,
    exposureDate: isFreeTier ? clock.rows[0].exposure_date : null
  };
}

async function femaleExposurePolicyChangedAtCommit(client, user, snapshot) {
  if (user?.gender !== 'female') return false;
  const clock = await client.query(
    `SELECT policy_now, (policy_now AT TIME ZONE 'UTC')::date AS exposure_date
     FROM (SELECT ${FEMALE_POLICY_CLOCK_SQL} AS policy_now) AS policy_clock`
  );
  const isFreeTier = !hasFemalePremiumAccess(user, new Date(clock.rows[0].policy_now).getTime());
  return isFreeTier !== snapshot.isFreeTier ||
    (isFreeTier && String(clock.rows[0].exposure_date) !== String(snapshot.exposureDate));
}

function requirePaidFeatures(req, res, next) {
  // Men retain the current free access model. Safety, account settings, and reports are never paywalled.
  if (req.authUser.gender !== 'female') return next();
  const trialEndsAt = req.authUser.female_trial_ends_at ? new Date(req.authUser.female_trial_ends_at).getTime() : 0;
  const premiumUntil = req.authUser.premium_until ? new Date(req.authUser.premium_until).getTime() : 0;
  const now = Date.now();
  if (trialEndsAt > now || premiumUntil > now) return next();
  return res.status(402).json({
    error: 'premium_required',
    message: 'Бесплатный период завершён. Для продолжения использования функций подбора нужен Premium.',
    paymentConfigured: false
  });
}

async function createSession(client, userId) {
  const account = await client.query('SELECT deletion_pending_at FROM users WHERE id = $1 FOR SHARE', [userId]);
  if (!account.rows[0] || account.rows[0].deletion_pending_at) throw new Error('account_deletion_pending');
  const token = createSessionToken();
  const tokenHash = hashSessionToken(token);
  await client.query(
    'INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL \'30 days\')',
    [userId, tokenHash]
  );
  return token;
}

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'vow-api' });
});

app.get('/api/ready', async (_req, res) => {
  if (!pool) {
    return res.status(503).json({ status: 'not_ready', reason: 'database_not_configured' });
  }

  try {
    await pool.query('SELECT 1');
    return res.json({ status: 'ready', database: 'connected' });
  } catch {
    return res.status(503).json({ status: 'not_ready', reason: 'database_unavailable' });
  }
});

function createOpaqueToken() {
  return randomBytes(32).toString('base64url');
}

let googleOAuthClient = null;

async function verifyGoogleIdToken(credential, expectedNonce) {
  const clientId = googleClientId;
  if (!clientId) throw new Error('google_sign_in_not_configured');
  const { OAuth2Client } = await import('google-auth-library');
  googleOAuthClient ||= new OAuth2Client(clientId);
  return verifyGoogleIdTokenClaims({
    credential,
    expectedNonce,
    clientId,
    oauthClient: googleOAuthClient,
    normalizeEmail,
    isValidEmail
  });
}

app.get('/api/auth/google/config', (_req, res) => {
  const clientId = googleClientId;
  return res.json({ configured: Boolean(clientId), clientId: clientId || null });
});

// Google challenge rows contain only nonce hashes; abandoned registration tickets
// also contain verified email/display-name data. Expire both continuously rather
// than relying only on the next user opening the Google sign-in flow.
// The ACK repair worker is opt-in. It repairs only Ledger delivery state;
// route-specific domain mutations remain gated by their authenticated retry or
// reconciliation path. It never holds PostgreSQL locks during Ledger HTTP calls.
let privacyRecoveryAckResumerRunning = false;
const privacyRecoveryAckResumerEnabled =
  process.env.PRIVACY_RECOVERY_ACK_RESUMER_ENABLED === 'true' &&
  process.env.PRIVACY_RECOVERY_LEDGER_REQUIRED === 'true';
const privacyRecoveryAckResumerInterval = privacyRecoveryAckResumerEnabled
  ? setInterval(async () => {
      if (!pool || privacyRecoveryAckResumerRunning) return;
      privacyRecoveryAckResumerRunning = true;
      try {
        const summary = await resumePendingPrivacyRecoveryLedgerAcks({ pool, limit: 25 });
        if (summary.claimed > 0) console.info('Privacy recovery Ledger ACK repair:', summary);
      } catch (error) {
        console.error('Privacy recovery Ledger ACK repair failed:', error?.message || 'unknown error');
      } finally {
        privacyRecoveryAckResumerRunning = false;
      }
    }, 15_000)
  : null;
privacyRecoveryAckResumerInterval?.unref?.();

const googleAuthArtifactCleanupInterval = setInterval(() => {
  if (!pool) return;
  Promise.all([
    pool.query('DELETE FROM google_auth_challenges WHERE expires_at <= statement_timestamp() OR consumed_at IS NOT NULL'),
    pool.query('DELETE FROM google_registration_tickets WHERE expires_at <= statement_timestamp() OR consumed_at IS NOT NULL')
  ]).catch(error => {
    console.error('Google auth artifact cleanup failed:', error?.message || 'unknown error');
  });
}, 15 * 60_000);
googleAuthArtifactCleanupInterval.unref?.();

app.post('/api/auth/google/challenge', validateRequestOrigin, authLimiter, requireDatabase, async (_req, res) => {
  if (!googleClientId) return res.status(503).json({ error: 'google_sign_in_not_configured' });
  const nonce = createOpaqueToken();
  try {
    await pool.query(
      `DELETE FROM google_auth_challenges WHERE expires_at <= NOW() OR consumed_at IS NOT NULL`
    );
    await pool.query(
      `DELETE FROM google_registration_tickets WHERE expires_at <= NOW() OR consumed_at IS NOT NULL`
    );
    await pool.query(
      'INSERT INTO google_auth_challenges (nonce_hash, expires_at) VALUES ($1, NOW() + INTERVAL \'5 minutes\')',
      [hashSessionToken(nonce)]
    );
    return res.json({ nonce, expiresInSeconds: 300 });
  } catch (error) {
    console.error('Google challenge creation failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'google_sign_in_unavailable' });
  }
});

app.post('/api/auth/google', validateRequestOrigin, authLimiter, requireDatabase, async (req, res) => {
  if (!googleClientId) return res.status(503).json({ error: 'google_sign_in_not_configured' });
  const nonce = typeof req.body?.nonce === 'string' ? req.body.nonce : '';
  if (nonce.length < 32 || nonce.length > 128) return res.status(401).json({ error: 'invalid_google_credential' });
  let identity;
  try {
    identity = await verifyGoogleIdToken(req.body?.credential, nonce);
  } catch (error) {
    console.warn('Google credential rejected:', error?.message || 'invalid_credential');
    return res.status(401).json({ error: 'invalid_google_credential' });
  }

  // Consume the challenge outside the account transaction so every verified
  // attempt burns its nonce, including conflicts and inactive-account denials.
  try {
    const consumed = await pool.query(
      `UPDATE google_auth_challenges SET consumed_at = NOW()
       WHERE nonce_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
       RETURNING id`,
      [hashSessionToken(nonce)]
    );
    if (!consumed.rowCount) return res.status(401).json({ error: 'google_challenge_expired_or_used' });
  } catch (error) {
    console.error('Google challenge consumption failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'google_sign_in_unavailable' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const identityOwner = await client.query(
      `SELECT user_id FROM user_auth_identities
       WHERE provider = 'google' AND provider_subject = $1 LIMIT 1`,
      [identity.subject]
    );
    if (identityOwner.rows[0]) {
      // Match password login and account deletion lock order. A Google login
      // verified before deletion must not create a new session after deletion
      // has already revoked the account's sessions.
      await acquireGiftSafetyUserLocks(client, identityOwner.rows[0].user_id);
      const currentIdentity = await client.query(
        `SELECT u.id, u.email, u.status, u.email_verified_at,
                p.display_name, p.gender, p.country, p.city, p.relationship_intent
         FROM user_auth_identities i
         JOIN users u ON u.id = i.user_id
         LEFT JOIN profiles p ON p.user_id = u.id
         WHERE i.provider = 'google' AND i.provider_subject = $1
         FOR SHARE OF u`,
        [identity.subject]
      );
      const user = currentIdentity.rows[0];
      // A deletion may have removed the mapping while this request waited for
      // the account lock. In that case the same verified Google subject may
      // proceed through the normal new-registration ticket flow.
      if (user) {
        if (user.status !== 'active' || !user.display_name ||
            (emailVerificationRequired && !user.email_verified_at)) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'account_unavailable' });
        }
        const token = await createSession(client, user.id);
        await client.query('COMMIT');
        writeSessionCookie(res, token);
        return res.json({ user: publicUser(user) });
      }
    }

    const existingEmail = await client.query('SELECT 1 FROM users WHERE email = $1 LIMIT 1', [identity.email]);
    if (existingEmail.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'google_account_exists' });
    }
    const registrationTicket = createOpaqueToken();
    await client.query(
      `INSERT INTO google_registration_tickets
       (ticket_hash, provider_subject, email, display_name, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '10 minutes')`,
      [hashSessionToken(registrationTicket), identity.subject, identity.email, identity.displayName]
    );
    await client.query('COMMIT');
    return res.json({
      registrationRequired: true,
      registrationTicket,
      profile: { email: identity.email, displayName: identity.displayName }
    });
  } catch (error) {
    if (client) {
      // A failed COMMIT has an unknown outcome. ROLLBACK may succeed as a
      // no-op after a committed transaction, so discard every client from this
      // transaction error path rather than returning it to the pool.
      client.release(error);
      client = null;
    }
    if (error?.code === '23505') return res.status(409).json({ error: 'google_account_exists' });
    console.error('Google sign-in failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'google_sign_in_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/auth/register', authLimiter, validateRequestOrigin, requireDatabase, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const googleRegistrationTicket = typeof req.body?.googleRegistrationTicket === 'string' ? req.body.googleRegistrationTicket : null;
  const password = req.body?.password;
  const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
  const birthDate = req.body?.birthDate;
  const gender = req.body?.gender;
  const country = typeof req.body?.country === 'string' ? req.body.country.trim() : '';
  const city = typeof req.body?.city === 'string' ? req.body.city.trim() : '';
  const relationshipIntent = req.body?.relationshipIntent || 'marriage_family';
  const familyFormat = req.body?.familyFormat || 'open_to_both';
  const hasChildren = req.body?.hasChildren;
  const wantsChildren = req.body?.wantsChildren || 'discuss';
  const childrenLivingArrangement = req.body?.childrenLivingArrangement || (hasChildren === true ? 'prefer_to_discuss' : 'not_applicable');

  if (!isValidEmail(email)) return res.status(400).json({ error: 'invalid_email' });
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    return res.status(400).json({ error: 'password_must_be_12_to_128_characters' });
  }
  if (displayName.length < 2 || displayName.length > 80) {
    return res.status(400).json({ error: 'display_name_must_be_2_to_80_characters' });
  }
  if (!isAdultDate(birthDate)) return res.status(400).json({ error: 'must_be_18_or_older_with_valid_birth_date' });
  if (gender !== 'female' && gender !== 'male') return res.status(400).json({ error: 'invalid_gender' });
  if (!country || country.length > 100 || !city || city.length > 120) {
    return res.status(400).json({ error: 'valid_country_and_city_required' });
  }
  if (!['marriage_family', 'serious_relationship', 'family_without_marriage'].includes(relationshipIntent)) {
    return res.status(400).json({ error: 'invalid_relationship_intent' });
  }
  if (!['marriage', 'cohabitation', 'open_to_both'].includes(familyFormat)) return res.status(400).json({ error: 'invalid_family_format' });
  if (typeof hasChildren !== 'boolean') return res.status(400).json({ error: 'children_status_required' });
  if (!['yes', 'no', 'discuss', 'unsure'].includes(wantsChildren)) return res.status(400).json({ error: 'invalid_wants_children' });
  if (!['with_me', 'shared_custody', 'with_other_parent', 'not_applicable', 'prefer_to_discuss'].includes(childrenLivingArrangement)) return res.status(400).json({ error: 'invalid_children_living_arrangement' });

  const accountReuseDigest = createAccountReuseDigest(email, process.env.ACCOUNT_REUSE_HMAC_KEY);
  if (!accountReuseDigest) return res.status(503).json({ error: 'account_reuse_protection_not_configured' });

  let client;
  let googleIdentity = null;
  try {
    const passwordHash = await hashPassword(password);
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`account-reuse:${accountReuseDigest}`]);
    await client.query(
      'DELETE FROM account_reuse_restrictions WHERE email_hmac = $1 AND expires_at <= clock_timestamp()',
      [accountReuseDigest]
    );
    const accountReuseRestriction = await client.query(
      `WITH policy_clock AS MATERIALIZED (
         SELECT clock_timestamp() AS policy_now
       )
       SELECT restrictions.expires_at,
              GREATEST(1, CEIL(EXTRACT(EPOCH FROM (restrictions.expires_at - policy_clock.policy_now))))::int AS retry_after_seconds
       FROM account_reuse_restrictions AS restrictions
       CROSS JOIN policy_clock
       WHERE restrictions.email_hmac = $1 AND restrictions.expires_at > policy_clock.policy_now`,
      [accountReuseDigest]
    );
    if (accountReuseRestriction.rowCount) {
      const retryAt = new Date(accountReuseRestriction.rows[0].expires_at);
      const retryAfterSeconds = Math.max(1, Number(accountReuseRestriction.rows[0].retry_after_seconds) || 1);
      await client.query('ROLLBACK');
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: 'account_recreation_restricted',
        retryAt: retryAt.toISOString(),
        retryAfterSeconds
      });
    }

    if (googleRegistrationTicket) {
      if (googleRegistrationTicket.length < 32 || googleRegistrationTicket.length > 128) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'invalid_or_expired_google_registration' });
      }
      const ticketResult = await client.query(
        `SELECT provider_subject, email FROM google_registration_tickets
         WHERE ticket_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
         FOR UPDATE`,
        [hashSessionToken(googleRegistrationTicket)]
      );
      const registration = ticketResult.rows[0];
      if (!registration || registration.email !== email) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'invalid_or_expired_google_registration' });
      }
      googleIdentity = { subject: registration.provider_subject, email: registration.email };
      const consumedTicket = await client.query(
        `DELETE FROM google_registration_tickets
         WHERE ticket_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
         RETURNING id`,
        [hashSessionToken(googleRegistrationTicket)]
      );
      if (consumedTicket.rowCount !== 1) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'invalid_or_expired_google_registration' });
      }
    }
    if (emailVerificationRequired && !googleIdentity && !emailDeliveryConfigured()) {
      await client.query('ROLLBACK');
      return res.status(503).json({ error: 'email_delivery_not_configured' });
    }
    const userResult = await client.query(
      'INSERT INTO users (email, password_hash, status, female_trial_ends_at) VALUES ($1, $2, $3, CASE WHEN $4 = \'female\' THEN NOW() + INTERVAL \'24 hours\' ELSE NULL END) RETURNING id, email',
      [email, passwordHash, emailVerificationRequired && !googleIdentity ? 'pending' : 'active', gender]
    );
    const user = userResult.rows[0];
    if (googleIdentity) {
      await client.query('UPDATE users SET email_verified_at = NOW() WHERE id = $1', [user.id]);
      await client.query(
        "INSERT INTO user_auth_identities (user_id, provider, provider_subject) VALUES ($1, 'google', $2)",
        [user.id, googleIdentity.subject]
      );
    }
    const profileResult = await client.query(
      `INSERT INTO profiles (
         user_id, display_name, birth_date, gender, country, city, relationship_intent,
         family_format, has_children, children_disclosure_confirmed_at, wants_children, children_living_arrangement
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), $10, $11)
       RETURNING user_id AS id, display_name, gender, country, city, relationship_intent`,
      [user.id, displayName, birthDate, gender, country, city, relationshipIntent, familyFormat, hasChildren, wantsChildren, childrenLivingArrangement]
    );
    const needsEmailVerification = emailVerificationRequired && !googleIdentity;
    const verificationToken = needsEmailVerification
      ? await createAccountActionToken(client, user.id, 'email_verification', 60)
      : null;
    const token = needsEmailVerification ? null : await createSession(client, user.id);

    // The transaction can see its own user/profile rows; keep registration screening
    // under the same user safety lock used by gift acceptance.
    await acquireGiftSafetyUserLocks(client, user.id);
    const registrationScreening = await screenProfilePrivate({
      displayName, country, city, bio: '', occupation: '', education: '',
      hasChildren, childrenLivingArrangement
    });
    await persistScreening(user.id, 'profile', registrationScreening, client);
    await client.query('COMMIT');

    if (verificationToken) {
      try {
        const link = accountActionUrl('verifyEmail', verificationToken);
        await sendConfiguredEmail({
          to: user.email,
          subject: 'Verify your Vow account',
          html: '<p>Welcome to Vow.</p><p>Confirm your email address to activate your account:</p><p><a href="' + link + '">Verify email</a></p><p>This link expires in 60 minutes. If you did not create this account, you can ignore this message.</p>'
        });
      } catch (mailError) {
        console.error('Verification email delivery failed:', mailError?.message || 'unknown error');
        return res.status(503).json({ error: 'verification_email_delivery_failed', accountCreated: true });
      }
    }

    if (needsEmailVerification) {
      return res.status(201).json({ verificationRequired: true, message: 'Check your email to activate your account.' });
    }
    writeSessionCookie(res, token);
    return res.status(201).json({ user: publicUser({ ...profileResult.rows[0], email: user.email }) });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    if (error?.code === '23505') return res.status(409).json({ error: googleIdentity ? 'google_account_exists' : 'email_already_registered' });
    console.error('Registration failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'registration_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/auth/verify-email', authLimiter, validateRequestOrigin, requireDatabase, async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  if (token.length < 32 || token.length > 512) return res.status(400).json({ error: 'invalid_or_expired_token' });
  let client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tokenHash = hashSessionToken(token);
    const preview = await client.query(
      `SELECT user_id FROM account_action_tokens
       WHERE purpose = 'email_verification' AND token_hash = $1
         AND consumed_at IS NULL AND expires_at > NOW()`,
      [tokenHash]
    );
    const userId = preview.rows[0]?.user_id;
    if (!userId) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invalid_or_expired_token' });
    }
    await acquireGiftSafetyUserLocks(client, userId);
    const result = await client.query(
      `SELECT id, user_id FROM account_action_tokens
       WHERE purpose = 'email_verification' AND token_hash = $1
         AND user_id = $2 AND consumed_at IS NULL AND expires_at > NOW()
       FOR UPDATE`,
      [tokenHash, userId]
    );
    const action = result.rows[0];
    if (!action) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invalid_or_expired_token' });
    }
    const updated = await client.query(
      `UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()),
         status = CASE WHEN status = 'pending' THEN 'active' ELSE status END,
         updated_at = NOW()
       WHERE id = $1 AND status IN ('pending', 'active')
       RETURNING id`,
      [action.user_id]
    );
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invalid_or_expired_token' });
    }
    await client.query('UPDATE account_action_tokens SET consumed_at = NOW() WHERE id = $1', [action.id]);
    await client.query('COMMIT');
    return res.json({ verified: true, message: 'Email verified. You can now sign in.' });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Email verification failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'email_verification_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/auth/email-verification/resend', authLimiter, validateRequestOrigin, requireDatabase, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const generic = { accepted: true, message: 'If the account needs verification, an email will be sent.' };
  if (!isValidEmail(email) || !emailDeliveryConfigured()) return res.status(202).json(generic);
  try {
    const userResult = await pool.query(
      `SELECT id FROM users
       WHERE email = $1 AND status IN ('pending', 'active') AND email_verified_at IS NULL LIMIT 1`,
      [email]
    );
    const user = userResult.rows[0];
    if (user) {
      let client = await pool.connect();
      let token;
      try {
        await client.query('BEGIN');
        await acquireGiftSafetyUserLocks(client, user.id);
        const current = await client.query(
          `SELECT id, email FROM users
           WHERE id = $1 AND email = $2 AND status IN ('pending', 'active')
             AND email_verified_at IS NULL FOR SHARE`,
          [user.id, email]
        );
        if (current.rows[0]) {
          await client.query(
            "UPDATE account_action_tokens SET consumed_at = NOW() WHERE user_id = $1 AND purpose = 'email_verification' AND consumed_at IS NULL",
            [user.id]
          );
          token = await createAccountActionToken(client, user.id, 'email_verification', 60);
        }
        await client.query('COMMIT');
      } catch (error) {
        if (client && !await rollbackPooledTransaction(client)) client = null;
        throw error;
      } finally {
        client?.release();
      }
      if (token) {
        await sendConfiguredEmail({
          to: email,
          subject: 'Verify your Vow account',
          html: '<p>Confirm your email address:</p><p><a href="' + accountActionUrl('verifyEmail', token) + '">Verify email</a></p><p>This link expires in 60 minutes.</p>'
        });
      }
    }
  } catch (error) {
    console.error('Verification resend failed:', error?.message || 'unknown error');
  }
  return res.status(202).json(generic);
});

app.post('/api/auth/password-reset/request', authLimiter, validateRequestOrigin, requireDatabase, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const generic = { accepted: true, message: 'If an eligible account exists, password reset instructions will be sent.' };
  if (!isValidEmail(email) || !emailDeliveryConfigured()) return res.status(202).json(generic);
  try {
    const result = await pool.query(
      "SELECT id FROM users WHERE email = $1 AND status = 'active' AND email_verified_at IS NOT NULL LIMIT 1",
      [email]
    );
    const user = result.rows[0];
    if (user) {
      let client = await pool.connect();
      let token;
      try {
        await client.query('BEGIN');
        await acquireGiftSafetyUserLocks(client, user.id);
        const current = await client.query(
          "SELECT id, email FROM users WHERE id = $1 AND email = $2 AND status = 'active' AND email_verified_at IS NOT NULL FOR SHARE",
          [user.id, email]
        );
        if (current.rows[0]) {
          await client.query(
            "UPDATE account_action_tokens SET consumed_at = NOW() WHERE user_id = $1 AND purpose = 'password_reset' AND consumed_at IS NULL",
            [user.id]
          );
          token = await createAccountActionToken(client, user.id, 'password_reset', 30);
        }
        await client.query('COMMIT');
      } catch (error) {
        if (client && !await rollbackPooledTransaction(client)) client = null;
        throw error;
      } finally {
        client?.release();
      }
      if (token) {
        await sendConfiguredEmail({
          to: email,
          subject: 'Reset your Vow password',
          html: '<p>Use this link to choose a new password:</p><p><a href="' + accountActionUrl('resetPassword', token) + '">Reset password</a></p><p>This link expires in 30 minutes. If you did not request this, ignore this email.</p>'
        });
      }
    }
  } catch (error) {
    console.error('Password reset request failed:', error?.message || 'unknown error');
  }
  return res.status(202).json(generic);
});

app.post('/api/auth/password-reset/complete', authLimiter, validateRequestOrigin, requireDatabase, async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  const password = req.body?.password;
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    return res.status(400).json({ error: 'password_must_be_12_to_128_characters' });
  }
  if (token.length < 32 || token.length > 512) return res.status(400).json({ error: 'invalid_or_expired_token' });
  const passwordHash = await hashPassword(password);
  let client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tokenHash = hashSessionToken(token);
    const preview = await client.query(
      `SELECT t.user_id FROM account_action_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.purpose = 'password_reset' AND t.token_hash = $1
         AND t.consumed_at IS NULL AND t.expires_at > NOW()
         AND u.status = 'active' AND u.email_verified_at IS NOT NULL`,
      [tokenHash]
    );
    const userId = preview.rows[0]?.user_id;
    if (!userId) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invalid_or_expired_token' });
    }
    await acquireGiftSafetyUserLocks(client, userId);
    const result = await client.query(
      `SELECT t.id, t.user_id FROM account_action_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.purpose = 'password_reset' AND t.token_hash = $1
         AND t.user_id = $2 AND t.consumed_at IS NULL AND t.expires_at > NOW()
         AND u.status = 'active' AND u.email_verified_at IS NOT NULL
       FOR UPDATE OF t`,
      [tokenHash, userId]
    );
    const action = result.rows[0];
    if (!action) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invalid_or_expired_token' });
    }
    const updated = await client.query(
      "UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2 AND status = 'active' AND email_verified_at IS NOT NULL RETURNING id",
      [passwordHash, action.user_id]
    );
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invalid_or_expired_token' });
    }
    await client.query('UPDATE account_action_tokens SET consumed_at = NOW() WHERE id = $1', [action.id]);
    await client.query('DELETE FROM sessions WHERE user_id = $1', [action.user_id]);
    await client.query(
      `UPDATE mobile_sessions
       SET revoked_at = NOW(), revoked_reason = 'password_reset'
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [action.user_id]
    );
    await client.query('COMMIT');
    clearSessionCookie(res);
    return res.json({ reset: true, message: 'Password changed. Sign in with your new password.' });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Password reset completion failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'password_reset_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/auth/login', authLimiter, validateRequestOrigin, requireDatabase, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = req.body?.password;
  if (!isValidEmail(email) || typeof password !== 'string' || password.length > 128) {
    return res.status(400).json({ error: 'invalid_credentials_format' });
  }

  try {
    const result = await pool.query(
      `SELECT u.id, u.email, u.password_hash, u.status, u.deletion_pending_at, u.email_verified_at, p.display_name, p.gender, p.country, p.city, p.relationship_intent
       FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.email = $1 LIMIT 1`,
      [email]
    );
    const user = result.rows[0];
    const passwordMatches = user
      ? await verifyPassword(password, user.password_hash)
      : await hashPassword(password).then(() => false);

    if (!user || !passwordMatches) {
      return res.status(401).json({ error: 'email_or_password_incorrect' });
    }
    if (user.status !== 'active' || user.deletion_pending_at) {
      return res.status(403).json({ error: user.status === 'pending' ? 'email_verification_required' : 'account_unavailable' });
    }
    if (emailVerificationRequired && !user.email_verified_at) {
      return res.status(403).json({ error: 'email_verification_required' });
    }

    let client = await pool.connect();
    let token;
    try {
      await client.query('BEGIN');
      // Serialize session creation with account deletion. A login that verified
      // credentials before deletion must not create a fresh session afterward.
      await acquireGiftSafetyUserLocks(client, user.id);
      const currentAccount = await client.query(
        'SELECT status, deletion_pending_at, email_verified_at, password_hash FROM users WHERE id = $1 FOR SHARE',
        [user.id]
      );
      if (currentAccount.rows[0]?.status !== 'active' || currentAccount.rows[0]?.deletion_pending_at) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'account_unavailable' });
      }
      // Password reset shares this account-safety lock. If the password changed
      // after the initial expensive verification, never create a session using
      // credentials that are no longer current.
      if (currentAccount.rows[0].password_hash !== user.password_hash &&
          !await verifyPassword(password, currentAccount.rows[0].password_hash)) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'email_or_password_incorrect' });
      }
      if (emailVerificationRequired && !currentAccount.rows[0].email_verified_at) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'email_verification_required' });
      }
      await client.query('DELETE FROM sessions WHERE expires_at < NOW()');
      token = await createSession(client, user.id);
      await client.query('COMMIT');
    } catch (error) {
      if (client && !await rollbackPooledTransaction(client)) client = null;
      throw error;
    } finally {
      client?.release();
    }

    writeSessionCookie(res, token);
    return res.json({ user: publicUser(user) });
  } catch (error) {
    console.error('Login failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'login_failed' });
  }
});

app.get('/api/auth/me', requireDatabase, async (req, res) => {
  const token = readSessionToken(req);
  if (!token) return res.status(401).json({ error: 'not_authenticated' });
  try {
    const lookup = await pool.query(
      'SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > NOW() LIMIT 1',
      [hashSessionToken(token)]
    );
    if (!lookup.rows[0]) {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'not_authenticated' });
    }
    const read = await withActiveAccountRead(lookup.rows[0].user_id, async client => {
      const result = await client.query(
        `SELECT u.id, u.email, u.status, u.role, u.email_verified_at, u.female_trial_ends_at, u.premium_until, u.phone_verified_at,
                p.display_name, p.gender, p.country, p.city, p.relationship_intent, s.id AS session_id
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         JOIN profiles p ON p.user_id = u.id
         WHERE s.token_hash = $1 AND s.user_id = $2 AND s.expires_at > NOW()
         LIMIT 1`,
        [hashSessionToken(token), lookup.rows[0].user_id]
      );
      const user = result.rows[0] || null;
      if (user) await client.query('UPDATE sessions SET last_seen_at = NOW() WHERE id = $1', [user.session_id]);
      return user;
    });
    const user = read.value;
    if (!read.active || !user || user.status !== 'active') {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'not_authenticated' });
    }
    if (emailVerificationRequired && !user.email_verified_at) {
      return res.status(403).json({ error: 'email_verification_required' });
    }
    return res.json({ user: publicUser(user) });
  } catch (error) {
    console.error('Session lookup failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'session_lookup_failed' });
  }
});

app.post('/api/auth/logout', validateRequestOrigin, requireDatabase, async (req, res) => {
  const token = readSessionToken(req);
  if (token) {
    try {
      await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hashSessionToken(token)]);
    } catch (error) {
      console.error('Logout failed:', error?.message || 'unknown error');
      return res.status(500).json({ error: 'logout_failed' });
    }
  }
  clearSessionCookie(res);
  return res.status(204).end();
});



/** Queue provider reconciliation for safety-held orders without pretending a void/refund occurred. */
async function enqueueGiftSafetyPaymentReconciliation(client, gift, { actorUserId = null, actorType = 'system' } = {}) {
  if (!['authorization_pending', 'authorized', 'captured', 'refund_pending'].includes(gift.payment_status)) return false;
  const task = await client.query(
    `INSERT INTO gift_payment_reconciliation_tasks (order_id, reason)
     VALUES ($1, 'safety_hold')
     ON CONFLICT DO NOTHING
     RETURNING order_id`,
    [gift.id]
  );
  // Keep each distinct safety trigger in the immutable event log even when
  // another reason already owns the single open reconciliation task.
  await client.query(
    `INSERT INTO gift_delivery_order_events
       (order_id, actor_user_id, actor_type, event_type, from_status, to_status, metadata)
     SELECT id, $2, $3, 'payment_reconciliation_required', status, status,
            jsonb_build_object('reason', 'safety_hold')
     FROM gift_delivery_orders
     WHERE id = $1
       AND NOT EXISTS (
         SELECT 1 FROM gift_delivery_order_events e
         WHERE e.order_id = gift_delivery_orders.id
           AND e.event_type = 'payment_reconciliation_required'
           AND e.metadata->>'reason' = 'safety_hold'
       )`,
    [gift.id, actorUserId, actorType]
  );
  return task.rowCount === 1;
}

async function suspendGiftOrdersForUser(client, userId, { actorUserId = null, actorType = 'system', reason = 'account_safety_event' } = {}) {
  // Use the same pair-level lock as accept/block/report, in stable order, before
  // touching gift rows. Clear any legacy pointer left on a state where the
  // address-vault constraints do not permit one. Delivered orders retain their
  // delivery evidence here; the account-tombstone trigger separately revokes
  // every remaining private address pointer, including completed deliveries.
  const pairs = await client.query(
    `SELECT DISTINCT LEAST(sender_id, recipient_id)::text AS user_a,
            GREATEST(sender_id, recipient_id)::text AS user_b
     FROM gift_delivery_orders
     WHERE (sender_id = $1 OR recipient_id = $1)
       AND (
         status IN ('awaiting_recipient_consent', 'recipient_accepted', 'address_verified', 'fulfilment_authorized', 'dispatched', 'delivery_failed')
         OR (address_vault_ref IS NOT NULL AND status <> 'delivered')
       )
     ORDER BY user_a, user_b`,
    [userId]
  );
  for (const pair of pairs.rows) {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('gift-safety:' || $1 || ':' || $2))",
      [pair.user_a, pair.user_b]
    );
  }

  const suspended = await client.query(
    `WITH candidates AS (
       SELECT id, status AS previous_status, (address_vault_ref IS NOT NULL) AS had_address_pointer
       FROM gift_delivery_orders
       WHERE (sender_id = $1 OR recipient_id = $1)
         AND (
           status IN ('awaiting_recipient_consent', 'recipient_accepted', 'address_verified', 'fulfilment_authorized', 'dispatched', 'delivery_failed')
           OR (address_vault_ref IS NOT NULL AND status <> 'delivered')
         )
       ORDER BY id
       FOR UPDATE
     )
     UPDATE gift_delivery_orders AS o
     SET status = CASE
           WHEN c.previous_status IN ('dispatched', 'delivery_failed') THEN 'reported'
           WHEN c.previous_status IN ('reported', 'blocked', 'delivered', 'declined', 'expired', 'cancelled', 'refund_pending', 'refunded') THEN c.previous_status
           ELSE 'blocked'
         END,
         address_vault_ref = NULL, address_verified_at = NULL, updated_at = statement_timestamp()
     FROM candidates AS c
     WHERE o.id = c.id
     RETURNING o.id, o.recipient_id, c.previous_status, c.had_address_pointer, o.status AS next_status, o.payment_status`,
    [userId]
  );
  for (const gift of suspended.rows) {
    if (gift.had_address_pointer) {
      await revokeGiftAddressVaultEntry(client, {
        orderId: gift.id,
        recipientUserId: gift.recipient_id,
        actorUserId
      });
    }
    await client.query(
      `INSERT INTO gift_delivery_order_events
         (order_id, actor_user_id, actor_type, event_type, from_status, to_status, metadata)
       VALUES ($1, $2, $3, 'safety_hold', $4, $5, $6::jsonb)`,
      [gift.id, actorUserId, actorType, gift.previous_status, gift.next_status, JSON.stringify({
        reason: normalizeGiftSafetyAuditReason(reason),
        addressRevoked: gift.had_address_pointer
      })]
    );
    // A completed delivery needs address revocation but no payment reversal.
    if (gift.previous_status !== 'delivered' && gift.previous_status !== 'refund_pending') {
      await enqueueGiftSafetyPaymentReconciliation(client, gift, { actorUserId, actorType });
    }
  }
  return suspended.rowCount;
}

app.delete('/api/account', validateRequestOrigin, requireSession, async (req, res) => {
    const password = req.body?.password;
  if (typeof password !== 'string' || password.length < 1 || password.length > 128) {
    return res.status(400).json({ error: 'password_confirmation_required' });
  }

  let client;
  let checkoutLockAcquired = false;
  let safetyLockAcquired = false;
  let paddleSubscriptionCancellation = null;
  let diditErasureStatus = 'not_required';
  let diditErasureRequired = false;
  const checkoutLockKey = `paddle-checkout:${req.authUser.id}`;
  const safetyLockKey = `gift-safety-user:${req.authUser.id}`;
  try {
    client = await pool.connect();
    // Keep the same lock order as checkout creation: provider checkout first,
    // then the account-safety lock. Hold both through Paddle reconciliation;
    // a durable deletion-pending guard is written before releasing them for
    // the remote privacy Ledger ACK.
    checkoutLockAcquired = true;
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [checkoutLockKey]);
    safetyLockAcquired = true; // the lock may be granted even if its acknowledgement is lost.
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [safetyLockKey]);

    const account = await client.query(
      `SELECT u.password_hash, u.email, u.created_at::text AS account_created_at
       FROM users u
       WHERE u.id = $1
         AND (u.status = 'active' OR (u.status = 'suspended' AND u.deletion_pending_at IS NOT NULL))
         AND (
           ( $3 = 'mobile' AND EXISTS (
             SELECT 1 FROM mobile_sessions ms
             WHERE ms.id = $2 AND ms.user_id = u.id
               AND ms.access_expires_at > statement_timestamp()
               AND (
                 ms.revoked_at IS NULL
                 OR (u.status = 'suspended' AND u.deletion_pending_at IS NOT NULL
                     AND ms.revoked_reason = 'account_unavailable')
               )
           ))
           OR
           ( $3 = 'web' AND EXISTS (
             SELECT 1 FROM sessions s
             WHERE s.id = $2 AND s.user_id = u.id
               AND s.expires_at > statement_timestamp()
           ))
         )`,
      [req.authUser.id, req.authUser.session_id, req.authUser.auth_source]
    );
    if (!account.rows[0] || typeof account.rows[0].password_hash !== 'string' ||
        !(await verifyPassword(password, account.rows[0].password_hash))) {
      return res.status(401).json({ error: 'password_confirmation_failed' });
    }
    const accountReuseDigest = createAccountReuseDigest(account.rows[0].email, process.env.ACCOUNT_REUSE_HMAC_KEY);
    if (!accountReuseDigest) {
      return res.status(503).json({ error: 'account_reuse_protection_not_configured' });
    }

    // Check this before any external Paddle cancellation side effect. The
    // account-safety advisory lock is held until cleanup completes; the same
    // lock must be required by any future L3 upload/processing endpoint.
    const l3MediaPreflight = await client.query(
      'SELECT id FROM identity_l3_submissions WHERE user_id = $1 AND storage_object_key IS NOT NULL LIMIT 1',
      [req.authUser.id]
    );
    if (l3MediaPreflight.rowCount) {
      return res.status(409).json({ error: 'identity_l3_media_purge_unavailable' });
    }
    // Do not cancel Paddle or tombstone the account while a provider document
    // still has an external-object locator but no durable physical-purge path.
    if (await hasProviderVerificationDocumentsForUser(client, req.authUser.id)) {
      return res.status(409).json({ error: 'provider_verification_document_purge_unavailable' });
    }
    const existingDiditErasure = await client.query(
      'SELECT status FROM identity_verification_erasure_jobs WHERE vendor_data = $1',
      [req.authUser.id]
    );
    if (existingDiditErasure.rowCount) {
      diditErasureStatus = existingDiditErasure.rows[0].status;
      diditErasureRequired = diditErasureStatus !== 'completed';
    } else {
      diditErasureRequired = await hasUnpurgedIdentityProviderSessionsForUser(client, req.authUser.id);
    }

    const billingStateResult = await client.query(
      `SELECT paddle_customer_id, paddle_subscription_id, paddle_subscription_status,
              premium_until, premium_lifetime, statement_timestamp() AS billing_snapshot_at,
              EXISTS (
                SELECT 1 FROM paddle_fixed_term_entitlements AS term
                WHERE term.user_id = users.id
                  AND term.status = 'active'
                  AND term.expires_at > statement_timestamp()
              ) AS has_active_fixed_term_entitlement
       FROM users WHERE id = $1
         AND (status = 'active' OR (status = 'suspended' AND deletion_pending_at IS NOT NULL))`,
      [req.authUser.id]
    );
    const billingState = billingStateResult.rows[0];
    const subscriptionId = billingState?.paddle_subscription_id;
    const customerId = billingState?.paddle_customer_id;
    const subscriptionStatus = String(billingState?.paddle_subscription_status || '').toLowerCase();
    const billingSnapshotTime = billingState?.billing_snapshot_at
      ? new Date(billingState.billing_snapshot_at).getTime() : Date.now();
    const hasActiveFixedTermEntitlement = billingState?.has_active_fixed_term_entitlement === true;
    const unresolvedTimedPremium = isUnresolvedTimedPremiumWithoutProvider({
      premiumUntil: billingState?.premium_until,
      hasActiveFixedTermEntitlement,
      subscriptionId,
      now: billingSnapshotTime
    });

    // A pending checkout must be canceled at Paddle before the account can be deleted.
    const checkoutAttemptResult = await client.query(
      `SELECT transaction_id, attempt_id, plan, status
       FROM paddle_checkout_attempts WHERE user_id = $1`,
      [req.authUser.id]
    );
    const checkoutAttempt = checkoutAttemptResult.rows[0];
    if (checkoutAttempt && ['creating', 'reconciliation_required'].includes(checkoutAttempt.status)) {
      return res.status(409).json({ error: 'paddle_checkout_reconciliation_required' });
    }
    if (checkoutAttempt?.status === 'pending') {
      if (typeof checkoutAttempt.transaction_id !== 'string' ||
          process.env.PADDLE_ENVIRONMENT !== 'sandbox' || !process.env.PADDLE_API_KEY) {
        return res.status(409).json({ error: 'paddle_checkout_reconciliation_required' });
      }
      try {
        const { cancelPaddleCheckoutTransaction } = await import('./paddleBilling.js');
        const providerTransaction = await cancelPaddleCheckoutTransaction({
          apiKey: process.env.PADDLE_API_KEY,
          environment: process.env.PADDLE_ENVIRONMENT,
          transactionId: checkoutAttempt.transaction_id,
          expectedUserId: req.authUser.id,
          expectedPlan: checkoutAttempt.plan,
          expectedAttemptId: checkoutAttempt.attempt_id
        });
        if (providerTransaction.status === 'canceled') {
          await client.query(
            `UPDATE paddle_checkout_attempts SET status = 'canceled', updated_at = statement_timestamp()
             WHERE user_id = $1 AND attempt_id IS NOT DISTINCT FROM $3::uuid
               AND transaction_id = $2 AND status = 'pending'`,
            [req.authUser.id, checkoutAttempt.transaction_id, checkoutAttempt.attempt_id]
          );
        } else if (providerTransaction.status === 'paid') {
          // Paid is not the same as completed. Wait for the authoritative
          // transaction.completed webhook before allowing destructive deletion.
          await client.query(
            `UPDATE paddle_checkout_attempts SET status = 'reconciliation_required', updated_at = statement_timestamp()
             WHERE user_id = $1 AND attempt_id IS NOT DISTINCT FROM $2::uuid AND status = 'pending'`,
            [req.authUser.id, checkoutAttempt.attempt_id]
          );
          return res.status(409).json({ error: 'paddle_checkout_processing' });
        } else if (providerTransaction.status === 'completed') {
          await client.query(
            `UPDATE paddle_checkout_attempts SET status = 'completed', updated_at = statement_timestamp()
             WHERE user_id = $1 AND attempt_id IS NOT DISTINCT FROM $2::uuid AND status = 'pending'`,
            [req.authUser.id, checkoutAttempt.attempt_id]
          );
          // A completed recurring transaction is not safe to delete around until
          // subscription.created has linked its exact provider subscription ID.
          // A stale prior subscription ID must not make this check pass.
          if (!['lifetime', '12months'].includes(checkoutAttempt.plan)) {
            return res.status(409).json({ error: 'paddle_checkout_processing' });
          }
        } else {
          await client.query(
            `UPDATE paddle_checkout_attempts SET status = 'reconciliation_required', updated_at = statement_timestamp()
             WHERE user_id = $1 AND attempt_id IS NOT DISTINCT FROM $2::uuid AND status = 'pending'`,
            [req.authUser.id, checkoutAttempt.attempt_id]
          );
          return res.status(409).json({ error: 'paddle_checkout_reconciliation_required' });
        }
      } catch (error) {
        console.error('Paddle checkout cancellation before account deletion failed:', error?.message || 'unknown error');
        return res.status(502).json({ error: 'paddle_checkout_cancellation_failed' });
      }
    } else if (checkoutAttempt?.status === 'completed' && !['lifetime', '12months'].includes(checkoutAttempt.plan)) {
      // completed means transaction confirmed, but the subscription lifecycle
      // webhook has not yet durably linked the new subscription to this account.
      return res.status(409).json({ error: 'paddle_checkout_processing' });
    } else if (checkoutAttempt?.status === 'linked' && !['lifetime', '12months'].includes(checkoutAttempt.plan) && !subscriptionId) {
      return res.status(409).json({ error: 'paddle_subscription_reconciliation_required' });
    }

    // Stop recurring Paddle billing before deleting the account. A local account
    // deletion must never leave an active external subscription renewing silently.
    if (typeof subscriptionId === 'string' && !['canceled', 'completed'].includes(subscriptionStatus)) {
      if (typeof customerId !== 'string' || !/^ctm_[A-Za-z0-9]+$/.test(customerId)) {
        return res.status(409).json({ error: 'paddle_subscription_reconciliation_required' });
      }
      if (process.env.PADDLE_ENVIRONMENT !== 'sandbox' || !process.env.PADDLE_API_KEY) {
        return res.status(503).json({ error: 'paddle_subscription_cancellation_not_configured' });
      }
      try {
        const { cancelPaddleSubscription } = await import('./paddleBilling.js');
        paddleSubscriptionCancellation = await cancelPaddleSubscription({
          apiKey: process.env.PADDLE_API_KEY,
          environment: process.env.PADDLE_ENVIRONMENT,
          subscriptionId,
          customerId
        });
      } catch (error) {
        console.error('Paddle cancellation before account deletion failed:', error?.message || 'unknown error');
        return res.status(502).json({ error: 'paddle_subscription_cancellation_failed' });
      }
    } else if (!subscriptionId && (
      (subscriptionStatus && !['canceled', 'completed'].includes(subscriptionStatus)) ||
      unresolvedTimedPremium
    )) {
      // An unresolved provider status or timed Premium without its provider ID
      // cannot be safely canceled; never delete the account and leave renewal behind.
      return res.status(409).json({ error: 'paddle_subscription_reconciliation_required' });
    }

    if (paddleSubscriptionCancellation) {
      const cancellationState = await client.query(
        `UPDATE users
         SET paddle_subscription_status = $4,
             premium_until = NULL,
             paddle_subscription_updated_at = COALESCE($5::timestamptz, statement_timestamp()),
             updated_at = statement_timestamp()
         WHERE id = $1 AND status = 'active'
           AND paddle_subscription_id = $2 AND paddle_customer_id = $3
         RETURNING id`,
        [req.authUser.id, paddleSubscriptionCancellation.subscriptionId,
          paddleSubscriptionCancellation.customerId, paddleSubscriptionCancellation.status,
          paddleSubscriptionCancellation.updatedAt]
      );
      if (!cancellationState.rowCount) {
        return res.status(409).json({ error: 'paddle_subscription_reconciliation_required' });
      }
    }

    // Persist a fail-closed deletion guard before releasing the account
    // locks. All ordinary authenticated routes reject this account while the
    // ACK is pending; only DELETE /api/account may retry the same lifecycle.
    const pendingDeletion = await client.query(
      `UPDATE users
          SET status = 'suspended',
              deletion_pending_at = COALESCE(deletion_pending_at, statement_timestamp()),
              updated_at = statement_timestamp()
        WHERE id = $1
          AND (status = 'active' OR (status = 'suspended' AND deletion_pending_at IS NOT NULL))
        RETURNING id`,
      [req.authUser.id]
    );
    if (pendingDeletion.rowCount !== 1) {
      return res.status(409).json({ error: 'account_deletion_identity_changed_retry' });
    }

    // Only start external Didit erasure after recurring billing is canceled
    // and the account is suspended. The per-account lock is still held, so no
    // new Didit reservation can slip between this queue insert and lock release.
    if (diditErasureRequired && diditErasureStatus === 'not_required') {
      const diditErasure = await ensureDiditErasureJobForUser(client, req.authUser.id);
      diditErasureStatus = diditErasure.status;
    }

    // Paddle cancellation is completed before a provider-erasure wait. Keep
    // the account suspended and deletion-pending while Didit finishes, then
    // allow only this exact DELETE route to retry the same lifecycle.
    if (['queued', 'processing', 'review'].includes(diditErasureStatus)) {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [safetyLockKey]);
      safetyLockAcquired = false;
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [checkoutLockKey]);
      checkoutLockAcquired = false;
      client.release();
      client = null;
      return res.status(409).json({
        error: diditErasureStatus === 'review'
          ? 'identity_verification_provider_purge_review_required'
          : 'identity_verification_provider_purge_pending'
      });
    }

    // The external Ledger ACK must not be awaited while either session-level
    // advisory lock is held. Paddle reconciliation above is complete; release
    // both locks, then reacquire transaction-scoped locks and revalidate every
    // destructive precondition inside the ACK-gated apply transaction.
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [safetyLockKey]);
    safetyLockAcquired = false;
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [checkoutLockKey]);
    checkoutLockAcquired = false;
    client.release();
    client = null;

    const accountOperationId = derivePrivacyRecoveryOperationId({
      eventType: 'account_erasure_requested',
      userId: req.authUser.id,
      generation: account.rows[0].account_created_at
    });
    await runAckGatedPrivacyRecoveryOperation({
      pool,
      operationId: accountOperationId,
      event: {
        eventType: 'account_erasure_requested',
        userId: req.authUser.id
      },
      apply: async transactionClient => {
        await transactionClient.query('SELECT pg_advisory_xact_lock(hashtext($1))', [checkoutLockKey]);
        await transactionClient.query('SELECT pg_advisory_xact_lock(hashtext($1))', [safetyLockKey]);
        await transactionClient.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `account-reuse:${accountReuseDigest}`
        ]);

        const currentAccount = await transactionClient.query(
          `SELECT email, status, deletion_pending_at, created_at::text AS account_created_at,
                  paddle_subscription_id, paddle_subscription_status, premium_until, premium_lifetime,
                  EXISTS (
                    SELECT 1 FROM paddle_fixed_term_entitlements AS term
                    WHERE term.user_id = users.id
                      AND term.status = 'active'
                      AND term.expires_at > statement_timestamp()
                  ) AS has_active_fixed_term_entitlement
             FROM users
            WHERE id = $1
            FOR UPDATE`,
          [req.authUser.id]
        );
        const current = currentAccount.rows[0];
        const currentReuseDigest = current?.email
          ? createAccountReuseDigest(current.email, process.env.ACCOUNT_REUSE_HMAC_KEY)
          : null;
        if (!current || current.status !== 'suspended' || !current.deletion_pending_at ||
            current.account_created_at !== account.rows[0].account_created_at ||
            currentReuseDigest !== accountReuseDigest) {
          throw new Error('account_deletion_identity_changed_retry');
        }

        const unresolvedCheckout = await transactionClient.query(
          `SELECT status, plan FROM paddle_checkout_attempts
            WHERE user_id = $1
              AND (
                status IN ('creating', 'pending', 'reconciliation_required')
                OR (status = 'completed' AND plan NOT IN ('lifetime', '12months'))
                OR (status = 'linked' AND plan NOT IN ('lifetime', '12months') AND NOT EXISTS (
                  SELECT 1 FROM users u
                   WHERE u.id = $1 AND u.paddle_subscription_id IS NOT NULL
                ))
              )
            LIMIT 1`,
          [req.authUser.id]
        );
        if (unresolvedCheckout.rowCount) {
          throw new Error('account_deletion_billing_state_changed_retry');
        }
        const currentSubscriptionStatus = String(current.paddle_subscription_status || '').toLowerCase();
        const unresolvedTimedPremiumWithoutProvider = isUnresolvedTimedPremiumWithoutProvider({
          premiumUntil: current.premium_until,
          hasActiveFixedTermEntitlement: current.has_active_fixed_term_entitlement === true,
          subscriptionId: current.paddle_subscription_id,
          now: Date.now()
        });
        if ((current.paddle_subscription_id &&
              !['canceled', 'completed'].includes(currentSubscriptionStatus)) ||
            (currentSubscriptionStatus && !['canceled', 'completed'].includes(currentSubscriptionStatus)) ||
            unresolvedTimedPremiumWithoutProvider) {
          throw new Error('account_deletion_billing_state_changed_retry');
        }

        // Recheck after locking the account row: provider/document inserts
        // must not race the destructive ACK-gated transaction.
        if (await hasProviderVerificationDocumentsForUser(transactionClient, req.authUser.id, { lock: true })) {
          throw new Error('provider_verification_document_purge_unavailable');
        }
        const diditErasureState = await transactionClient.query(
          'SELECT status FROM identity_verification_erasure_jobs WHERE vendor_data = $1',
          [req.authUser.id]
        );
        if (diditErasureState.rows[0]?.status === 'review') {
          throw new Error('identity_verification_provider_purge_review_required');
        }
        if (['queued', 'processing'].includes(diditErasureState.rows[0]?.status)) {
          throw new Error('identity_verification_provider_purge_pending');
        }
        if (await hasUnpurgedIdentityProviderSessionsForUser(transactionClient, req.authUser.id)) {
          throw new Error('identity_verification_provider_purge_unavailable');
        }
        const l3Media = await transactionClient.query(
          'SELECT id FROM identity_l3_submissions WHERE user_id = $1 AND storage_object_key IS NOT NULL FOR UPDATE',
          [req.authUser.id]
        );
        if (l3Media.rowCount) throw new Error('identity_l3_media_purge_unavailable');

        await transactionClient.query('DELETE FROM identity_l3_submissions WHERE user_id = $1', [req.authUser.id]);
        await suspendGiftOrdersForUser(transactionClient, req.authUser.id, { reason: 'account_deleted' });
        const photoFiles = await transactionClient.query(
          'SELECT storage_path FROM photo_assets WHERE user_id = $1 ORDER BY id FOR UPDATE',
          [req.authUser.id]
        );
        await queuePrivatePhotoPurges(transactionClient, photoFiles.rows.map(row => row.storage_path));
        await transactionClient.query('DELETE FROM photo_assets WHERE user_id = $1', [req.authUser.id]);
        const voiceIntroFiles = await transactionClient.query(
          'SELECT storage_path FROM profile_voice_intros WHERE user_id = $1 ORDER BY id FOR UPDATE',
          [req.authUser.id]
        );
        await queuePrivateVoiceIntroPurges(transactionClient, voiceIntroFiles.rows.map(row => row.storage_path));
        await transactionClient.query('DELETE FROM profile_voice_intros WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM sessions WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM relationship_assessments WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM identity_verification_consents WHERE user_id = $1', [req.authUser.id]);
        // Keep provider-session reservation receipts as non-PII erasure evidence.
        await transactionClient.query('DELETE FROM identity_verification_events WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM identity_verifications WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM likes WHERE sender_id = $1 OR target_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM profile_passes WHERE passer_id = $1 OR passed_user_id = $1', [req.authUser.id]);
        // Preserve other users' already-consumed daily discovery slots.
        await transactionClient.query('DELETE FROM female_profile_exposures WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM profile_preferences WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM user_notifications WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM account_action_tokens WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM user_blocks WHERE blocker_id = $1 OR blocked_id = $1', [req.authUser.id]);
        await transactionClient.query(
          "UPDATE messages SET body = '[сообщение удалено]', deleted_at = COALESCE(deleted_at, statement_timestamp()) WHERE sender_id = $1",
          [req.authUser.id]
        );
        await transactionClient.query(
          `UPDATE profiles SET
             display_name = 'Удалённый пользователь', birth_date = NULL,
             country = '—', city = '—', bio = '',
             photo_urls = '{}', occupation = '', education = '', languages = '{}',
             is_visible = FALSE, has_children = NULL, children_disclosure_confirmed_at = NULL,
             family_format = 'open_to_both', wants_children = 'discuss',
             children_living_arrangement = 'not_applicable', updated_at = statement_timestamp()
           WHERE user_id = $1`,
          [req.authUser.id]
        );
        await transactionClient.query(
          `UPDATE mobile_sessions
           SET revoked_at = NOW(), revoked_reason = 'account_unavailable'
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [req.authUser.id]
        );
        await transactionClient.query(
          `UPDATE users SET status = 'deleted', email = $2, password_hash = NULL,
             phone_e164 = NULL, phone_verified_at = NULL, female_trial_ends_at = NULL,
             premium_until = NULL, premium_lifetime = FALSE, updated_at = statement_timestamp()
           WHERE id = $1`,
          [req.authUser.id, 'deleted+' + req.authUser.id + '@deleted.invalid']
        );
        // Append-only consent evidence may be purged only after the account tombstone.
        await transactionClient.query('DELETE FROM profile_voice_intro_consent_events WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM profile_voice_intro_consents WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM identity_l3_consent_events WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM identity_l3_consents WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM ad_consent_preferences WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM ad_consent_history WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM gift_receiving_preferences WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query('DELETE FROM ad_events WHERE user_id = $1', [req.authUser.id]);
        await transactionClient.query(
          "UPDATE matches SET status = 'closed' WHERE user_a_id = $1 OR user_b_id = $1",
          [req.authUser.id]
        );
        await transactionClient.query(
          `INSERT INTO account_reuse_restrictions (email_hmac, expires_at)
           VALUES ($1, clock_timestamp() + INTERVAL '90 days')
           ON CONFLICT (email_hmac) DO UPDATE
           SET expires_at = GREATEST(account_reuse_restrictions.expires_at, EXCLUDED.expires_at)`,
          [accountReuseDigest]
        );
        return { deleted: true };
      }
    });
    clearSessionCookie(res);
    return res.status(204).end();
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    if (String(error?.message || '').startsWith('privacy_recovery_ledger_') ||
        String(error?.message || '').startsWith('privacy_recovery_operation_')) {
      console.error('Privacy recovery Ledger rejected account erasure:', error?.message || 'unknown error');
      return res.status(503).json({ error: 'privacy_recovery_ledger_unavailable' });
    }
    if ([
      'account_deletion_identity_changed_retry',
      'account_deletion_billing_state_changed_retry',
      'identity_l3_media_purge_unavailable',
      'provider_verification_document_purge_unavailable',
      'identity_verification_provider_purge_pending',
      'identity_verification_provider_purge_review_required',
      'identity_verification_provider_purge_unavailable'
    ].includes(error?.message)) {
      return res.status(409).json({ error: error.message });
    }
    console.error('Account deletion failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'account_deletion_failed' });
  } finally {
    if (client && safetyLockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [safetyLockKey]);
      } catch {
        client.release(new Error('safety_lock_release_failed'));
        client = null;
      }
    }
    if (client && checkoutLockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [checkoutLockKey]);
      } catch {
        client.release(new Error('checkout_lock_release_failed'));
        client = null;
      }
    }
    client?.release();
  }
});

app.get('/api/billing/status', requireSession, async (req, res) => {
  try {
    const read = await withActiveAccountRead(req.authUser.id, client => client.query(
      `SELECT p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime,
              u.paddle_customer_id, u.paddle_subscription_id, u.paddle_subscription_status,
              pca.status AS paddle_checkout_status, pca.plan AS paddle_checkout_plan
       FROM users u JOIN profiles p ON p.user_id = u.id
       LEFT JOIN paddle_checkout_attempts pca ON pca.user_id = u.id
       WHERE u.id = $1`,
      [req.authUser.id]
    ));
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    const user = read.value.rows[0];
    if (!user) return res.status(401).json({ error: 'account_not_active' });
    const trialEndsAt = user.female_trial_ends_at ? new Date(user.female_trial_ends_at) : null;
    const premiumUntil = user.premium_until ? new Date(user.premium_until) : null;
    const now = Date.now();
    const isTrialActive = user.gender === 'female' && trialEndsAt && trialEndsAt.getTime() > now;
    const hasTimedPremium = premiumUntil && premiumUntil.getTime() > now;
    const hasPremium = Boolean(hasTimedPremium);
    const paddlePlans = process.env.PADDLE_ENVIRONMENT === 'sandbox' && process.env.PADDLE_CLIENT_TOKEN?.startsWith('test_')
      ? [
          ...(process.env.PADDLE_PRICE_ID_1MONTH ? ['1month'] : []),
          ...(process.env.PADDLE_PRICE_ID_3MONTHS ? ['3months'] : []),
          ...(process.env.PADDLE_PRICE_ID_12MONTHS ? ['12months'] : [])
        ]
      : [];
    const paymentConfigured = Boolean(
      process.env.PADDLE_ENVIRONMENT === 'sandbox' &&
      process.env.PADDLE_API_KEY &&
      process.env.PADDLE_WEBHOOK_SECRET &&
      process.env.PADDLE_CLIENT_TOKEN?.startsWith('test_') &&
      paddlePlans.length
    );
    const note = paymentConfigured
      ? 'Paddle Sandbox is enabled; premium access changes only after a verified webhook. Sandbox does not collect real payments.'
      : 'Paddle Sandbox is not fully configured. No payment will be collected until its sandbox credentials and price IDs are configured.';
    return res.json({
      gender: user.gender, trialEndsAt: trialEndsAt?.toISOString() || null,
      premiumUntil: premiumUntil?.toISOString() || null,
      premiumLifetime: false,
      access: user.gender !== 'female' || isTrialActive || hasPremium ? 'full' : 'premium_required',
      trialActive: Boolean(isTrialActive), premiumActive: hasPremium,
      billingManageable: Boolean(user.paddle_customer_id),
      billingNeedsAttention: Boolean(user.paddle_subscription_id &&
        !['canceled', 'completed'].includes(String(user.paddle_subscription_status || '').toLowerCase())),
      pendingCheckoutStatus: user.paddle_checkout_status || null,
      pendingCheckoutPlan: user.paddle_checkout_plan || null,
      paymentConfigured, availablePlans: paddlePlans, note
    });
  } catch (error) {
    console.error('Billing status lookup failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'billing_status_unavailable' });
  }
});

app.get('/api/profiles/search', requireSession, async (req, res) => {
  const cleanFilter = (value, maxLength) => {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLocaleLowerCase() === 'all') return null;
    return trimmed.slice(0, maxLength);
  };

  const country = cleanFilter(req.query.country, 100);
  const city = cleanFilter(req.query.city, 120);
  const intent = cleanFilter(req.query.intent, 40);
  const familyFormat = cleanFilter(req.query.familyFormat, 40);
  const childrenFilter = cleanFilter(req.query.hasChildren, 10);
  const parseAge = value => value === undefined || value === '' ? null : Number.parseInt(String(value), 10);
  const minAge = parseAge(req.query.minAge);
  const maxAge = parseAge(req.query.maxAge);
  const minFinancialAlignment = req.query.minFinancialAlignment === undefined ? 0 : Number.parseInt(String(req.query.minFinancialAlignment), 10);
  if ((minAge !== null && (!Number.isInteger(minAge) || minAge < 18 || minAge > 120)) || (maxAge !== null && (!Number.isInteger(maxAge) || maxAge < 18 || maxAge > 120)) || (minAge !== null && maxAge !== null && minAge > maxAge) || !Number.isInteger(minFinancialAlignment) || minFinancialAlignment < 0 || minFinancialAlignment > 100) return res.status(400).json({ error: 'invalid_age_or_financial_alignment_filter' });
  if (intent && !['marriage_family', 'serious_relationship', 'family_without_marriage'].includes(intent)) {
    return res.status(400).json({ error: 'invalid_relationship_intent' });
  }

  if (familyFormat && !['marriage', 'cohabitation', 'open_to_both'].includes(familyFormat)) return res.status(400).json({ error: 'invalid_family_format' });
  if (childrenFilter !== null && !['true', 'false'].includes(childrenFilter)) return res.status(400).json({ error: 'invalid_children_filter' });

  const parsedLimit = Number.parseInt(String(req.query.limit ?? '20'), 10);
  const parsedOffset = Number.parseInt(String(req.query.offset ?? '0'), 10);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50 ||
      !Number.isInteger(parsedOffset) || parsedOffset < 0 || parsedOffset > 5000) {
    return res.status(400).json({ error: 'invalid_pagination' });
  }

  try {
    const searchSql = `SELECT
         p.user_id AS id,
         p.display_name AS "displayName",
         EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.birth_date))::int AS age,
         p.gender,
         p.country,
         p.city,
         p.bio,
         p.photo_urls AS "photoUrls",
         EXISTS (
           SELECT 1 FROM profile_voice_intros voice_intro
           JOIN profile_voice_intro_consents voice_consent
             ON voice_consent.user_id = voice_intro.user_id
            AND voice_consent.consent_version = ${VOICE_INTRO_CONSENT_VERSION}
            AND voice_consent.withdrawn_at IS NULL
           WHERE voice_intro.user_id = p.user_id AND voice_intro.review_status = 'approved'
         ) AS "voiceIntroAvailable",
         p.occupation,
         p.education,
         p.languages,
         p.relationship_intent AS "relationshipIntent",
         p.family_format AS "familyFormat",
         p.has_children AS "hasChildren",
         p.wants_children AS "wantsChildren",
         p.children_living_arrangement AS "childrenLivingArrangement",
         CASE
           WHEN candidate_assessment.answers IS NULL OR my_assessment.answers IS NULL THEN NULL
           ELSE ROUND(100.0 * (
             (CASE WHEN candidate_assessment.answers->>'relationshipGoal' = my_assessment.answers->>'relationshipGoal' THEN 2 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'children' = my_assessment.answers->>'children' THEN 2 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'financialModel' = my_assessment.answers->>'financialModel' THEN 3 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'lifestyleExpectation' = my_assessment.answers->>'lifestyleExpectation' THEN 1 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'gifts' = my_assessment.answers->>'gifts' THEN 1 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'household' = my_assessment.answers->>'household' THEN 1 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'fidelity' = my_assessment.answers->>'fidelity' THEN 2 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'conflictStyle' = my_assessment.answers->>'conflictStyle' THEN 1 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'honesty' = my_assessment.answers->>'honesty' THEN 2 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'trustRepair' = my_assessment.answers->>'trustRepair' THEN 2 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'conflictSafety' = my_assessment.answers->>'conflictSafety' THEN 3 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'debtTransparency' = my_assessment.answers->>'debtTransparency' THEN 2 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'substanceLifestyle' = my_assessment.answers->>'substanceLifestyle' THEN 1 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'relocation' = my_assessment.answers->>'relocation' THEN 1 ELSE 0 END) +
             (CASE WHEN candidate_assessment.answers->>'caregiving' = my_assessment.answers->>'caregiving' THEN 1 ELSE 0 END)
           ) / 25.0)::int
         END AS "compatibilityScore",
         candidate_assessment.answers AS assessment_answers,
         my_assessment.answers AS my_assessment_answers
       FROM profiles p
       JOIN users u ON u.id = p.user_id
       JOIN profiles me ON me.user_id = $1
       LEFT JOIN relationship_assessments candidate_assessment ON candidate_assessment.user_id = p.user_id AND candidate_assessment.assessment_version = ${ASSESSMENT_VERSION}
       LEFT JOIN relationship_assessments my_assessment ON my_assessment.user_id = me.user_id AND my_assessment.assessment_version = ${ASSESSMENT_VERSION}
       WHERE p.user_id <> $1
         AND p.gender <> me.gender
         AND p.is_visible = TRUE
         AND p.children_disclosure_confirmed_at IS NOT NULL
         AND p.has_children IS NOT NULL
         AND p.birth_date IS NOT NULL
         AND u.status = 'active'
         AND (p.gender <> 'male' OR EXISTS (
           SELECT 1 FROM identity_verifications iv
           WHERE iv.user_id = p.user_id AND iv.provider = 'didit'
             AND iv.status = 'verified' AND iv.provider_environment = 'live'
         ) AND identity_l3_has_active_approval(p.user_id))
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $1 AND b.blocked_id = p.user_id)
              OR (b.blocker_id = p.user_id AND b.blocked_id = $1)
         )
         AND NOT EXISTS (
           SELECT 1 FROM profile_passes skipped
           WHERE skipped.passer_id = $1 AND skipped.passed_user_id = p.user_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM likes prior_like
           WHERE prior_like.sender_id = $1 AND prior_like.target_id = p.user_id
         )
         AND ($2::text IS NULL OR p.country ILIKE '%' || $2 || '%')
         AND ($3::text IS NULL OR p.city ILIKE '%' || $3 || '%')
         AND ($4::text IS NULL OR p.relationship_intent = $4)
         AND ($10::text IS NULL OR p.family_format = $10 OR p.family_format = 'open_to_both')
         AND ($11::boolean IS NULL OR p.has_children = $11)
         AND EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.birth_date))::int BETWEEN COALESCE($7::int, 18) AND COALESCE($8::int, 120)
         AND ($9::int = 0 OR (candidate_assessment.answers IS NOT NULL AND my_assessment.answers IS NOT NULL AND (CASE WHEN candidate_assessment.answers->>'financialModel' = my_assessment.answers->>'financialModel' THEN 1 ELSE 0 END + CASE WHEN candidate_assessment.answers->>'lifestyleExpectation' = my_assessment.answers->>'lifestyleExpectation' THEN 1 ELSE 0 END + CASE WHEN candidate_assessment.answers->>'gifts' = my_assessment.answers->>'gifts' THEN 1 ELSE 0 END) * 100.0 / 3 >= ($9 - 0.5)))
       ORDER BY CASE WHEN EXISTS (
         SELECT 1
         FROM female_profile_exposures issued
         JOIN users quota_actor ON quota_actor.id = issued.user_id
         WHERE issued.user_id = $1
           AND issued.profile_user_id = p.user_id
           AND issued.exposure_date = $12::date
           AND quota_actor.status = 'active'
           AND COALESCE(quota_actor.premium_until <= statement_timestamp(), TRUE)
           AND COALESCE(quota_actor.female_trial_ends_at <= statement_timestamp(), TRUE)
       ) THEN 0 ELSE 1 END,
         "compatibilityScore" DESC NULLS LAST, p.updated_at DESC, p.user_id
       LIMIT $5 OFFSET $6`;
    const searchParams = [req.authUser.id, country, city, intent, parsedLimit + 1, parsedOffset, minAge, maxAge, minFinancialAlignment, familyFormat, childrenFilter === null ? null : childrenFilter === 'true'];
    let client;
    let result;
    let hasMoreIssuedCandidates = false;
    try {
      client = await pool.connect();
      let attempt = 0;
      while (true) {
      hasMoreIssuedCandidates = false;
      await client.query('BEGIN');
      // Capture the ordering date before preview. A lock wait across UTC
      // midnight invalidates the preview candidate set and requires a retry.
      const previewDateResult = await client.query(
        `SELECT (${FEMALE_POLICY_CLOCK_SQL} AT TIME ZONE 'UTC')::date AS exposure_date`
      );
      const previewDate = previewDateResult.rows[0].exposure_date;
      // Preview the exact page, then lock the requester and every candidate in
      // one globally sorted set. Re-run the query after locks so a concurrent
      // deletion, profile change, like/pass or block cannot leak stale results.
      const preview = await client.query(searchSql, [...searchParams, previewDate]);
      const candidateIds = preview.rows.map(profile => profile.id);
      await acquireGiftSafetyUserLocks(client, req.authUser.id, ...candidateIds);
      const actor = await client.query(
        "SELECT u.id, p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.id = $1 AND u.status = 'active' FOR SHARE OF u, p",
        [req.authUser.id]
      );
      if (!actor.rowCount) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'account_not_active' });
      }
      const actorUser = actor.rows[0];
      const lockedDateResult = await client.query(
        `SELECT policy_now, (policy_now AT TIME ZONE 'UTC')::date AS exposure_date
         FROM (SELECT ${FEMALE_POLICY_CLOCK_SQL} AS policy_now) AS policy_clock`
      );
      const lockedExposureDate = lockedDateResult.rows[0].exposure_date;
      const actorIsFreeTierAtLock = actorUser.gender === 'female' &&
        !hasFemalePremiumAccess(actorUser, new Date(lockedDateResult.rows[0].policy_now).getTime());
      if (actorIsFreeTierAtLock && String(lockedExposureDate) !== String(previewDate)) {
        await client.query('ROLLBACK');
        if (attempt >= 2) {
          throw new Error('Discovery UTC date changed repeatedly while acquiring account locks');
        }
        attempt += 1;
        continue;
      }
      const lockedPreview = await client.query(searchSql, [...searchParams, previewDate]);
      const lockedCandidateIds = lockedPreview.rows.map(profile => String(profile.id).toLowerCase());
      const previewCandidateIds = candidateIds.map(profileId => String(profileId).toLowerCase());
      if (lockedCandidateIds.length !== previewCandidateIds.length ||
          lockedCandidateIds.some((profileId, index) => profileId !== previewCandidateIds[index])) {
        await client.query('ROLLBACK');
        if (attempt >= 2) {
          throw new Error('Discovery candidate page changed repeatedly while acquiring account locks');
        }
        attempt += 1;
        continue;
      }
      const finalSql = searchSql.replace(
        '       ORDER BY',
        '         AND p.user_id = ANY($13::uuid[])\n       ORDER BY'
      );
      const lockedSearchParams = [...searchParams, previewDate];
      lockedSearchParams[5] = 0; // candidateIds already represent the requested page after OFFSET.
      result = await client.query(finalSql, [...lockedSearchParams, candidateIds]);
      result.hasMoreCandidates = result.rows.length > parsedLimit;
      const exposureDate = lockedExposureDate;
      let dailyQuota = null;
      if (actorIsFreeTierAtLock) {
        await client.query(
          `DELETE FROM female_profile_exposures
           WHERE user_id = $1 AND exposure_date < $2::date`,
          [req.authUser.id, exposureDate]
        );
        const usage = await client.query(
          `SELECT COUNT(*)::int AS used
           FROM female_profile_exposures
           WHERE user_id = $1 AND exposure_date = $2::date`,
          [req.authUser.id, exposureDate]
        );
        const usedBefore = Number(usage.rows[0]?.used || 0);
        const alreadyIssuedResult = await client.query(
          `SELECT profile_user_id
           FROM female_profile_exposures
           WHERE user_id = $1 AND exposure_date = $2::date`,
          [req.authUser.id, exposureDate]
        );
        const alreadyIssued = new Set(alreadyIssuedResult.rows.map(row => String(row.profile_user_id).toLowerCase()));
        hasMoreIssuedCandidates = result.rows.length > parsedLimit &&
          alreadyIssued.has(String(result.rows[parsedLimit].id).toLowerCase());
        const pageRows = result.rows.slice(0, parsedLimit);
        const selectedRows = [];
        let newlyIssued = 0;
        for (const profile of pageRows) {
          const profileId = String(profile.id).toLowerCase();
          if (alreadyIssued.has(profileId)) {
            selectedRows.push(profile);
            continue;
          }
          if (usedBefore + newlyIssued >= FEMALE_FREE_DAILY_PROFILE_LIMIT) continue;
          const exposure = await client.query(
            `INSERT INTO female_profile_exposures (user_id, profile_user_id, exposure_date)
             VALUES ($1, $2, $3::date)
             ON CONFLICT (user_id, exposure_date, profile_user_id) DO NOTHING
             RETURNING profile_user_id`,
            [req.authUser.id, profile.id, exposureDate]
          );
          if (exposure.rowCount) {
            selectedRows.push(profile);
            newlyIssued += 1;
            alreadyIssued.add(profileId);
          }
        }
        result.rows = selectedRows;
        dailyQuota = {
          limit: FEMALE_FREE_DAILY_PROFILE_LIMIT,
          used: usedBefore + newlyIssued,
          remaining: remainingFemaleDailyProfiles(usedBefore + newlyIssued),
          timezone: 'UTC'
        };
      }
      result.dailyQuota = dailyQuota;
      const finalPolicyClock = await client.query(
        `SELECT policy_now, (policy_now AT TIME ZONE 'UTC')::date AS exposure_date
         FROM (SELECT ${FEMALE_POLICY_CLOCK_SQL} AS policy_now) AS policy_clock`
      );
      const actorIsFreeTierAtCommit = actorUser.gender === 'female' &&
        !hasFemalePremiumAccess(actorUser, new Date(finalPolicyClock.rows[0].policy_now).getTime());
      if (actorIsFreeTierAtCommit !== actorIsFreeTierAtLock ||
          (actorIsFreeTierAtCommit && String(finalPolicyClock.rows[0].exposure_date) !== String(exposureDate))) {
        await client.query('ROLLBACK');
        if (attempt >= 2) {
          throw new Error('Discovery quota date or entitlement changed repeatedly before commit');
        }
        attempt += 1;
        continue;
      }
      await client.query('COMMIT');
      break;
      }
    } catch (error) {
      if (client && !await rollbackPooledTransaction(client)) client = null;
      throw error;
    } finally {
      client?.release();
    }
    const hasMore = result.dailyQuota
      ? (result.dailyQuota.remaining > 0 && result.hasMoreCandidates) || hasMoreIssuedCandidates
      : result.rows.length > parsedLimit;
    const profiles = result.rows.slice(0, parsedLimit).map(profile => {
      const { assessment_answers: candidateAnswers, my_assessment_answers: myAnswers, ...publicProfile } = profile;
      const assessmentsValid = isValidAssessment(candidateAnswers) && isValidAssessment(myAnswers);
      const alignment = assessmentsValid ? financialAlignment(myAnswers, candidateAnswers).score : null;
      const compatibilityExplanation = assessmentsValid
        ? explainAssessmentCompatibility(myAnswers, candidateAnswers)
        : null;
      return {
        ...publicProfile,
        compatibilityScore: compatibilityExplanation?.score ?? null,
        financialAlignment: alignment,
        compatibilityExplanation
      };
    });
    return res.json({
      profiles,
      pagination: { limit: parsedLimit, offset: parsedOffset, hasMore },
      ...(result.dailyQuota ? { dailyQuota: result.dailyQuota } : {})
    });
  } catch (error) {
    console.error('Profile search failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'profile_search_failed' });
  }
});

function isUuid(value) {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
}

function isSafePhotoUrl(value) {
  // Profile photos must be uploaded through the sanitizer and private asset store.
  // External URLs bypass image decoding, metadata stripping, access control, and review.
  return typeof value === 'string' &&
    value.trim() === value &&
    /^\/api\/photos\/[a-f0-9-]{36}$/i.test(value);
}

app.post('/api/photos', validateRequestOrigin, requireSession, profileActionLimiter, express.raw({ type: ['image/jpeg', 'image/png'], limit: '8mb' }), async (req, res) => {
  if (process.env.NODE_ENV === 'production' && !process.env.PHOTO_STORAGE_DIR) return res.status(503).json({ error: 'photo_storage_not_configured' });
  let clean;
  try { clean = await sanitizeProfileImage(req.body); }
  catch (error) { const code=error instanceof Error?error.message:'invalid_image'; return res.status(code==='image_too_large'?413:400).json({error:code}); }
  const id=randomUUID(), filePath=path.join(photoStorageDir,id+'.'+clean.extension), photoUrl='/api/photos/'+id;
  const moderation = await moderateProfilePhoto(clean.buffer);
  if (moderation.status === 'rejected') {
    try {
      await pool.query(
        'INSERT INTO moderation_audit_log (action,target_type,target_id,reason,details) VALUES ($1,$2,$3,$4,$5::jsonb)',
        ['photo_ai_rejected', 'photo_upload', id, moderation.reason, JSON.stringify({ userId: req.authUser.id, engine: moderation.engine, confidence: moderation.confidence, flags: moderation.flags })]
      );
    } catch (error) {
      console.error('Photo moderation audit failed:', error?.message || 'unknown error');
      return res.status(503).json({ error: 'photo_moderation_audit_unavailable' });
    }
    return res.status(422).json({ error: 'photo_rejected_by_automated_review' });
  }
  let client, fileWriteCompleted=false, commitAttempted=false, uploadLockHeld=false;
  const uploadLockKey = 'private-media-upload:private_photo:' + id;
  try {
    client=await pool.connect();
    uploadLockHeld = true; // acquisition acknowledgement can be lost after the server grants the lock.
    await acquirePrivateMediaObjectLock(client, 'private_photo', id);
    await client.query('BEGIN');
    // Serialize uploads with account deletion and reject requests authenticated
    // before deletion that only reach this transaction after the account closes.
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const profile=await client.query(
      `SELECT p.photo_urls
       FROM profiles p JOIN users u ON u.id = p.user_id
       WHERE p.user_id = $1 AND u.status = 'active'
       FOR UPDATE OF p, u`,
      [req.authUser.id]
    );
    if(!profile.rows[0]){await client.query('ROLLBACK');return res.status(404).json({error:'profile_not_found'});}
    if((profile.rows[0].photo_urls||[]).length>=6){await client.query('ROLLBACK');return res.status(400).json({error:'photo_limit_reached'});}
    const photoRoot = await ensurePrivateMediaStorageRoot(photoStorageDir, { create: true });
    await writePrivateMediaFileDurably({
      filePath, storageRoot: photoRoot, mediaKind: 'private_photo', bytes: clean.buffer
    });
    // Only claim ownership after O_EXCL publication succeeds. If the helper
    // rejects EEXIST, outer rollback must never unlink the pre-existing object.
    fileWriteCompleted = true;
    await client.query('INSERT INTO photo_assets (id,user_id,storage_path,mime_type,byte_size,width,height,review_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',[id,req.authUser.id,filePath,clean.mimeType,clean.buffer.length,clean.width,clean.height,moderation.status]);
    if (moderation.status === 'approved') await client.query('INSERT INTO moderation_audit_log (action,target_type,target_id,reason,details) VALUES ($1,$2,$3,$4,$5::jsonb)', ['photo_ai_approved', 'photo', id, moderation.reason, JSON.stringify({ userId: req.authUser.id, engine: moderation.engine, confidence: moderation.confidence, flags: moderation.flags })]);
    await client.query("UPDATE profiles SET photo_urls=COALESCE(photo_urls,'{}') || ARRAY[$2]::text[],updated_at=statement_timestamp() WHERE user_id=$1",[req.authUser.id,photoUrl]);
    commitAttempted = true;
    await client.query('COMMIT');
    return res.status(201).json({photoUrl,mimeType:clean.mimeType,width:clean.width,height:clean.height,reviewStatus:moderation.status,moderationEngine:moderation.engine});
  } catch(error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    const cleanup = await cleanupPrivateMediaUploadAfterFailure({
      fileWriteCompleted, commitAttempted, filePath, unlinkFile: unlink
    });
    if (cleanup === 'retained_commit_outcome_unknown') {
      console.warn('Photo upload file retained for operator orphan reconciliation');
    } else if (cleanup === 'cleanup_failed') {
      console.error('Photo upload rollback cleanup failed');
    }
    console.error('Photo upload failed:',error?.message||'unknown error');
    return res.status(500).json({error:'photo_upload_failed'});
  } finally {
    if (client && uploadLockHeld) {
      try { await releasePrivateMediaObjectLock(client, uploadLockKey); }
      catch (error) { client.release(error); client = null; }
    }
    client?.release();
  }
});

app.put('/api/profiles/me/voice-intro', validateRequestOrigin, requireSession, profileActionLimiter,
  express.raw({ type: ['audio/mp4', 'audio/aac', 'audio/x-m4a'], limit: '2mb' }), async (req, res) => {
    if (!isCurrentVoiceIntroConsentVersion(req.get('x-vow-voice-intro-consent-version')) ||
        req.get('x-vow-voice-intro-consent') !== 'granted') {
      return res.status(428).json({ error: 'voice_intro_consent_required', consentVersion: VOICE_INTRO_CONSENT_VERSION });
    }
    if (process.env.NODE_ENV === 'production' && (!process.env.VOICE_INTRO_STORAGE_DIR || (!process.env.VOICE_INTRO_ENCRYPTION_KEY && !process.env.VOICE_INTRO_KEYRING))) {
      return res.status(503).json({ error: 'voice_intro_storage_not_configured' });
    }
    const key = parseVoiceIntroEncryptionKeyring();
    if (!key) return res.status(503).json({ error: 'voice_intro_encryption_not_configured' });
    let media;
    try {
      media = await validateVoiceIntro(req.body, req.headers['content-type']);
    } catch (error) {
      const code = error instanceof Error ? error.message : 'invalid_voice_intro';
      return res.status(code === 'voice_intro_too_large' ? 413 : 400).json({ error: code });
    }
    const id = randomUUID();
    const filePath = path.join(voiceIntroStorageDir, id + '.enc');
    const encrypted = encryptVoiceIntro(req.body, key);
    let client;
    let fileWriteCompleted = false;
    let commitAttempted = false;
    let uploadLockHeld = false;
    const uploadLockKey = 'private-media-upload:private_voice_intro:' + id;
    try {
      client = await pool.connect();
      uploadLockHeld = true; // acquisition acknowledgement can be lost after the server grants the lock.
      await acquirePrivateMediaObjectLock(client, 'private_voice_intro', id);
      await client.query('BEGIN');
      await acquireGiftSafetyUserLocks(client, req.authUser.id);
      const profile = await client.query(
        `SELECT p.user_id FROM profiles p JOIN users u ON u.id = p.user_id
         WHERE p.user_id = $1 AND u.status = 'active' FOR UPDATE OF p, u`,
        [req.authUser.id]
      );
      if (!profile.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'profile_not_found' });
      }
      await client.query(
        `INSERT INTO profile_voice_intro_consents
           (user_id, consent_version, granted_at, withdrawn_at, updated_at)
         VALUES ($1, $2, statement_timestamp(), NULL, statement_timestamp())
         ON CONFLICT (user_id) DO UPDATE SET
           consent_version = EXCLUDED.consent_version,
           granted_at = statement_timestamp(), withdrawn_at = NULL,
           updated_at = statement_timestamp()`,
        [req.authUser.id, VOICE_INTRO_CONSENT_VERSION]
      );
      await client.query(
        `INSERT INTO profile_voice_intro_consent_events
           (user_id, actor_user_id, event_type, consent_version, occurred_at)
         SELECT user_id, user_id, 'granted', consent_version, granted_at
         FROM profile_voice_intro_consents WHERE user_id = $1 AND consent_version = $2`,
        [req.authUser.id, VOICE_INTRO_CONSENT_VERSION]
      );
      const previous = await client.query(
        'SELECT storage_path FROM profile_voice_intros WHERE user_id = $1 FOR UPDATE',
        [req.authUser.id]
      );
      await ensurePrivateVoiceIntroStorageDirectory();
      await writePrivateMediaFileDurably({
        filePath, storageRoot: voiceIntroStorageDir, mediaKind: 'private_voice_intro', bytes: encrypted
      });
      // The helper owns partial-write cleanup; outer cleanup owns only a file
      // whose exclusive durable publication returned successfully.
      fileWriteCompleted = true;
      if (previous.rows[0]?.storage_path) {
        await queuePrivateVoiceIntroPurges(client, [previous.rows[0].storage_path]);
      }
      await client.query(
        `INSERT INTO profile_voice_intros
           (id, user_id, storage_path, mime_type, byte_size, duration_ms, review_status)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending')
         ON CONFLICT (user_id) DO UPDATE SET
           id = EXCLUDED.id, storage_path = EXCLUDED.storage_path,
           mime_type = EXCLUDED.mime_type, byte_size = EXCLUDED.byte_size,
           duration_ms = EXCLUDED.duration_ms, review_status = 'pending',
           reviewed_at = NULL, reviewer_id = NULL, review_reason = NULL,
           created_at = statement_timestamp(), updated_at = statement_timestamp()`,
        [id, req.authUser.id, filePath, media.mimeType, media.byteSize, media.durationMs]
      );
      commitAttempted = true;
      await client.query('COMMIT');
      return res.status(201).json({ voiceIntro: { id, status: 'pending', durationMs: media.durationMs } });
    } catch (error) {
      if (client && !await rollbackPooledTransaction(client)) client = null;
      const cleanup = await cleanupPrivateMediaUploadAfterFailure({
        fileWriteCompleted, commitAttempted, filePath, unlinkFile: unlink
      });
      if (cleanup === 'retained_commit_outcome_unknown') {
        console.warn('Voice intro upload file retained for operator orphan reconciliation');
      } else if (cleanup === 'cleanup_failed') {
        console.error('Voice intro upload rollback cleanup failed');
      }
      console.error('Voice intro upload failed:', error?.message || 'unknown error');
      return res.status(500).json({ error: 'voice_intro_upload_failed' });
    } finally {
      if (client && uploadLockHeld) {
        try { await releasePrivateMediaObjectLock(client, uploadLockKey); }
        catch (error) { client.release(error); client = null; }
      }
      client?.release();
    }
  });

app.get('/api/profiles/me/voice-intro', profileActionLimiter, requireSession, async (req, res) => {
  const key = parseVoiceIntroEncryptionKeyring();
  if (!key) return res.status(503).json({ error: 'voice_intro_encryption_not_configured' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const result = await client.query(
      `SELECT a.storage_path AS "storagePath", a.mime_type AS "mimeType"
       FROM profile_voice_intros a
       JOIN profile_voice_intro_consents c ON c.user_id = a.user_id
       WHERE a.user_id = $1 AND c.consent_version = $2 AND c.withdrawn_at IS NULL`,

      [req.authUser.id, VOICE_INTRO_CONSENT_VERSION]
    );
    const asset = result.rows[0];
    if (!asset) {
      await client.query('ROLLBACK');
      return res.status(404).end();
    }
    await ensurePrivateVoiceIntroStorageDirectory();
    const encrypted = await readFile(resolvePrivateVoiceIntroPath(asset.storagePath, voiceIntroStorageDir));
    const bytes = decryptVoiceIntro(encrypted, key);
    await client.query('COMMIT');
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Content-Length', bytes.length);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(bytes);
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    if (error?.code === 'ENOENT') return res.status(404).end();
    console.error('Voice intro read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'voice_intro_read_failed' });
  } finally {
    client?.release();
  }
});

app.delete('/api/profiles/me/voice-intro', validateRequestOrigin, requireSession, profileActionLimiter, async (req, res) => {
  const userId = req.authUser.id;

  try {
    // Read the consent grant and the current clip without holding locks while
    // one or more independent Ledger acknowledgements are requested.
    const preflight = await pool.query(
      `SELECT u.id AS active_user_id,
              c.consent_version, c.granted_at::text AS consent_granted_at,
              c.withdrawn_at::text AS consent_withdrawn_at,
              a.id AS clip_id, a.storage_path, a.created_at::text AS clip_created_at
         FROM users u
         LEFT JOIN profile_voice_intro_consents c ON c.user_id = u.id
         LEFT JOIN profile_voice_intros a ON a.user_id = u.id
        WHERE u.id = $1 AND u.status = 'active'`,
      [userId]
    );
    if (!preflight.rows[0]) return res.status(401).json({ error: 'account_not_active' });
    const snapshot = preflight.rows[0];
    const expectedConsent = snapshot.consent_version == null ? null : {
      consent_version: snapshot.consent_version,
      granted_at: snapshot.consent_granted_at,
      withdrawn_at: snapshot.consent_withdrawn_at
    };
    const expectedClip = snapshot.clip_id == null ? null : {
      id: snapshot.clip_id,
      storage_path: snapshot.storage_path,
      created_at: snapshot.clip_created_at
    };
    const consentWasActive = Boolean(expectedConsent && !expectedConsent.withdrawn_at);
    const operations = [];

    if (expectedClip) {
      operations.push({
        operationId: derivePrivacyRecoveryOperationId({
          eventType: 'voice_intro_erasure_requested',
          userId,
          resourceId: expectedClip.id,
          generation: expectedClip.created_at
        }),
        event: {
          eventType: 'voice_intro_erasure_requested',
          userId,
          resourceId: expectedClip.id
        }
      });
    }
    if (consentWasActive) {
      if (typeof expectedConsent.granted_at !== 'string' ||
          expectedConsent.granted_at.length === 0 || expectedConsent.granted_at.length > 64 ||
          !Number.isSafeInteger(Number(expectedConsent.consent_version))) {
        throw new Error('voice_intro_consent_lifecycle_invalid');
      }
      operations.push({
        operationId: derivePrivacyRecoveryOperationId({
          eventType: 'voice_intro_consent_withdrawn',
          userId,
          resourceId: 'voice-intro-consent',
          generation: `${expectedConsent.consent_version}:${expectedConsent.granted_at}`
        }),
        event: { eventType: 'voice_intro_consent_withdrawn', userId }
      });
    }

    if (operations.length === 0) return res.status(204).end();

    const applyErasure = async transactionClient => {
      // Upload/grant uses this same user safety lock. Revalidate the complete
      // clip + consent snapshot after every event has been acknowledged.
      await acquireGiftSafetyUserLocks(transactionClient, userId);
      const account = await transactionClient.query(
        "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR UPDATE",
        [userId]
      );
      if (!account.rowCount) throw new Error('account_not_active');

      const currentConsentResult = await transactionClient.query(
        `SELECT consent_version, granted_at::text AS granted_at,
                withdrawn_at::text AS withdrawn_at
           FROM profile_voice_intro_consents WHERE user_id = $1 FOR UPDATE`,
        [userId]
      );
      const currentConsent = currentConsentResult.rows[0] || null;
      const sameConsent = expectedConsent === null
        ? currentConsent === null
        : Boolean(currentConsent &&
            currentConsent.consent_version === expectedConsent.consent_version &&
            currentConsent.granted_at === expectedConsent.granted_at &&
            currentConsent.withdrawn_at === expectedConsent.withdrawn_at);
      if (!sameConsent) throw new Error('voice_intro_state_changed_retry');

      const currentClipResult = await transactionClient.query(
        `SELECT id, storage_path, created_at::text AS created_at
           FROM profile_voice_intros WHERE user_id = $1 FOR UPDATE`,
        [userId]
      );
      const currentClip = currentClipResult.rows[0] || null;
      const sameClip = expectedClip === null
        ? currentClip === null
        : Boolean(currentClip &&
            currentClip.id === expectedClip.id &&
            currentClip.storage_path === expectedClip.storage_path &&
            currentClip.created_at === expectedClip.created_at);
      if (!sameClip) throw new Error('voice_intro_state_changed_retry');

      if (consentWasActive) {
        const withdrawn = await transactionClient.query(
          `UPDATE profile_voice_intro_consents
              SET withdrawn_at = statement_timestamp(), updated_at = statement_timestamp()
            WHERE user_id = $1 AND withdrawn_at IS NULL
            RETURNING consent_version, withdrawn_at::text AS withdrawn_at`,
          [userId]
        );
        if (withdrawn.rowCount !== 1) throw new Error('voice_intro_state_changed_retry');
        await transactionClient.query(
          `INSERT INTO profile_voice_intro_consent_events
             (user_id, actor_user_id, event_type, consent_version, occurred_at)
           VALUES ($1, $1, 'withdrawn', $2, $3)`,
          [userId, withdrawn.rows[0].consent_version, withdrawn.rows[0].withdrawn_at]
        );
      }

      if (currentClip) {
        await queuePrivateVoiceIntroPurges(transactionClient, [currentClip.storage_path]);
        await transactionClient.query(
          'DELETE FROM profile_voice_intros WHERE user_id = $1 AND id = $2',
          [userId, currentClip.id]
        );
      }
      return { erased: Boolean(currentClip), consentWithdrawn: consentWasActive };
    };

    await runAckGatedPrivacyRecoveryBatch({
      pool,
      operations,
      apply: applyErasure
    });
    return res.status(204).end();
  } catch (error) {
    if (error?.message === 'voice_intro_state_changed_retry') {
      return res.status(409).json({ error: 'voice_intro_state_changed_retry' });
    }
    if (error?.message === 'account_not_active') {
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (error?.message === 'identity_l3_consent_lifecycle_missing_reconciliation_required') {
      console.error('L3 consent withdrawal requires lifecycle reconciliation:', error.message);
      return res.status(503).json({ error: 'identity_l3_consent_lifecycle_reconciliation_required' });
    }
    if (String(error?.message || '').startsWith('privacy_recovery_ledger_') ||
        String(error?.message || '').startsWith('privacy_recovery_operation_')) {
      console.error('Privacy recovery ledger rejected voice intro erasure:', error?.message || 'unknown error');
      return res.status(503).json({ error: 'privacy_recovery_ledger_unavailable' });
    }
    console.error('Voice intro delete failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'voice_intro_delete_failed' });
  }
});

app.get('/api/profiles/:userId/voice-intro', profileActionLimiter, requireSession, async (req, res) => {
  if (!isUuid(req.params.userId) || req.params.userId === req.authUser.id) return res.status(404).end();
  const key = parseVoiceIntroEncryptionKeyring();
  if (!key) return res.status(503).json({ error: 'voice_intro_encryption_not_configured' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id, req.params.userId);
    const viewerIdentity = await client.query(
      `SELECT p.gender, iv.status AS identity_status,
              iv.provider_environment AS identity_environment,
              l3.status AS l3_status, l3.expires_at AS l3_expires_at
       FROM profiles p
       JOIN users u ON u.id = p.user_id AND u.status = 'active'
       LEFT JOIN identity_verifications iv ON iv.user_id = p.user_id
       LEFT JOIN LATERAL identity_l3_current_decision(p.user_id) l3 ON TRUE
       WHERE p.user_id = $1 FOR SHARE OF p, u`,
      [req.authUser.id]
    );
    const viewer = viewerIdentity.rows[0];
    if (!viewer || !canIdentityInteract({
      gender: viewer.gender,
      status: viewer.identity_status,
      environment: viewer.identity_environment,
      l3Status: viewer.l3_status,
      l3ExpiresAt: viewer.l3_expires_at
    })) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'identity_verification_required', requiredLevel: 'L2_AND_L3' });
    }
    const viewerExposurePolicy = await captureFemaleExposurePolicy(client, req.authUser);
    if (viewerExposurePolicy.isFreeTier) {
      const issued = await client.query(
        `SELECT 1 FROM female_profile_exposures
         WHERE user_id = $1 AND profile_user_id = $2 AND exposure_date = $3::date`,
        [req.authUser.id, req.params.userId, viewerExposurePolicy.exposureDate]
      );
      if (!issued.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).end();
      }
    }
    const result = await client.query(
      `SELECT a.storage_path AS "storagePath", a.mime_type AS "mimeType"
       FROM profile_voice_intros a
       JOIN profiles owner_profile ON owner_profile.user_id = a.user_id
       JOIN users owner ON owner.id = a.user_id AND owner.status = 'active'
       JOIN profiles viewer_profile ON viewer_profile.user_id = $2
       JOIN users viewer ON viewer.id = $2 AND viewer.status = 'active'
       JOIN profile_voice_intro_consents consent ON consent.user_id = a.user_id
       WHERE a.user_id = $1 AND a.review_status = 'approved'
         AND consent.consent_version = $3 AND consent.withdrawn_at IS NULL
         AND owner_profile.gender <> viewer_profile.gender
         AND owner_profile.birth_date IS NOT NULL
         AND owner_profile.children_disclosure_confirmed_at IS NOT NULL
         AND owner_profile.has_children IS NOT NULL
         AND owner_profile.is_visible = TRUE
         AND (owner_profile.gender <> 'male' OR (
           EXISTS (SELECT 1 FROM identity_verifications iv
                   WHERE iv.user_id = owner.id AND iv.provider = 'didit'
                     AND iv.status = 'verified' AND iv.provider_environment = 'live')
           AND identity_l3_has_active_approval(owner.id)
         ))
         AND (viewer_profile.gender <> 'male' OR (
           EXISTS (SELECT 1 FROM identity_verifications iv
                   WHERE iv.user_id = viewer.id AND iv.provider = 'didit'
                     AND iv.status = 'verified' AND iv.provider_environment = 'live')
           AND identity_l3_has_active_approval(viewer.id)
         ))
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = viewer.id AND b.blocked_id = owner.id)
              OR (b.blocker_id = owner.id AND b.blocked_id = viewer.id)
         )
         AND NOT EXISTS (
           SELECT 1 FROM profile_passes skipped
           WHERE skipped.passer_id = viewer.id AND skipped.passed_user_id = owner.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM likes prior_like
           WHERE prior_like.sender_id = viewer.id AND prior_like.target_id = owner.id
         )
       LIMIT 1`,
      [req.params.userId, req.authUser.id, VOICE_INTRO_CONSENT_VERSION]
    );
    const asset = result.rows[0];
    if (!asset) {
      await client.query('ROLLBACK');
      return res.status(404).end();
    }
    const encrypted = await readFile(resolvePrivateVoiceIntroPath(asset.storagePath, voiceIntroStorageDir));
    const bytes = decryptVoiceIntro(encrypted, key);
    await client.query('COMMIT');
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Content-Length', bytes.length);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(bytes);
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    if (error?.code === 'ENOENT') return res.status(404).end();
    console.error('Public voice intro read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'voice_intro_read_failed' });
  } finally {
    client?.release();
  }
});

app.get('/api/photos/:photoId', requireSession, async (req,res) => {
  if(!isUuid(req.params.photoId)) return res.status(404).end();
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const owner = await client.query('SELECT user_id, review_status FROM photo_assets WHERE id = $1', [req.params.photoId]);
    if (!owner.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).end();
    }
    // Serialize authorization, audit and the complete private-file read with
    // account deletion and pair blocking. Keep the transaction open until the
    // bytes are loaded so deletion cannot unlink the file after authorization.
    const ownerId = owner.rows[0].user_id;
    await acquireGiftSafetyUserLocks(client, req.authUser.id, ownerId);
    const viewer = await client.query(
      "SELECT role FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!viewer.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(401).end();
    }
    const moderatorAccess = canModeratorViewPendingPhoto({
      role: viewer.rows[0].role,
      viewerId: req.authUser.id,
      ownerId,
      reviewStatus: owner.rows[0].review_status
    });
    const result=await client.query(
      `SELECT a.storage_path AS "storagePath",a.mime_type AS "mimeType"
       FROM photo_assets a JOIN profiles p ON p.user_id=a.user_id JOIN users u ON u.id=a.user_id
       WHERE a.id=$1 AND u.status='active'
         AND ('/api/photos/' || a.id::text)=ANY(COALESCE(p.photo_urls,'{}'))
         AND (a.user_id=$2 OR ($3::boolean AND a.review_status='pending') OR (a.review_status='approved' AND p.is_visible=TRUE AND (p.gender <> 'male' OR EXISTS (SELECT 1 FROM identity_verifications iv WHERE iv.user_id = p.user_id AND iv.provider = 'didit' AND iv.status = 'verified' AND iv.provider_environment = 'live') AND identity_l3_has_active_approval(p.user_id)) AND NOT EXISTS (
           SELECT 1 FROM user_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=a.user_id) OR (b.blocker_id=a.user_id AND b.blocked_id=$2)
         ))) LIMIT 1`,
      [req.params.photoId,req.authUser.id,moderatorAccess]
    );
    const asset=result.rows[0];
    if(!asset) {
      await client.query('ROLLBACK');
      return res.status(404).end();
    }
    if (moderatorAccess) {
      await client.query(
        'INSERT INTO moderation_audit_log (moderator_id, action, target_type, target_id, details) VALUES ($1, $2, $3, $4, $5::jsonb)',
        [req.authUser.id, 'photo_media_viewed', 'photo_asset', req.params.photoId, JSON.stringify({ userId: ownerId })]
      );
    }
    const bytes=await readFile(asset.storagePath);
    await client.query('COMMIT');
    res.setHeader('Content-Type',asset.mimeType);res.setHeader('Content-Length',bytes.length);
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cross-Origin-Resource-Policy','same-site');
    res.setHeader('Cache-Control','private, no-store');return res.send(bytes);
  } catch(error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    if(error?.code==='ENOENT') return res.status(404).end();
    console.error('Photo read failed:',error?.message||'unknown error');return res.status(500).json({error:'photo_read_failed'});
  } finally {
    client?.release();
  }
});

app.get('/api/assessment', requireSession, async (req, res) => {
  try {
    const read = await withActiveAccountRead(req.authUser.id, client => client.query('SELECT answers, dealbreakers, assessment_version AS "assessmentVersion", completed_at AS "completedAt", updated_at AS "updatedAt" FROM relationship_assessments WHERE user_id = $1', [req.authUser.id]));
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    return res.json({ assessment: read.value.rows[0] || null, version: ASSESSMENT_VERSION });
  } catch (error) {
    console.error('Assessment read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'assessment_read_failed' });
  }
});

app.put('/api/assessment', validateRequestOrigin, requireSession, async (req, res) => {
  const answers = req.body?.answers;
  const hasDealbreakers = Boolean(req.body && Object.prototype.hasOwnProperty.call(req.body, 'dealbreakers'));
  const dealbreakers = hasDealbreakers ? req.body.dealbreakers : [];
  if (!isValidAssessment(answers)) return res.status(400).json({ error: 'assessment_answers_incomplete_or_invalid' });
  if (hasDealbreakers && !isValidDealbreakers(dealbreakers)) return res.status(400).json({ error: 'assessment_dealbreakers_invalid' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const active = await client.query("SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE", [req.authUser.id]);
    if (!active.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    const result = await client.query(
      'INSERT INTO relationship_assessments (user_id, answers, dealbreakers, assessment_version, completed_at, updated_at) VALUES ($1, $2::jsonb, COALESCE($3::jsonb, \'[]\'::jsonb), $4, statement_timestamp(), statement_timestamp()) ON CONFLICT (user_id) DO UPDATE SET answers = EXCLUDED.answers, dealbreakers = CASE WHEN $5::boolean THEN EXCLUDED.dealbreakers ELSE relationship_assessments.dealbreakers END, assessment_version = EXCLUDED.assessment_version, completed_at = statement_timestamp(), updated_at = statement_timestamp() RETURNING answers, dealbreakers, assessment_version AS "assessmentVersion", completed_at AS "completedAt", updated_at AS "updatedAt"',
      [req.authUser.id, JSON.stringify(answers), hasDealbreakers ? JSON.stringify(dealbreakers) : null, ASSESSMENT_VERSION, hasDealbreakers]
    );
    await client.query('COMMIT');
    return res.json({ assessment: result.rows[0] });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Assessment save failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'assessment_save_failed' });
  } finally {
    client?.release();
  }
});

app.delete('/api/assessment', validateRequestOrigin, requireSession, async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const active = await client.query("SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE", [req.authUser.id]);
    if (!active.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    await client.query('DELETE FROM relationship_assessments WHERE user_id = $1', [req.authUser.id]);
    await client.query('COMMIT');
    return res.status(204).end();
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Assessment delete failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'assessment_delete_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/identity/didit/session', validateRequestOrigin, requireSession, profileActionLimiter, async (req, res) => {
  if (!isDiditConfigured()) return res.status(503).json({ error: 'didit_not_configured' });
  if (req.body?.consentVersion !== 'didit-kyc-v1') {
    return res.status(400).json({ error: 'identity_processing_consent_required' });
  }
  let reservation;
  try {
    reservation = await withPooledTransaction(pool, async client => {
      await acquireGiftSafetyUserLocks(client, req.authUser.id);
      const account = await client.query(
        "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
        [req.authUser.id]
      );
      if (!account.rowCount) return { kind: 'inactive' };
      if (await hasDiditErasureJobForUser(client, req.authUser.id)) {
        return { kind: 'erasure_pending' };
      }
      const current = await client.query(
        'SELECT status, provider_status, provider_session_id FROM identity_verifications WHERE user_id = $1 FOR UPDATE',
        [req.authUser.id]
      );
      const currentIdentity = current.rows[0];
      if (currentIdentity?.status === 'verified') return { kind: 'verified' };
      const restartableProviderStatuses = new Set(['Approved', 'Declined', 'Expired', 'Abandoned', 'Kyc Expired']);
      if (currentIdentity?.status === 'pending' && currentIdentity.provider_session_id &&
          !restartableProviderStatuses.has(currentIdentity.provider_status)) {
        return { kind: 'in_progress' };
      }
      const activeReservation = await client.query(
        "SELECT id FROM identity_verification_session_reservations WHERE user_id = $1 AND status = 'reserved' FOR UPDATE",
        [req.authUser.id]
      );
      if (activeReservation.rowCount) return { kind: 'in_progress' };

      let quotaMonthStart = null;
      if (process.env.DIDIT_ENVIRONMENT === 'live') {
        const month = await client.query(
          "SELECT date_trunc('month', statement_timestamp() AT TIME ZONE 'UTC')::date AS month_start"
        );
        quotaMonthStart = month.rows[0].month_start;
        const usage = await client.query(
          `INSERT INTO didit_monthly_quota_usage (month_start, reserved_count)
           VALUES ($1, 1)
           ON CONFLICT (month_start) DO UPDATE
             SET reserved_count = didit_monthly_quota_usage.reserved_count + 1,
                 updated_at = statement_timestamp()
             WHERE didit_monthly_quota_usage.reserved_count < $2
           RETURNING reserved_count`,
          [month.rows[0].month_start, DIDIT_FREE_MONTHLY_SESSION_LIMIT]
        );
        if (!usage.rowCount) return { kind: 'quota' };
      }

      await client.query(
        'INSERT INTO identity_verification_consents (user_id, consent_version, provider, environment) VALUES ($1, $2, \'didit\', $3)',
        [req.authUser.id, 'didit-kyc-v1', process.env.DIDIT_ENVIRONMENT]
      );
      const created = await client.query(
        "INSERT INTO identity_verification_session_reservations (user_id, environment, status, quota_month_start) VALUES ($1, $2, 'reserved', $3) RETURNING id",
        [req.authUser.id, process.env.DIDIT_ENVIRONMENT, quotaMonthStart]
      );
      return { kind: 'reserved', id: created.rows[0].id };
    });
    if (reservation.kind === 'inactive') return res.status(401).json({ error: 'account_not_active' });
    if (reservation.kind === 'verified') return res.status(409).json({ error: 'identity_already_verified' });
    if (reservation.kind === 'in_progress') return res.status(409).json({ error: 'identity_verification_in_progress' });
    if (reservation.kind === 'erasure_pending') return res.status(409).json({ error: 'identity_verification_provider_purge_pending' });
    if (reservation.kind === 'quota') return res.status(429).json({ error: 'didit_monthly_free_quota_reached', monthlyLimit: DIDIT_FREE_MONTHLY_SESSION_LIMIT });

    // An ambiguous timeout deliberately keeps the reservation, preventing a retry
    // from accidentally creating a second billable provider session.
    const session = await createDiditSession({ userId: req.authUser.id, callbackOrigin: allowedOrigin });
    const saved = await withPooledTransaction(pool, async client => {
      await acquireGiftSafetyUserLocks(client, req.authUser.id);
      const account = await client.query(
        "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
        [req.authUser.id]
      );
      const erasureJob = await client.query(
        'SELECT status FROM identity_verification_erasure_jobs WHERE vendor_data = $1',
        [req.authUser.id]
      );
      if (erasureJob.rowCount) {
        // The provider create call may have completed after account erasure
        // started. Preserve its opaque session locator before reopening a
        // completed erasure generation; never restore a live identity link.
        await recordDiditSessionDuringErasure(client, {
          reservationId: reservation.id,
          userId: req.authUser.id,
          environment: session.environment,
          sessionId: session.sessionId
        });
        return 'erasure_pending';
      }
      if (!account.rowCount) return 'inactive';
      const reserved = await client.query(
        "UPDATE identity_verification_session_reservations SET provider_session_id = $2, status = 'created', provider_confirmed_at = statement_timestamp() WHERE id = $1 AND user_id = $3 AND environment = $4 AND status = 'reserved' RETURNING id",
        [reservation.id, session.sessionId, req.authUser.id, session.environment]
      );
      if (!reserved.rowCount) return 'reservation_lost';
      const savedIdentity = await client.query(
        'INSERT INTO identity_verifications (user_id, provider, provider_session_id, workflow_id, status, provider_status, provider_environment) VALUES ($1, \'didit\', $2, $3, \'pending\', $4, $5) ON CONFLICT (user_id) DO UPDATE SET provider_session_id = EXCLUDED.provider_session_id, workflow_id = EXCLUDED.workflow_id, status = \'pending\', provider_status = EXCLUDED.provider_status, provider_environment = EXCLUDED.provider_environment, provider_event_at = NULL, updated_at = NOW() WHERE identity_verifications.status <> \'verified\' RETURNING user_id',
        [req.authUser.id, session.sessionId, process.env.DIDIT_WORKFLOW_ID, session.providerStatus, session.environment]
      );
      return savedIdentity.rowCount === 1 ? 'saved' : 'verified';
    });
    if (saved === 'inactive') return res.status(401).json({ error: 'account_not_active' });
    if (saved === 'erasure_pending') return res.status(409).json({ error: 'identity_verification_provider_purge_pending' });
    if (saved === 'verified') return res.status(409).json({ error: 'identity_already_verified' });
    if (saved !== 'saved') return res.status(503).json({ error: 'didit_session_persistence_unavailable' });
    return res.json({
      sessionId: session.sessionId,
      verificationUrl: session.verificationUrl,
      providerStatus: session.providerStatus,
      environment: session.environment
    });
  } catch (error) {
    if (error instanceof DiditSessionNotCreatedError && reservation?.id) {
      // A typed preflight failure or definitive provider rejection proves that
      // no provider session exists. Release only this still-unbound reservation.
      try {
        await withPooledTransaction(pool, async client => {
          await acquireGiftSafetyUserLocks(client, req.authUser.id);
          await releaseDiditSessionReservation(client, {
            userId: req.authUser.id,
            reservationId: reservation.id
          });
        });
      } catch (releaseError) {
        console.error('Didit rejected-session reservation cleanup failed:', releaseError?.code || 'unknown_error');
      }
    }
    console.error('Didit session request failed:', error?.message || 'unknown_error');
    return res.status(503).json({ error: 'didit_session_unavailable' });
  }
});

app.get('/api/trust/summary', requireSession, async (req, res) => {
  try {
    const read = await withActiveAccountRead(req.authUser.id, client => client.query(
      `SELECT u.email_verified_at AS "emailVerifiedAt",
              u.phone_verified_at AS "phoneVerifiedAt",
              p.gender AS "gender",
              iv.status AS "identityStatus",
              iv.provider_status AS "identityProviderStatus",
              iv.provider_environment AS "identityProviderEnvironment",
              l3_submission.status AS "identityL3SubmissionStatus",
              l3_decision.status AS "identityL3DecisionStatus",
              l3_decision.expires_at AS "identityL3ExpiresAt",
              COALESCE(
                json_agg(
                  json_build_object(
                    'status', a.review_status,
                    'createdAt', a.created_at
                  ) ORDER BY a.created_at DESC
                ) FILTER (WHERE a.id IS NOT NULL),
                '[]'::json
              ) AS photos
       FROM users u
       JOIN profiles p ON p.user_id = u.id
       LEFT JOIN identity_verifications iv ON iv.user_id = u.id
       LEFT JOIN LATERAL (
         SELECT submission.status
         FROM identity_l3_submissions submission
         WHERE submission.user_id = u.id
         ORDER BY submission.created_at DESC, submission.id DESC
         LIMIT 1 FOR SHARE
       ) l3_submission ON TRUE
       LEFT JOIN LATERAL identity_l3_current_decision(u.id) l3_decision ON TRUE
       LEFT JOIN photo_assets a
         ON a.user_id = u.id
        AND ('/api/photos/' || a.id::text) = ANY(COALESCE(p.photo_urls, ARRAY[]::text[]))
       WHERE u.id = $1 AND u.status = 'active'
       GROUP BY u.id, u.email_verified_at, u.phone_verified_at, p.gender, iv.status, iv.provider_status, iv.provider_environment, l3_submission.status, l3_decision.status, l3_decision.expires_at`,
      [req.authUser.id]
    ));
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    const account = read.value.rows[0];
    if (!account) return res.status(404).json({ error: 'trust_summary_not_found' });
    return res.json({
      email: { status: account.emailVerifiedAt ? 'verified' : 'unverified', verifiedAt: account.emailVerifiedAt },
      phone: { status: account.phoneVerifiedAt ? 'verified' : 'not_verified', verifiedAt: account.phoneVerifiedAt },
      identity: {
        gender: account.gender,
        status: account.identityStatus || (isDiditConfigured() ? 'not_started' : 'not_configured'),
        ...(account.identityProviderStatus ? { providerStatus: account.identityProviderStatus } : {}),
        ...(account.identityProviderEnvironment ? { environment: account.identityProviderEnvironment } : {}),
        l3: {
          status: account.identityL3SubmissionStatus || 'not_started',
          decisionStatus: account.identityL3DecisionStatus || 'none',
          ...(account.identityL3ExpiresAt ? { expiresAt: account.identityL3ExpiresAt } : {})
        }
      },
      photos: account.photos
    });
  } catch (error) {
    console.error('Trust summary read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'trust_summary_unavailable' });
  }
});

app.post('/api/account/export', validateRequestOrigin, requireSession, userDataExportLimiter, requireDatabase, async (req, res) => {
  try {
    const read = await withActiveAccountRead(req.authUser.id, client =>
      buildUserDataExport(client, req.authUser.id)
    );
    if (!read.active || !read.value) return res.status(401).json({ error: 'account_not_active' });
    const exportDate = new Date().toISOString().slice(0, 10);
    res.set({
      'Cache-Control': 'no-store, private',
      'Pragma': 'no-cache',
      'Content-Disposition': `attachment; filename="vow-data-export-${exportDate}.json"`
    });
    return res.json(read.value);
  } catch (error) {
    console.error('User data export failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'user_data_export_unavailable' });
  }
});

app.get('/api/account/export/media/:kind/:assetId', requireSession, profileActionLimiter, requireDatabase, async (req, res) => {
  const { kind, assetId } = req.params;
  if (!['photo', 'voice-intro'].includes(kind) || !isUuid(assetId)) return res.status(404).end();
  try {
    const read = await withActiveAccountRead(req.authUser.id, async client => {
      if (kind === 'photo') {
        const asset = await client.query(
          `SELECT storage_path AS "storagePath", mime_type AS "mimeType"
           FROM photo_assets WHERE id = $1 AND user_id = $2`,
          [assetId, req.authUser.id]
        );
        const row = asset.rows[0];
        if (!row || !['image/jpeg', 'image/png', 'image/webp'].includes(row.mimeType)) return null;
        const filePath = path.resolve(row.storagePath);
        const extension = path.extname(filePath).toLowerCase();
        if (path.dirname(filePath) !== photoStorageDir ||
            path.basename(filePath) !== assetId + extension ||
            !['.jpg', '.jpeg', '.png', '.webp'].includes(extension)) return null;
        const fileStat = await lstat(filePath);
        if (!fileStat.isFile() || fileStat.isSymbolicLink()) return null;
        return { bytes: await readFile(filePath), mimeType: row.mimeType, filename: assetId + extension };
      }

      const asset = await client.query(
        `SELECT vi.storage_path AS "storagePath", vi.mime_type AS "mimeType"
         FROM profile_voice_intros vi
         JOIN profile_voice_intro_consents c ON c.user_id = vi.user_id
         WHERE vi.id = $1 AND vi.user_id = $2
           AND c.consent_version = $3 AND c.withdrawn_at IS NULL`,
        [assetId, req.authUser.id, VOICE_INTRO_CONSENT_VERSION]
      );
      const row = asset.rows[0];
      if (!row || !['audio/mp4', 'audio/aac', 'audio/x-m4a'].includes(row.mimeType)) return null;
      const filePath = resolvePrivateVoiceIntroPath(row.storagePath, voiceIntroStorageDir);
      const fileStat = await lstat(filePath);
      if (!fileStat.isFile() || fileStat.isSymbolicLink()) return null;
      const key = parseVoiceIntroEncryptionKeyring();
      if (!key) { const error = new Error('voice_intro_encryption_not_configured'); error.code = 'VOICE_INTRO_ENCRYPTION_NOT_CONFIGURED'; throw error; }
      const bytes = decryptVoiceIntro(await readFile(filePath), key);
      const extension = row.mimeType === 'audio/aac' ? '.aac' : '.m4a';
      return { bytes, mimeType: row.mimeType, filename: assetId + extension };
    });
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    if (!read.value) return res.status(404).end();
    res.set({
      'Cache-Control': 'no-store, private',
      'Pragma': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-site',
      'Content-Type': read.value.mimeType,
      'Content-Length': String(read.value.bytes.length),
      'Content-Disposition': 'attachment; filename="' + read.value.filename + '"'
    });
    return res.status(200).send(read.value.bytes);
  } catch (error) {
    if (error?.code === 'ENOENT') return res.status(404).end();
    if (error?.code === 'VOICE_INTRO_ENCRYPTION_NOT_CONFIGURED') return res.status(503).json({ error: 'voice_intro_encryption_not_configured' });
    console.error('Account media export failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'account_media_export_unavailable' });
  }
});

app.get('/api/profiles/me', requireSession, async (req, res) => {
  try {
    const read = await withActiveAccountRead(req.authUser.id, client => client.query(
      `SELECT user_id AS id, display_name AS "displayName",
        EXTRACT(YEAR FROM AGE(CURRENT_DATE, birth_date))::int AS age,
        gender, country, city, bio, photo_urls AS "photoUrls", occupation, education, languages,
        relationship_intent AS "relationshipIntent", is_visible AS "isVisible",
         family_format AS "familyFormat", has_children AS "hasChildren",
         children_disclosure_confirmed_at AS "childrenDisclosureConfirmedAt",
         wants_children AS "wantsChildren", children_living_arrangement AS "childrenLivingArrangement",
         (SELECT jsonb_build_object('id', vi.id, 'status', vi.review_status, 'durationMs', vi.duration_ms)
          FROM profile_voice_intros vi WHERE vi.user_id = profiles.user_id) AS "voiceIntro"
       FROM profiles WHERE user_id = $1`,
      [req.authUser.id]
    ));
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    if (!read.value.rows[0]) return res.status(404).json({ error: 'profile_not_found' });
    return res.json({ profile: read.value.rows[0] });
  } catch (error) {
    console.error('Profile read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'profile_read_failed' });
  }
});

app.patch('/api/profiles/me', validateRequestOrigin, requireSession, async (req, res) => {
  const body = req.body || {};
  const updates = [];
  const values = [req.authUser.id];
  const addUpdate = (column, value) => {
    values.push(value);
    updates.push(`${column} = $${values.length}`);
  };

  if (Object.hasOwn(body, 'displayName')) {
    if (typeof body.displayName !== 'string' || body.displayName.trim().length < 2 || body.displayName.trim().length > 80) {
      return res.status(400).json({ error: 'invalid_display_name' });
    }
    addUpdate('display_name', body.displayName.trim());
  }
  if (Object.hasOwn(body, 'bio')) {
    if (typeof body.bio !== 'string' || body.bio.length > 2000) return res.status(400).json({ error: 'invalid_bio' });
    addUpdate('bio', body.bio.trim());
  }
  if (Object.hasOwn(body, 'country')) {
    if (typeof body.country !== 'string' || !body.country.trim() || body.country.trim().length > 100) {
      return res.status(400).json({ error: 'invalid_country' });
    }
    addUpdate('country', body.country.trim());
  }
  if (Object.hasOwn(body, 'city')) {
    if (typeof body.city !== 'string' || !body.city.trim() || body.city.trim().length > 120) {
      return res.status(400).json({ error: 'invalid_city' });
    }
    addUpdate('city', body.city.trim());
  }
  if (Object.hasOwn(body, 'photoUrls')) {
    if (!Array.isArray(body.photoUrls) || body.photoUrls.length > 6 || new Set(body.photoUrls).size !== body.photoUrls.length ||
        body.photoUrls.some(url => typeof url !== 'string' || url.length > 2048 || !isSafePhotoUrl(url))) return res.status(400).json({ error: 'invalid_photo_urls' });
    const ids=body.photoUrls.filter(url=>url.startsWith('/api/photos/')).map(url=>url.slice('/api/photos/'.length));
    if(ids.some(id=>!isUuid(id))) return res.status(400).json({error:'invalid_photo_urls'});
    if(ids.length){const owned=await pool.query('SELECT id FROM photo_assets WHERE user_id=$1 AND id=ANY($2::uuid[])',[req.authUser.id,ids]);if(owned.rowCount!==new Set(ids).size)return res.status(400).json({error:'invalid_photo_urls'});}
    addUpdate('photo_urls',body.photoUrls);
  }
  if (Object.hasOwn(body, 'occupation')) {
    if (typeof body.occupation !== 'string' || body.occupation.trim().length > 120) return res.status(400).json({ error: 'invalid_occupation' });
    addUpdate('occupation', body.occupation.trim());
  }
  if (Object.hasOwn(body, 'education')) {
    if (typeof body.education !== 'string' || body.education.trim().length > 120) return res.status(400).json({ error: 'invalid_education' });
    addUpdate('education', body.education.trim());
  }
  if (Object.hasOwn(body, 'languages')) {
    if (!Array.isArray(body.languages) || body.languages.length > 10 ||
        body.languages.some(language => typeof language !== 'string' || language.trim().length < 2 || language.trim().length > 40)) {
      return res.status(400).json({ error: 'invalid_languages' });
    }
    addUpdate('languages', [...new Set(body.languages.map(language => language.trim()))]);
  }
  if (Object.hasOwn(body, 'familyFormat')) {
    if (!['marriage', 'cohabitation', 'open_to_both'].includes(body.familyFormat)) return res.status(400).json({ error: 'invalid_family_format' });
    addUpdate('family_format', body.familyFormat);
  }
  if (Object.hasOwn(body, 'hasChildren')) {
    if (typeof body.hasChildren !== 'boolean') return res.status(400).json({ error: 'children_status_required' });
    addUpdate('has_children', body.hasChildren);
    addUpdate('children_disclosure_confirmed_at', new Date().toISOString());
    // If a user changes child status, require a fresh explicit confirmation and re-enable only after this save.
  }
  if (Object.hasOwn(body, 'wantsChildren')) {
    if (!['yes', 'no', 'discuss', 'unsure'].includes(body.wantsChildren)) return res.status(400).json({ error: 'invalid_wants_children' });
    addUpdate('wants_children', body.wantsChildren);
  }
  if (Object.hasOwn(body, 'childrenLivingArrangement')) {
    if (!['with_me', 'shared_custody', 'with_other_parent', 'not_applicable', 'prefer_to_discuss'].includes(body.childrenLivingArrangement)) return res.status(400).json({ error: 'invalid_children_living_arrangement' });
    addUpdate('children_living_arrangement', body.childrenLivingArrangement);
  }
  if (Object.hasOwn(body, 'relationshipIntent')) {
    if (!['marriage_family', 'serious_relationship', 'family_without_marriage'].includes(body.relationshipIntent)) {
      return res.status(400).json({ error: 'invalid_relationship_intent' });
    }
    addUpdate('relationship_intent', body.relationshipIntent);
  }
  if (Object.hasOwn(body, 'isVisible')) {
    if (typeof body.isVisible !== 'boolean') return res.status(400).json({ error: 'invalid_visibility' });
    addUpdate('is_visible', body.isVisible);
  }
  if (updates.length === 0) return res.status(400).json({ error: 'no_valid_profile_fields' });

  try {
    // Discover the exact immutable upload identities without holding locks
    // while the remote Ledger ACK is obtained.
    let expectedRemovedAssets = [];
    if (Object.hasOwn(body, 'photoUrls')) {
      const keepIds = body.photoUrls.filter(url => url.startsWith('/api/photos/'))
        .map(url => url.slice('/api/photos/'.length));
      const preflight = await pool.query(
        `SELECT id, storage_path, created_at::text AS created_at
           FROM photo_assets
          WHERE user_id = $1
            AND NOT (id = ANY($2::uuid[]))
          ORDER BY id`,
        [req.authUser.id, keepIds]
      );
      expectedRemovedAssets = preflight.rows;
    }

    const privacyOperations = expectedRemovedAssets.map(photo => ({
      operationId: derivePrivacyRecoveryOperationId({
        eventType: 'private_photo_erasure_requested',
        userId: req.authUser.id,
        resourceId: photo.id,
        generation: photo.created_at
      }),
      event: {
        eventType: 'private_photo_erasure_requested',
        userId: req.authUser.id,
        resourceId: photo.id
      }
    }));

    const applyProfileUpdate = async transactionClient => {
      // Serialize profile changes + screening against gift acceptance for this user.
      await acquireGiftSafetyUserLocks(transactionClient, req.authUser.id);
      if (Object.hasOwn(body, 'photoUrls')) {
        const photoIds = body.photoUrls.filter(url => url.startsWith('/api/photos/'))
          .map(url => url.slice('/api/photos/'.length));
        if (photoIds.length) {
          const ownedPhotos = await transactionClient.query(
            'SELECT id FROM photo_assets WHERE user_id = $1 AND id = ANY($2::uuid[]) FOR SHARE',
            [req.authUser.id, photoIds]
          );
          if (ownedPhotos.rowCount !== new Set(photoIds).size) {
            throw new Error('profile_photo_ownership_changed_retry');
          }
        }

        const selectedPhotos = await transactionClient.query(
          `SELECT id, storage_path, created_at::text AS created_at
             FROM photo_assets
            WHERE user_id = $1
              AND NOT (id = ANY($2::uuid[]))
            ORDER BY id FOR UPDATE`,
          [req.authUser.id, photoIds]
        );
        const actual = selectedPhotos.rows;
        const expectedIdentity = expectedRemovedAssets.map(row =>
          [row.id, row.storage_path, row.created_at]
        );
        const actualIdentity = actual.map(row =>
          [row.id, row.storage_path, row.created_at]
        );
        if (JSON.stringify(actualIdentity) !== JSON.stringify(expectedIdentity)) {
          throw new Error('private_photo_erasure_set_changed_retry');
        }
      }

      const result = await transactionClient.query(
        `UPDATE profiles SET ${updates.join(', ')}, updated_at = statement_timestamp()
         WHERE user_id = $1
           AND EXISTS (SELECT 1 FROM users WHERE users.id = profiles.user_id AND users.status = 'active')
         RETURNING user_id AS id, display_name AS "displayName", gender, country, city, bio,
           photo_urls AS "photoUrls", occupation, education, languages,
           relationship_intent AS "relationshipIntent", is_visible AS "isVisible",
           family_format AS "familyFormat", has_children AS "hasChildren",
           children_disclosure_confirmed_at AS "childrenDisclosureConfirmedAt",
           wants_children AS "wantsChildren", children_living_arrangement AS "childrenLivingArrangement"`,
        values
      );
      if (!result.rows[0]) throw new Error('profile_not_found');

      if (Object.hasOwn(body, 'photoUrls')) {
        const removed = await transactionClient.query(
          "DELETE FROM photo_assets WHERE user_id = $1 AND NOT (('/api/photos/' || id::text) = ANY($2::text[])) RETURNING storage_path AS \"storagePath\"",
          [req.authUser.id, body.photoUrls.filter(url => url.startsWith('/api/photos/'))]
        );
        if (removed.rowCount !== expectedRemovedAssets.length) {
          throw new Error('private_photo_erasure_set_changed_retry');
        }
        await queuePrivatePhotoPurges(transactionClient, removed.rows.map(asset => asset.storagePath));
      }

      const screening = await screenProfilePrivate(result.rows[0]);
      await persistScreening(req.authUser.id, 'profile', screening, transactionClient);
      return {
        profile: result.rows[0],
        screening: {
          engine: screening.engine,
          externalProcessing: false,
          flags: screening.flags,
          requiresReview: screening.requiresReview
        }
      };
    };

    let outcome;
    if (privacyOperations.length) {
      const batch = await runAckGatedPrivacyRecoveryBatch({
        pool,
        operations: privacyOperations,
        apply: applyProfileUpdate
      });
      outcome = batch.result;
    } else {
      outcome = await withPooledTransaction(pool, applyProfileUpdate);
    }
    return res.json(outcome);
  } catch (error) {
    if (String(error?.message || '').startsWith('privacy_recovery_ledger_') ||
        String(error?.message || '').startsWith('privacy_recovery_operation_')) {
      console.error('Privacy recovery Ledger rejected photo erasure:', error?.message || 'unknown error');
      return res.status(503).json({ error: 'privacy_recovery_ledger_unavailable' });
    }
    if (['profile_photo_ownership_changed_retry', 'private_photo_erasure_set_changed_retry'].includes(error?.message)) {
      return res.status(409).json({ error: 'profile_photo_state_changed_retry' });
    }
    if (error?.message === 'profile_not_found') return res.status(404).json({ error: 'profile_not_found' });
    console.error('Profile update failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'profile_update_failed' });
  }
});

app.post('/api/passes/undo', profileActionLimiter, validateRequestOrigin, requireSession, async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const actorIdentityPreflight = await client.query(
      `SELECT p.user_id AS id, p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime,
              iv.status AS identity_status, iv.provider_environment AS identity_environment,
              l3.status AS l3_status, l3.expires_at AS l3_expires_at
       FROM profiles p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN identity_verifications iv ON iv.user_id = p.user_id
       LEFT JOIN LATERAL identity_l3_current_decision(p.user_id) l3 ON TRUE
       WHERE p.user_id = $1 `,
      [req.authUser.id]
    );
    const identityActor = actorIdentityPreflight.rows[0];
    if (!identityActor || !canIdentityInteract({
      gender: identityActor.gender, status: identityActor.identity_status, environment: identityActor.identity_environment, l3Status: identityActor.l3_status, l3ExpiresAt: identityActor.l3_expires_at
    })) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'identity_verification_required', requiredLevel: 'L2_AND_L3' });
    }
    const requestedTargetId = req.body?.targetId ?? null;
    if (requestedTargetId !== null && !isUuid(requestedTargetId)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invalid_pass_target' });
    }

    const preview = await client.query(
      `SELECT pp.passed_user_id AS id
       FROM profile_passes pp
       JOIN profiles p ON p.user_id = pp.passed_user_id
       JOIN users u ON u.id = p.user_id
       WHERE pp.passer_id = $1
         AND ($2::uuid IS NULL OR pp.passed_user_id = $2)
         AND u.status = 'active' AND p.is_visible = TRUE
         AND p.children_disclosure_confirmed_at IS NOT NULL AND p.has_children IS NOT NULL
         AND (p.gender <> 'male' OR EXISTS (
           SELECT 1 FROM identity_verifications iv
           WHERE iv.user_id = p.user_id AND iv.provider = 'didit'
             AND iv.status = 'verified' AND iv.provider_environment = 'live'
         ) AND identity_l3_has_active_approval(p.user_id))
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $1 AND b.blocked_id = p.user_id)
              OR (b.blocker_id = p.user_id AND b.blocked_id = $1)
         )
       ORDER BY pp.created_at DESC LIMIT 1`,
      [req.authUser.id, requestedTargetId]
    );
    const previewTargetId = preview.rows[0]?.id;
    if (!previewTargetId) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'no_recent_pass_to_undo' });
    }
    await acquireGiftSafetyUserLocks(client, req.authUser.id, previewTargetId);
    const actorIdentity = await client.query(
      `SELECT p.user_id AS id, p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime,
              iv.status AS identity_status, iv.provider_environment AS identity_environment,
              l3.status AS l3_status, l3.expires_at AS l3_expires_at
       FROM profiles p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN identity_verifications iv ON iv.user_id = p.user_id
       LEFT JOIN LATERAL identity_l3_current_decision(p.user_id) l3 ON TRUE
       WHERE p.user_id = $1 FOR SHARE OF p`,
      [req.authUser.id]
    );
    const lockedIdentityActor = actorIdentity.rows[0];
    if (!lockedIdentityActor || !canIdentityInteract({
      gender: lockedIdentityActor.gender, status: lockedIdentityActor.identity_status, environment: lockedIdentityActor.identity_environment, l3Status: lockedIdentityActor.l3_status, l3ExpiresAt: lockedIdentityActor.l3_expires_at
    })) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'identity_verification_required', requiredLevel: 'L2_AND_L3' });
    }
    const actor = await client.query(
      `SELECT u.id, p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime
       FROM users u JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1 AND u.status = 'active' FOR SHARE OF u, p`,
      [req.authUser.id]
    );
    if (!actor.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    const actorGender = actor.rows[0].gender;
    const latest = await client.query(
      `SELECT pp.passed_user_id AS id
       FROM profile_passes pp
       JOIN profiles p ON p.user_id = pp.passed_user_id
       JOIN users u ON u.id = p.user_id
       WHERE pp.passer_id = $1
         AND ($2::uuid IS NULL OR pp.passed_user_id = $2)
         AND u.status = 'active' AND p.is_visible = TRUE
         AND p.children_disclosure_confirmed_at IS NOT NULL AND p.has_children IS NOT NULL
          AND p.gender <> $3
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $1 AND b.blocked_id = p.user_id)
              OR (b.blocker_id = p.user_id AND b.blocked_id = $1)
         )
       ORDER BY pp.created_at DESC
       LIMIT 1
       FOR UPDATE OF pp`,
      [req.authUser.id, requestedTargetId, actorGender]
    );
    const passedId = latest.rows[0]?.id;
    if (passedId && String(passedId).toLowerCase() !== String(previewTargetId).toLowerCase()) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'discovery_action_changed_retry' });
    }
    if (!passedId) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'no_recent_pass_to_undo' });
    }
    await client.query('DELETE FROM profile_passes WHERE passer_id = $1 AND passed_user_id = $2', [req.authUser.id, passedId]);
    const profileResult = await client.query(
      `SELECT p.user_id AS id, p.display_name AS "displayName",
              EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.birth_date))::int AS age,
              p.gender, p.country, p.city, p.bio, p.photo_urls AS "photoUrls",
              p.occupation, p.education, p.languages,
              p.relationship_intent AS "relationshipIntent",
              p.family_format AS "familyFormat", p.has_children AS "hasChildren",
              p.wants_children AS "wantsChildren",
              p.children_living_arrangement AS "childrenLivingArrangement",
              NULL::int AS "financialAlignment"
       FROM profiles p JOIN users u ON u.id = p.user_id
       WHERE p.user_id = $1 AND u.status = 'active' AND p.is_visible = TRUE
         AND p.birth_date IS NOT NULL
         AND p.children_disclosure_confirmed_at IS NOT NULL AND p.has_children IS NOT NULL
         AND (p.gender <> 'male' OR EXISTS (
           SELECT 1 FROM identity_verifications iv
           WHERE iv.user_id = p.user_id AND iv.provider = 'didit'
             AND iv.status = 'verified' AND iv.provider_environment = 'live'
         ) AND identity_l3_has_active_approval(p.user_id))
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $2 AND b.blocked_id = p.user_id)
              OR (b.blocker_id = p.user_id AND b.blocked_id = $2)
         )`,
      [passedId, req.authUser.id]
    );
    if (!profileResult.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'profile_not_available' });
    }
    const exposure = await reserveFemaleProfileExposure(client, actor.rows[0], profileResult.rows[0].id);
    if (!exposure.allowed) {
      await client.query('ROLLBACK');
      return res.status(429).json({
        error: 'daily_profile_limit_reached',
        dailyQuota: { limit: FEMALE_FREE_DAILY_PROFILE_LIMIT, used: exposure.used, remaining: 0, timezone: 'UTC' }
      });
    }
    if (actor.rows[0].gender === 'female') {
      const finalPolicyClock = await client.query(
        `SELECT policy_now, (policy_now AT TIME ZONE 'UTC')::date AS exposure_date
         FROM (SELECT ${FEMALE_POLICY_CLOCK_SQL} AS policy_now) AS policy_clock`
      );
      const quotaRequiredAtCommit = actor.rows[0].gender === 'female' &&
        !hasFemalePremiumAccess(actor.rows[0], new Date(finalPolicyClock.rows[0].policy_now).getTime());
      if (quotaRequiredAtCommit !== exposure.quotaApplied ||
          (quotaRequiredAtCommit && String(finalPolicyClock.rows[0].exposure_date) !== String(exposure.exposureDate))) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'quota_policy_changed_retry' });
      }
    }
    await client.query('COMMIT');
    return res.json({
      profile: profileResult.rows[0],
      dailyQuota: exposure.used === null ? null : {
        limit: FEMALE_FREE_DAILY_PROFILE_LIMIT,
        used: exposure.used,
        remaining: remainingFemaleDailyProfiles(exposure.used),
        timezone: 'UTC'
      }
    });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Undo profile pass failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'pass_undo_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/passes/:targetId', profileActionLimiter, validateRequestOrigin, requireSession, async (req, res) => {
  const targetId = req.params.targetId;
  if (!isUuid(targetId) || targetId === req.authUser.id) return res.status(400).json({ error: 'invalid_pass_target' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id, targetId);
    const actorIdentity = await client.query(
      `SELECT p.user_id AS id, p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime,
              iv.status AS identity_status, iv.provider_environment AS identity_environment,
              l3.status AS l3_status, l3.expires_at AS l3_expires_at
       FROM profiles p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN identity_verifications iv ON iv.user_id = p.user_id
       LEFT JOIN LATERAL identity_l3_current_decision(p.user_id) l3 ON TRUE
       WHERE p.user_id = $1 FOR SHARE OF p`,
      [req.authUser.id]
    );
    const identityActor = actorIdentity.rows[0];
    if (!identityActor || !canIdentityInteract({
      gender: identityActor.gender, status: identityActor.identity_status, environment: identityActor.identity_environment, l3Status: identityActor.l3_status, l3ExpiresAt: identityActor.l3_expires_at
    })) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'identity_verification_required', requiredLevel: 'L2_AND_L3' });
    }

    const currentActorResult = await client.query(
      `SELECT u.id, p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime
       FROM users u JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1 AND u.status = 'active' FOR SHARE OF u, p`,
      [req.authUser.id]
    );
    const currentActor = currentActorResult.rows[0];
    if (!currentActor) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    const target = await client.query(
      `SELECT p.gender
       FROM profiles p
       JOIN users u ON u.id = p.user_id AND u.status = 'active'
       JOIN users actor ON actor.id = $2 AND actor.status = 'active'
       WHERE p.user_id = $1 AND p.is_visible = TRUE
         AND p.children_disclosure_confirmed_at IS NOT NULL AND p.has_children IS NOT NULL
         AND (p.gender <> 'male' OR EXISTS (
           SELECT 1 FROM identity_verifications iv
           WHERE iv.user_id = p.user_id AND iv.provider = 'didit'
             AND iv.status = 'verified' AND iv.provider_environment = 'live'
         ) AND identity_l3_has_active_approval(p.user_id))
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $2 AND b.blocked_id = p.user_id)
              OR (b.blocker_id = p.user_id AND b.blocked_id = $2)
         )
         AND NOT EXISTS (SELECT 1 FROM likes l WHERE l.sender_id = $2 AND l.target_id = p.user_id)
         AND NOT EXISTS (
           SELECT 1 FROM matches m
           WHERE m.status = 'active'
             AND ((m.user_a_id = $2 AND m.user_b_id = p.user_id)
               OR (m.user_a_id = p.user_id AND m.user_b_id = $2))
         )
       FOR SHARE OF p, u, actor`,
      [targetId, req.authUser.id]
    );
    if (!target.rows[0] || target.rows[0].gender === req.authUser.gender) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'target_not_available' });
    }
    const exposurePolicy = await captureFemaleExposurePolicy(client, currentActor);
    if (exposurePolicy.isFreeTier) {
      const issued = await client.query(
        `SELECT 1 FROM female_profile_exposures
         WHERE user_id = $1 AND profile_user_id = $2
           AND exposure_date = $3::date`,
        [req.authUser.id, targetId, exposurePolicy.exposureDate]
      );
      if (!issued.rowCount) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'profile_not_issued_today' });
      }
    }
    await client.query(
      'INSERT INTO profile_passes (passer_id, passed_user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [req.authUser.id, targetId]
    );
    if (await femaleExposurePolicyChangedAtCommit(client, currentActor, exposurePolicy)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'quota_policy_changed_retry' });
    }
    await client.query('COMMIT');
    return res.status(204).end();
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Profile pass failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'profile_pass_failed' });
  } finally {
    client?.release();
  }
});
app.post('/api/likes/:targetId', profileActionLimiter, validateRequestOrigin, requireSession, async (req, res) => {
  const targetId = req.params.targetId;
  if (!isUuid(targetId)) return res.status(400).json({ error: 'invalid_target_id' });
  if (targetId === req.authUser.id) return res.status(400).json({ error: 'cannot_like_self' });

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id, targetId);
    const actorIdentity = await client.query(
      `SELECT p.user_id AS id, p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime,
              iv.status AS identity_status, iv.provider_environment AS identity_environment,
              l3.status AS l3_status, l3.expires_at AS l3_expires_at
       FROM profiles p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN identity_verifications iv ON iv.user_id = p.user_id
       LEFT JOIN LATERAL identity_l3_current_decision(p.user_id) l3 ON TRUE
       WHERE p.user_id = $1 FOR SHARE OF p, u`,
      [req.authUser.id]
    );
    const actor = actorIdentity.rows[0];
    if (!actor || !canIdentityInteract({
      gender: actor.gender, status: actor.identity_status, environment: actor.identity_environment, l3Status: actor.l3_status, l3ExpiresAt: actor.l3_expires_at
    })) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'identity_verification_required', requiredLevel: 'L2_AND_L3' });
    }
    const targetResult = await client.query(
      `SELECT p.user_id, p.gender
       FROM profiles p
       JOIN users u ON u.id = p.user_id AND u.status = 'active'
       JOIN users actor ON actor.id = $2 AND actor.status = 'active'
       WHERE p.user_id = $1 AND p.is_visible = TRUE
         AND p.birth_date IS NOT NULL
         AND p.children_disclosure_confirmed_at IS NOT NULL
         AND p.has_children IS NOT NULL
         AND (p.gender <> 'male' OR EXISTS (
           SELECT 1 FROM identity_verifications iv
           WHERE iv.user_id = p.user_id AND iv.provider = 'didit'
             AND iv.status = 'verified' AND iv.provider_environment = 'live'
         ) AND identity_l3_has_active_approval(p.user_id))
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $2 AND b.blocked_id = p.user_id)
              OR (b.blocker_id = p.user_id AND b.blocked_id = $2)
         )
         AND NOT EXISTS (
           SELECT 1 FROM profile_passes skipped
           WHERE skipped.passer_id = $2 AND skipped.passed_user_id = p.user_id
         )
       FOR SHARE OF p, u, actor`,
      [targetId, req.authUser.id]
    );
    const target = targetResult.rows[0];
    if (!target || target.gender === req.authUser.gender) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'target_not_available' });
    }
    const exposurePolicy = await captureFemaleExposurePolicy(client, actor);
    if (exposurePolicy.isFreeTier) {
      const issued = await client.query(
        `SELECT 1 FROM female_profile_exposures
         WHERE user_id = $1 AND profile_user_id = $2
           AND exposure_date = $3::date`,
        [req.authUser.id, targetId, exposurePolicy.exposureDate]
      );
      if (!issued.rowCount) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'profile_not_issued_today' });
      }
    }

    const reciprocal = await client.query(
      'SELECT 1 FROM likes WHERE sender_id = $1 AND target_id = $2 LIMIT 1',
      [targetId, req.authUser.id]
    );
    if (reciprocal.rowCount === 0) {
      await client.query(
        'INSERT INTO likes (sender_id, target_id) VALUES ($1, $2) ON CONFLICT (sender_id, target_id) DO NOTHING',
        [req.authUser.id, targetId]
      );
      if (await femaleExposurePolicyChangedAtCommit(client, actor, exposurePolicy)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'quota_policy_changed_retry' });
      }
      await client.query('COMMIT');
      return res.status(201).json({ liked: true, matched: false, match: null });
    }

    const existingMatchResult = await client.query(
      `SELECT id, status, created_at AS "createdAt" FROM matches
       WHERE user_a_id = LEAST($1::uuid, $2::uuid) AND user_b_id = GREATEST($1::uuid, $2::uuid)
       LIMIT 1`,
      [req.authUser.id, targetId]
    );
    let match = existingMatchResult.rows[0] || null;
    let femaleUserIdForQuota = null;
    let femaleAccountForQuota = null;
    let femaleWasPremiumAtQuotaCheck = false;
    let newlyCreatedMatchId = null;
    if (!match) {
      femaleUserIdForQuota = actor.gender === 'female' ? req.authUser.id : targetId;
      const femaleAccountResult = await client.query(
        `SELECT p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime
         FROM users u JOIN profiles p ON p.user_id = u.id
         WHERE u.id = $1 AND u.status = 'active' FOR SHARE OF u, p`,
        [femaleUserIdForQuota]
      );
      femaleAccountForQuota = femaleAccountResult.rows[0];
      // Use one PostgreSQL wall-clock instant for both entitlement expiry and
      // the rolling seven-day window; the application host clock may differ.
      const quotaNowResult = await client.query('SELECT clock_timestamp() AS quota_now');
      const quotaNow = new Date(quotaNowResult.rows[0].quota_now).getTime();
      femaleWasPremiumAtQuotaCheck = femaleAccountForQuota?.gender === 'female' &&
        hasFemalePremiumAccess(femaleAccountForQuota, quotaNow);
      if (femaleAccountForQuota?.gender === 'female' && !femaleWasPremiumAtQuotaCheck) {
        const recentMatches = await client.query(
          `SELECT COUNT(*)::int AS count, MAX(created_at) + INTERVAL '7 days' AS next_available_at
           FROM matches
           WHERE (user_a_id = $1 OR user_b_id = $1)
             AND created_at > $2::timestamptz - INTERVAL '7 days'`,
          [femaleUserIdForQuota, quotaNowResult.rows[0].quota_now]
        );
        if (!canCreateFemaleFreeMatch(recentMatches.rows[0]?.count)) {
          await client.query('COMMIT');
          return res.status(429).json({
            error: 'weekly_match_limit_reached',
            liked: false,
            matched: false,
            match: null,
            quota: {
              type: 'weekly_matches', limit: 1, windowDays: 7, exhausted: true,
              nextAvailableAt: recentMatches.rows[0]?.next_available_at || null
            }
          });
        }
      }
    }
    await client.query(
      'INSERT INTO likes (sender_id, target_id) VALUES ($1, $2) ON CONFLICT (sender_id, target_id) DO NOTHING',
      [req.authUser.id, targetId]
    );
    if (!match) {
      const createdMatch = await client.query(
        `INSERT INTO matches (user_a_id, user_b_id, created_at)
         VALUES (LEAST($1::uuid, $2::uuid), GREATEST($1::uuid, $2::uuid), clock_timestamp())
         ON CONFLICT (user_a_id, user_b_id) DO NOTHING
         RETURNING id, status, created_at AS "createdAt"`,
        [req.authUser.id, targetId]
      );
      newlyCreatedMatchId = createdMatch.rows[0]?.id || null;
      match = createdMatch.rows[0] || (await client.query(
        `SELECT id, status, created_at AS "createdAt" FROM matches
         WHERE user_a_id = LEAST($1::uuid, $2::uuid) AND user_b_id = GREATEST($1::uuid, $2::uuid)`,
        [req.authUser.id, targetId]
      )).rows[0] || null;
    }
    if (match?.status === 'active') {
      // Notifications commit with the match while both account safety locks are held.
      await createNotification(req.authUser.id, 'new_match', { matchId: match.id }, 'match:' + match.id, client);
      await createNotification(targetId, 'new_match', { matchId: match.id }, 'match:' + match.id, client);
    }
    // A Trial/Premium period can expire naturally while this transaction is
    // running; row locks cannot prevent a timestamp from passing. Recheck at
    // the commit boundary and, if access expired, count prior matches while
    // excluding the match just inserted by this transaction.
    if (femaleWasPremiumAtQuotaCheck && femaleAccountForQuota?.gender === 'female') {
      const finalQuotaClock = await client.query('SELECT clock_timestamp() AS quota_now');
      if (!hasFemalePremiumAccess(
        femaleAccountForQuota,
        new Date(finalQuotaClock.rows[0].quota_now).getTime()
      )) {
        const recentMatchesAtCommit = await client.query(
          `SELECT COUNT(*)::int AS count,
                  MAX(created_at) + INTERVAL '7 days' AS next_available_at
           FROM matches
           WHERE (user_a_id = $1 OR user_b_id = $1)
             AND created_at > $2::timestamptz - INTERVAL '7 days'
             AND ($3::uuid IS NULL OR id <> $3::uuid)`,
          [
            femaleUserIdForQuota,
            finalQuotaClock.rows[0].quota_now,
            newlyCreatedMatchId
          ]
        );
        if (!canCreateFemaleFreeMatch(recentMatchesAtCommit.rows[0]?.count)) {
          await client.query('ROLLBACK');
          return res.status(429).json({
            error: 'weekly_match_limit_reached',
            liked: false,
            matched: false,
            match: null,
            quota: {
              type: 'weekly_matches', limit: 1, windowDays: 7, exhausted: true,
              nextAvailableAt: recentMatchesAtCommit.rows[0]?.next_available_at || null
            }
          });
        }
      }
    }
    if (await femaleExposurePolicyChangedAtCommit(client, actor, exposurePolicy)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'quota_policy_changed_retry' });
    }
    await client.query('COMMIT');
    return res.status(201).json({
      liked: true,
      matched: match?.status === 'active',
      match: match?.status === 'active' ? match : null
    });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Like action failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'like_action_failed' });
  } finally {
    client?.release();
  }
});

app.delete('/api/likes/:targetId', profileActionLimiter, validateRequestOrigin, requireSession, async (req, res) => {
  const targetId = req.params.targetId;
  if (!isUuid(targetId) || targetId === req.authUser.id) return res.status(400).json({ error: 'invalid_target_id' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id, targetId);
    const active = await client.query(
      "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!active.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    const result = await client.query(
      `DELETE FROM likes l
       WHERE l.sender_id = $1 AND l.target_id = $2
         AND NOT EXISTS (
           SELECT 1 FROM matches m
           WHERE m.status = 'active'
             AND ((m.user_a_id = $1 AND m.user_b_id = $2)
               OR (m.user_a_id = $2 AND m.user_b_id = $1))
         )
       RETURNING l.target_id`,
      [req.authUser.id, targetId]
    );
    if (result.rowCount === 0) {
      const matched = await client.query(
        `SELECT 1 FROM matches m
         WHERE m.status = 'active'
           AND ((m.user_a_id = $1 AND m.user_b_id = $2)
             OR (m.user_a_id = $2 AND m.user_b_id = $1))
         LIMIT 1`,
        [req.authUser.id, targetId]
      );
      await client.query('ROLLBACK');
      if (matched.rowCount) return res.status(409).json({ error: 'cannot_undo_like_after_match' });
      return res.status(404).json({ error: 'like_not_found' });
    }
    await client.query('COMMIT');
    return res.status(204).end();
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Unlike failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'unlike_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/discovery/undo', profileActionLimiter, validateRequestOrigin, requireSession, async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const actorIdentityPreflight = await client.query(
      `SELECT p.user_id AS id, p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime,
              iv.status AS identity_status, iv.provider_environment AS identity_environment,
              l3.status AS l3_status, l3.expires_at AS l3_expires_at
       FROM profiles p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN identity_verifications iv ON iv.user_id = p.user_id
       LEFT JOIN LATERAL identity_l3_current_decision(p.user_id) l3 ON TRUE
       WHERE p.user_id = $1 `,
      [req.authUser.id]
    );
    const identityActor = actorIdentityPreflight.rows[0];
    if (!identityActor || !canIdentityInteract({
      gender: identityActor.gender, status: identityActor.identity_status, environment: identityActor.identity_environment, l3Status: identityActor.l3_status, l3ExpiresAt: identityActor.l3_expires_at
    })) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'identity_verification_required', requiredLevel: 'L2_AND_L3' });
    }

    const preview = await client.query(
      `SELECT action_type AS "actionType", target_id AS id
       FROM (
         SELECT 'like'::text AS action_type, target_id, created_at
         FROM likes WHERE sender_id = $1
         UNION ALL
         SELECT 'pass'::text AS action_type, passed_user_id AS target_id, created_at
         FROM profile_passes WHERE passer_id = $1
       ) recent_actions
       ORDER BY created_at DESC, action_type ASC
       LIMIT 1`,
      [req.authUser.id]
    );
    const previewAction = preview.rows[0];
    if (!previewAction) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'no_discovery_action_to_undo' });
    }
    await acquireGiftSafetyUserLocks(client, req.authUser.id, previewAction.id);
    const actorIdentity = await client.query(
      `SELECT p.user_id AS id, p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime,
              iv.status AS identity_status, iv.provider_environment AS identity_environment,
              l3.status AS l3_status, l3.expires_at AS l3_expires_at
       FROM profiles p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN identity_verifications iv ON iv.user_id = p.user_id
       LEFT JOIN LATERAL identity_l3_current_decision(p.user_id) l3 ON TRUE
       WHERE p.user_id = $1 FOR SHARE OF p`,
      [req.authUser.id]
    );
    const lockedIdentityActor = actorIdentity.rows[0];
    if (!lockedIdentityActor || !canIdentityInteract({
      gender: lockedIdentityActor.gender, status: lockedIdentityActor.identity_status, environment: lockedIdentityActor.identity_environment, l3Status: lockedIdentityActor.l3_status, l3ExpiresAt: lockedIdentityActor.l3_expires_at
    })) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'identity_verification_required', requiredLevel: 'L2_AND_L3' });
    }

    const actor = await client.query(
      `SELECT u.id, p.gender, u.female_trial_ends_at, u.premium_until, u.premium_lifetime
       FROM users u JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1 AND u.status = 'active' FOR SHARE OF u, p`,
      [req.authUser.id]
    );
    if (!actor.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    const actorGender = actor.rows[0].gender;
    const latest = await client.query(
      `SELECT action_type AS "actionType", target_id AS id
       FROM (
         SELECT 'like'::text AS action_type, target_id, created_at
         FROM likes WHERE sender_id = $1
         UNION ALL
         SELECT 'pass'::text AS action_type, passed_user_id AS target_id, created_at
         FROM profile_passes WHERE passer_id = $1
       ) recent_actions
       ORDER BY created_at DESC, action_type ASC
       LIMIT 1`,
      [req.authUser.id]
    );
    const action = latest.rows[0];
    if (action && (action.actionType !== previewAction.actionType ||
        String(action.id).toLowerCase() !== String(previewAction.id).toLowerCase())) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'discovery_action_changed_retry' });
    }
    if (!action) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'no_discovery_action_to_undo' });
    }

    const profileResult = await client.query(
      `SELECT p.user_id AS id, p.display_name AS "displayName",
              EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.birth_date))::int AS age,
              p.gender, p.country, p.city, p.bio, p.photo_urls AS "photoUrls",
              p.occupation, p.education, p.languages,
              p.relationship_intent AS "relationshipIntent",
              p.family_format AS "familyFormat", p.has_children AS "hasChildren",
              p.wants_children AS "wantsChildren",
              p.children_living_arrangement AS "childrenLivingArrangement",
              NULL::int AS "financialAlignment"
       FROM profiles p JOIN users u ON u.id = p.user_id
       WHERE p.user_id = $1 AND u.status = 'active' AND p.is_visible = TRUE
         AND p.birth_date IS NOT NULL
         AND p.children_disclosure_confirmed_at IS NOT NULL AND p.has_children IS NOT NULL
         AND (p.gender <> 'male' OR EXISTS (
           SELECT 1 FROM identity_verifications iv
           WHERE iv.user_id = p.user_id AND iv.provider = 'didit'
             AND iv.status = 'verified' AND iv.provider_environment = 'live'
         ) AND identity_l3_has_active_approval(p.user_id))
          AND p.gender <> $3
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $2 AND b.blocked_id = p.user_id)
              OR (b.blocker_id = p.user_id AND b.blocked_id = $2)
         )`,
      [action.id, req.authUser.id, actorGender]
    );
    if (!profileResult.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'profile_not_available' });
    }
    if (action.actionType === 'like') {
      const removed = await client.query(
        `DELETE FROM likes l
         WHERE l.sender_id = $1 AND l.target_id = $2
           AND NOT EXISTS (
             SELECT 1 FROM matches m
             WHERE m.status = 'active'
               AND ((m.user_a_id = $1 AND m.user_b_id = $2)
                 OR (m.user_a_id = $2 AND m.user_b_id = $1))
           )
         RETURNING l.target_id`,
        [req.authUser.id, action.id]
      );
      if (!removed.rowCount) {
        const matched = await client.query(
          `SELECT 1 FROM matches m
           WHERE m.status = 'active'
             AND ((m.user_a_id = $1 AND m.user_b_id = $2)
               OR (m.user_a_id = $2 AND m.user_b_id = $1))
           LIMIT 1`,
          [req.authUser.id, action.id]
        );
        await client.query('ROLLBACK');
        return res.status(matched.rowCount ? 409 : 404).json({
          error: matched.rowCount ? 'cannot_undo_like_after_match' : 'like_not_found'
        });
      }
    } else if (action.actionType === 'pass') {
      const removed = await client.query(
        'DELETE FROM profile_passes WHERE passer_id = $1 AND passed_user_id = $2 RETURNING passed_user_id',
        [req.authUser.id, action.id]
      );
      if (!removed.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'pass_not_found' });
      }
    } else {
      await client.query('ROLLBACK');
      return res.status(500).json({ error: 'unknown_discovery_action' });
    }

    // Reserve only after the undo mutation is ready to commit, minimizing the
    // gap between recording the new UTC-day exposure and returning the card.
    const exposure = await reserveFemaleProfileExposure(client, actor.rows[0], profileResult.rows[0].id);
    if (!exposure.allowed) {
      await client.query('ROLLBACK');
      return res.status(429).json({
        error: 'daily_profile_limit_reached',
        dailyQuota: { limit: FEMALE_FREE_DAILY_PROFILE_LIMIT, used: exposure.used, remaining: 0, timezone: 'UTC' }
      });
    }
    if (actor.rows[0].gender === 'female') {
      const finalPolicyClock = await client.query(
        `SELECT policy_now, (policy_now AT TIME ZONE 'UTC')::date AS exposure_date
         FROM (SELECT ${FEMALE_POLICY_CLOCK_SQL} AS policy_now) AS policy_clock`
      );
      const quotaRequiredAtCommit = actor.rows[0].gender === 'female' &&
        !hasFemalePremiumAccess(actor.rows[0], new Date(finalPolicyClock.rows[0].policy_now).getTime());
      if (quotaRequiredAtCommit !== exposure.quotaApplied ||
          (quotaRequiredAtCommit && String(finalPolicyClock.rows[0].exposure_date) !== String(exposure.exposureDate))) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'quota_policy_changed_retry' });
      }
    }

    await client.query('COMMIT');
    return res.json({
      type: action.actionType,
      profile: profileResult.rows[0],
      dailyQuota: exposure.used === null ? null : {
        limit: FEMALE_FREE_DAILY_PROFILE_LIMIT,
        used: exposure.used,
        remaining: remainingFemaleDailyProfiles(exposure.used),
        timezone: 'UTC'
      }
    });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Discovery undo failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'discovery_undo_failed' });
  } finally {
    client?.release();
  }
});

app.get('/api/matches', requireSession, async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    // Acquire the requester and every counterpart in one stable UUID order.
    // Re-read after locking so deletion, suspension and either-direction block
    // cannot race a stale authenticated request.
    const pairs = await client.query(
      `SELECT CASE WHEN m.user_a_id = $1 THEN m.user_b_id ELSE m.user_a_id END AS partner_id
       FROM matches m
       LEFT JOIN LATERAL (
         SELECT created_at FROM messages
         WHERE match_id = m.id AND deleted_at IS NULL
         ORDER BY created_at DESC LIMIT 1
       ) latest ON TRUE
       WHERE (m.user_a_id = $1 OR m.user_b_id = $1) AND m.status = 'active'
       ORDER BY COALESCE(latest.created_at, m.created_at) DESC
       LIMIT 100`,
      [req.authUser.id]
    );
    const partnerIds = pairs.rows.map(pair => pair.partner_id);
    await acquireGiftSafetyUserLocks(client, req.authUser.id, ...partnerIds);
    const account = await client.query(
      "SELECT 1 FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!account.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    const result = await client.query(
      `SELECT m.id,
         m.created_at + INTERVAL '72 hours' AS "chatExpiresAt",
         (m.created_at + INTERVAL '72 hours' <= clock_timestamp()) AS "chatExpired",
         other.user_id AS "partnerId", other.display_name AS "displayName",
         EXTRACT(YEAR FROM AGE(CURRENT_DATE, other.birth_date))::int AS age,
         other.country, other.city,
         LEFT(latest.body, 240) AS "lastMessage", latest.created_at AS "lastMessageAt"
       FROM matches m
       JOIN profiles other ON other.user_id = CASE WHEN m.user_a_id = $1 THEN m.user_b_id ELSE m.user_a_id END
       JOIN users me ON me.id = $1 AND me.status = 'active'
       JOIN users partner ON partner.id = other.user_id AND partner.status = 'active'
       LEFT JOIN LATERAL (
         SELECT body, created_at FROM messages
         WHERE match_id = m.id AND deleted_at IS NULL
         ORDER BY created_at DESC LIMIT 1
       ) latest ON TRUE
       WHERE (m.user_a_id = $1 OR m.user_b_id = $1) AND m.status = 'active'
         AND other.user_id = ANY($2::uuid[])
         AND (other.gender <> 'male' OR EXISTS (
           SELECT 1 FROM identity_verifications iv
           WHERE iv.user_id = other.user_id AND iv.provider = 'didit'
             AND iv.status = 'verified' AND iv.provider_environment = 'live'
         ) AND identity_l3_has_active_approval(other.user_id))
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $1 AND b.blocked_id = other.user_id)
              OR (b.blocker_id = other.user_id AND b.blocked_id = $1)
         )
       ORDER BY COALESCE(latest.created_at, m.created_at) DESC
       LIMIT 100`,
      [req.authUser.id, partnerIds]
    );
    await client.query('COMMIT');
    return res.json({ matches: result.rows });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Match list failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'match_list_failed' });
  } finally {
    client?.release();
  }
});

app.get('/api/matches/:matchId/compatibility', profileActionLimiter, requireSession, async (req, res) => {
  if (!isUuid(req.params.matchId)) return res.status(400).json({ error: 'invalid_match_id' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const preview = await client.query(
      'SELECT user_a_id, user_b_id FROM matches WHERE id = $1 AND status = \'active\' AND (user_a_id = $2 OR user_b_id = $2) LIMIT 1',
      [req.params.matchId, req.authUser.id]
    );
    if (!preview.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'match_not_found' });
    }
    const partnerId = preview.rows[0].user_a_id === req.authUser.id
      ? preview.rows[0].user_b_id
      : preview.rows[0].user_a_id;
    await acquireGiftSafetyUserLocks(client, req.authUser.id, partnerId);
    const access = await client.query(
      `SELECT m.user_a_id, m.user_b_id
       FROM matches m
       JOIN users me ON me.id = $2 AND me.status = 'active'
       JOIN users partner ON partner.id = $3 AND partner.status = 'active'
       JOIN profiles actor_profile ON actor_profile.user_id = me.id
       JOIN profiles partner_profile ON partner_profile.user_id = partner.id
       WHERE m.id = $1 AND m.status = 'active'
         AND ((m.user_a_id = $2 AND m.user_b_id = $3) OR (m.user_a_id = $3 AND m.user_b_id = $2))
         AND (actor_profile.gender <> 'male' OR (
           EXISTS (
             SELECT 1 FROM identity_verifications actor_iv
             WHERE actor_iv.user_id = me.id AND actor_iv.provider = 'didit'
               AND actor_iv.status = 'verified' AND actor_iv.provider_environment = 'live'
           ) AND identity_l3_has_active_approval(me.id)
         ))
         AND (partner_profile.gender <> 'male' OR (
           EXISTS (
             SELECT 1 FROM identity_verifications iv
             WHERE iv.user_id = partner.id AND iv.provider = 'didit'
               AND iv.status = 'verified' AND iv.provider_environment = 'live'
           ) AND identity_l3_has_active_approval(partner.id)
         ))
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $2 AND b.blocked_id = $3)
              OR (b.blocker_id = $3 AND b.blocked_id = $2)
         )
       FOR SHARE OF m, me, partner`,
      [req.params.matchId, req.authUser.id, partnerId]
    );
    if (!access.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'match_not_found' });
    }
    const assessments = await client.query(
      'SELECT user_id, answers, dealbreakers, assessment_version AS "assessmentVersion" FROM relationship_assessments WHERE user_id = ANY($1::uuid[])',
      [[req.authUser.id, partnerId]]
    );
    const byUser = new Map(assessments.rows.map(row => [row.user_id, row]));
    const mine = byUser.get(req.authUser.id);
    const theirs = byUser.get(partnerId);
    const missingForCurrentVersion = assessmentVersionGaps(
      mine?.assessmentVersion,
      theirs?.assessmentVersion
    );
    if (!mine || !theirs || missingForCurrentVersion.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'assessment_incomplete',
        requiredVersion: ASSESSMENT_VERSION,
        missingForCurrentVersion
      });
    }
    if (!isValidAssessment(mine.answers) || !isValidAssessment(theirs.answers) ||
        !isValidDealbreakers(mine.dealbreakers) || !isValidDealbreakers(theirs.dealbreakers)) {
      await client.query('ROLLBACK');
      return res.status(503).json({ error: 'assessment_data_unavailable' });
    }
    const compatibility = assessmentCompatibilityBreakdown(
      mine.answers, theirs.answers, mine.dealbreakers, theirs.dealbreakers
    );
    await client.query('COMMIT');
    return res.json(compatibility);
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Match compatibility read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'match_compatibility_failed' });
  } finally {
    client?.release();
  }
});

app.get('/api/matches/:matchId/messages', requireSession, async (req, res) => {
  if (!isUuid(req.params.matchId)) return res.status(400).json({ error: 'invalid_match_id' });
  const { limit, offset, latest, beforeCreatedAt, beforeId, invalidCursor } = normalizeMatchMessageHistoryOptions(req.query);
  if (invalidCursor) return res.status(400).json({ error: 'invalid_message_history_cursor' });
  const order = matchMessageHistoryOrder(latest);
  const hasCursor = latest && beforeCreatedAt !== null && beforeId !== null;
  const cursorClause = hasCursor ? 'AND (created_at, id) < ($4::timestamptz, $5::uuid)' : '';
  const queryOffset = hasCursor ? 0 : offset;

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const pair = await client.query(
      `SELECT user_a_id, user_b_id FROM matches
       WHERE id = $1 AND (user_a_id = $2 OR user_b_id = $2) LIMIT 1`,
      [req.params.matchId, req.authUser.id]
    );
    if (!pair.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'match_not_found' });
    }

    const { user_a_id: userAId, user_b_id: userBId } = pair.rows[0];
    // Reads participate in the same account-safety lock protocol as deletion
    // and blocking. A stale session cannot read private history after either
    // operation has won the lock.
    await acquireGiftSafetyUserLocks(client, userAId, userBId);
    const access = await client.query(
      `SELECT 1
       FROM matches m
       JOIN users account_a ON account_a.id = m.user_a_id AND account_a.status = 'active'
       JOIN users account_b ON account_b.id = m.user_b_id AND account_b.status = 'active'
       WHERE m.id = $1 AND m.status = 'active'
         AND (m.user_a_id = $2 OR m.user_b_id = $2)
         AND EXISTS (
           SELECT 1 FROM profiles partner_profile
           WHERE partner_profile.user_id = CASE WHEN m.user_a_id = $2 THEN m.user_b_id ELSE m.user_a_id END
             AND (partner_profile.gender <> 'male' OR EXISTS (
               SELECT 1 FROM identity_verifications iv
               WHERE iv.user_id = partner_profile.user_id AND iv.provider = 'didit'
                 AND iv.status = 'verified' AND iv.provider_environment = 'live'
             ) AND identity_l3_has_active_approval(partner_profile.user_id))
         )
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = m.user_a_id AND b.blocked_id = m.user_b_id)
              OR (b.blocker_id = m.user_b_id AND b.blocked_id = m.user_a_id)
         )
       LIMIT 1`,
      [req.params.matchId, req.authUser.id]
    );
    if (!access.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'match_not_found' });
    }

    const result = await client.query(
      `SELECT id, sender_id AS "senderId", body AS text, created_at AS "createdAt",
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorCreatedAt"
       FROM messages WHERE match_id = $1 AND deleted_at IS NULL ${cursorClause}
       ORDER BY created_at ${order}, id ${order} LIMIT $2 OFFSET $3`,
      hasCursor
        ? [req.params.matchId, limit, queryOffset, beforeCreatedAt, beforeId]
        : [req.params.matchId, limit, queryOffset]
    );
    await client.query('COMMIT');
    return res.json({
      messages: toChronologicalMessageHistory(result.rows, latest),
      pagination: { limit, offset, latest }
    });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Message history failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'message_history_failed' });
  } finally {
    client?.release();
  }
});

const messageLimiter = rateLimit({
  ...(pool ? { store: new PostgresRateLimitStore(pool, 'message') } : {}),
  windowMs: 5 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_messages' }
});

app.post('/api/matches/:matchId/messages', messageLimiter, validateRequestOrigin, requireSession, async (req, res) => {
  if (!isUuid(req.params.matchId)) return res.status(400).json({ error: 'invalid_match_id' });
  const body = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!body || body.length > 4000) return res.status(400).json({ error: 'message_must_be_1_to_4000_characters' });

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const preview = await client.query(
      'SELECT user_a_id, user_b_id FROM matches WHERE id = $1 AND (user_a_id = $2 OR user_b_id = $2) LIMIT 1',
      [req.params.matchId, req.authUser.id]
    );
    if (preview.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'match_not_found' });
    }
    const recipientId = preview.rows[0].user_a_id === req.authUser.id ? preview.rows[0].user_b_id : preview.rows[0].user_a_id;
    // Lock both accounts before revalidating the match. A deletion/suspension
    // that wins this lock must prevent a stale authenticated message from landing.
    await acquireGiftSafetyUserLocks(client, req.authUser.id, recipientId);
    const activeSender = await client.query(
      "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!activeSender.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    const actorIdentity = await client.query(
      `SELECT p.gender, iv.status AS identity_status, iv.provider_environment AS identity_environment,
              l3.status AS l3_status, l3.expires_at AS l3_expires_at
       FROM profiles p LEFT JOIN identity_verifications iv ON iv.user_id = p.user_id
       LEFT JOIN LATERAL identity_l3_current_decision(p.user_id) l3 ON TRUE
       WHERE p.user_id = $1 FOR SHARE OF p`,
      [req.authUser.id]
    );
    const actor = actorIdentity.rows[0];
    if (!actor || !canIdentityInteract({
      gender: actor.gender, status: actor.identity_status, environment: actor.identity_environment, l3Status: actor.l3_status, l3ExpiresAt: actor.l3_expires_at
    })) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'identity_verification_required', requiredLevel: 'L2_AND_L3' });
    }
    const access = await client.query(
      `SELECT m.user_a_id, m.user_b_id,
              m.created_at + INTERVAL '72 hours' AS chat_expires_at,
              (m.created_at + INTERVAL '72 hours' <= clock_timestamp()) AS chat_expired
       FROM matches m
       JOIN users sender ON sender.id = $2 AND sender.status = 'active'
       JOIN users recipient ON recipient.id = $3 AND recipient.status = 'active'
       WHERE m.id = $1 AND m.status = 'active'
         AND ((m.user_a_id = $2 AND m.user_b_id = $3) OR (m.user_a_id = $3 AND m.user_b_id = $2))
         AND EXISTS (
           SELECT 1 FROM profiles recipient_profile
           WHERE recipient_profile.user_id = $3
             AND (recipient_profile.gender <> 'male' OR EXISTS (
               SELECT 1 FROM identity_verifications iv
               WHERE iv.user_id = recipient_profile.user_id AND iv.provider = 'didit'
                 AND iv.status = 'verified' AND iv.provider_environment = 'live'
             ) AND identity_l3_has_active_approval(recipient_profile.user_id))
         )
       FOR UPDATE OF m, sender, recipient`,
      [req.params.matchId, req.authUser.id, recipientId]
    );
    if (access.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'match_not_found' });
    }
    if (access.rows[0].chat_expired) {
      await client.query('ROLLBACK');
      return res.status(410).json({ error: 'chat_window_expired', chatExpiresAt: new Date(access.rows[0].chat_expires_at).toISOString() });
    }
    // Blocking either participant must stop new messages as well as history reads.
    // Both account-safety locks are already held, so this check is serialized
    // with block/unblock operations and cannot race a newly committed block.
    const block = await client.query(
      `SELECT 1 FROM user_blocks
       WHERE (blocker_id = $1 AND blocked_id = $2)
          OR (blocker_id = $2 AND blocked_id = $1)
       LIMIT 1`,
      [req.authUser.id, recipientId]
    );
    if (block.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'match_not_found' });
    }
    const screening = await screenTextPrivate(body, 'message');
    const result = await client.query(
      `INSERT INTO messages (match_id, sender_id, body) VALUES ($1, $2, $3)
       RETURNING id, sender_id AS "senderId", body AS text, created_at AS "createdAt"`,
      [req.params.matchId, req.authUser.id, body]
    );
    await persistScreening(req.authUser.id, 'message', screening, client);
    // Keep notification creation inside the account-locked transaction so a
    // recipient deletion cannot race and leave a notification on a deleted account.
    await createNotification(recipientId, 'new_message', { matchId: req.params.matchId }, null, client);
    await client.query('COMMIT');
    return res.status(201).json({ message: result.rows[0], screening: { engine: screening.engine, externalProcessing: false, flaggedForReview: screening.requiresReview } });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Message send failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'message_send_failed' });
  } finally {
    client?.release();
  }
});


app.get('/api/notifications', requireSession, async (req, res) => {
  const limit = Number.parseInt(String(req.query.limit ?? '20'), 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return res.status(400).json({ error: 'invalid_pagination' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    // Serialize notification reads with account deletion. requireSession may
    // have authenticated immediately before deletion began, so recheck status
    // only after acquiring the shared account-safety lock.
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const account = await client.query(
      "SELECT 1 FROM users WHERE id = $1 AND status = 'active' LIMIT 1",
      [req.authUser.id]
    );
    if (!account.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'not_authenticated' });
    }
    const result = await client.query(
      'SELECT id, type, metadata, created_at AS "createdAt", read_at AS "readAt" FROM user_notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2',
      [req.authUser.id, limit]
    );
    const count = await client.query('SELECT COUNT(*)::int AS count FROM user_notifications WHERE user_id = $1 AND read_at IS NULL', [req.authUser.id]);
    await client.query('COMMIT');
    return res.json({ notifications: result.rows, unreadCount: count.rows[0]?.count || 0 });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Notification list failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'notification_list_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/notifications/read-all', validateRequestOrigin, requireSession, async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const account = await client.query("SELECT 1 FROM users WHERE id = $1 AND status = 'active' LIMIT 1", [req.authUser.id]);
    if (!account.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'not_authenticated' });
    }
    await client.query('UPDATE user_notifications SET read_at = statement_timestamp() WHERE user_id = $1 AND read_at IS NULL', [req.authUser.id]);
    await client.query('COMMIT');
    return res.status(204).end();
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Notification read-all failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'notification_update_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/notifications/:notificationId/read', validateRequestOrigin, requireSession, async (req, res) => {
  if (!isUuid(req.params.notificationId)) return res.status(400).json({ error: 'invalid_notification_id' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const account = await client.query("SELECT 1 FROM users WHERE id = $1 AND status = 'active' LIMIT 1", [req.authUser.id]);
    if (!account.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'not_authenticated' });
    }
    const result = await client.query(
      'UPDATE user_notifications SET read_at = COALESCE(read_at, statement_timestamp()) WHERE id = $1 AND user_id = $2 RETURNING id',
      [req.params.notificationId, req.authUser.id]
    );
    if (!result.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'notification_not_found' });
    }
    await client.query('COMMIT');
    return res.status(204).end();
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Notification update failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'notification_update_failed' });
  } finally {
    client?.release();
  }
});

app.get('/api/blocks', requireSession, async (req, res) => {
  try {
    const read = await withActiveAccountRead(req.authUser.id, client => client.query(
      `SELECT b.blocked_id AS id, p.display_name AS "displayName", b.created_at AS "createdAt"
       FROM user_blocks b JOIN profiles p ON p.user_id = b.blocked_id
       WHERE b.blocker_id = $1 ORDER BY b.created_at DESC`,
      [req.authUser.id]
    ));
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    return res.json({ blocks: read.value.rows });
  } catch (error) {
    console.error('Block list failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'block_list_failed' });
  }
});

app.post('/api/blocks/:targetId', profileActionLimiter, validateRequestOrigin, requireSession, async (req, res) => {
  const targetId = req.params.targetId;
  if (!isUuid(targetId) || targetId === req.authUser.id) return res.status(400).json({ error: 'invalid_block_target' });
  let client = await pool.connect().catch(() => null);
  if (!client) return res.status(503).json({ error: 'database_unavailable' });
  try {
    await client.query('BEGIN');
    // Account locks precede the shared pair lock, matching gift creation and
    // acceptance so deletion/suspension cannot be followed by a stale block.
    await acquireGiftSafetyUserLocks(client, req.authUser.id, targetId);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('gift-safety:' || LEAST($1::uuid, $2::uuid)::text || ':' || GREATEST($1::uuid, $2::uuid)::text))",
      [req.authUser.id, targetId]
    );
    const activeAccounts = await client.query(
      "SELECT id FROM users WHERE id = ANY($1::uuid[]) AND status = 'active' ORDER BY id FOR SHARE",
      [[req.authUser.id, targetId]]
    );
    const activeIds = new Set(activeAccounts.rows.map(row => String(row.id).toLowerCase()));
    if (!activeIds.has(String(req.authUser.id).toLowerCase())) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (!activeIds.has(String(targetId).toLowerCase())) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'target_not_available' });
    }
    await client.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.authUser.id, targetId]);
    await client.query('DELETE FROM likes WHERE (sender_id = $1 AND target_id = $2) OR (sender_id = $2 AND target_id = $1)', [req.authUser.id, targetId]);
    await client.query('DELETE FROM profile_passes WHERE (passer_id = $1 AND passed_user_id = $2) OR (passer_id = $2 AND passed_user_id = $1)', [req.authUser.id, targetId]);
    await client.query(`UPDATE matches SET status = 'blocked'
      WHERE user_a_id = LEAST($1::uuid, $2::uuid) AND user_b_id = GREATEST($1::uuid, $2::uuid) AND status = 'active'`, [req.authUser.id, targetId]);
    // Block all pre-dispatch gifts for this pair, including accepted orders with
    // a verified address. Clear the address-vault reference in the same transaction
    // so a later worker cannot use stale address access after the safety event.
    // Payment is deliberately not simulated or rewritten here; active payment states
    // require provider reconciliation before any refund/void is recorded.
    const blockedGifts = await client.query(
      `WITH candidates AS (
         SELECT id, status AS previous_status, (address_vault_ref IS NOT NULL) AS had_address_pointer
         FROM gift_delivery_orders
         WHERE ((sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1))
           AND (status IN ('awaiting_recipient_consent', 'recipient_accepted', 'address_verified', 'fulfilment_authorized', 'dispatched', 'delivery_failed')
             OR (address_vault_ref IS NOT NULL AND status <> 'delivered'))
         ORDER BY id
         FOR UPDATE
       )
       UPDATE gift_delivery_orders AS o
       SET status = CASE
             WHEN c.previous_status IN ('dispatched', 'delivery_failed') THEN 'reported'
             WHEN c.previous_status IN ('reported', 'blocked', 'declined', 'expired', 'cancelled', 'refund_pending', 'refunded') THEN c.previous_status
             ELSE 'blocked'
           END,
           address_vault_ref = NULL, address_verified_at = NULL, updated_at = statement_timestamp()
       FROM candidates AS c
       WHERE o.id = c.id
       RETURNING o.id, o.sender_id, o.recipient_id, c.previous_status, c.had_address_pointer, o.status AS next_status, o.payment_status`,
      [req.authUser.id, targetId]
    );
    for (const gift of blockedGifts.rows) {
      if (gift.had_address_pointer) {
        await revokeGiftAddressVaultEntry(client, {
          orderId: gift.id,
          recipientUserId: gift.recipient_id,
          actorUserId: req.authUser.id
        });
      }
      const eventType = gift.next_status === 'reported' ? 'reported' : 'blocked';
      await client.query(
        `INSERT INTO gift_delivery_order_events (order_id, actor_user_id, actor_type, event_type, from_status, to_status, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [gift.id, req.authUser.id, gift.sender_id === req.authUser.id ? 'sender' : 'recipient', eventType, gift.previous_status, gift.next_status,
          JSON.stringify({ addressRevoked: gift.had_address_pointer })]
      );
      await enqueueGiftSafetyPaymentReconciliation(client, gift, {
        actorUserId: req.authUser.id,
        actorType: gift.sender_id === req.authUser.id ? 'sender' : 'recipient'
      });
    }
    await client.query('COMMIT');
    return res.status(204).end();
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Block user failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'block_user_failed' });
  } finally {
    client?.release();
  }
});

app.delete('/api/blocks/:targetId', profileActionLimiter, validateRequestOrigin, requireSession, async (req, res) => {
  const targetId = req.params.targetId;
  if (!isUuid(targetId) || targetId === req.authUser.id) return res.status(400).json({ error: 'invalid_block_target' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id, targetId);
    await acquireGiftSafetyPairLock(client, req.authUser.id, targetId);
    const active = await client.query(
      "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!active.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    await client.query('DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [req.authUser.id, targetId]);
    await client.query('COMMIT');
    return res.status(204).end();
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Unblock user failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'unblock_user_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/reports', reportLimiter, validateRequestOrigin, requireSession, async (req, res) => {
  const reportedUserId = req.body?.reportedUserId;
  const category = req.body?.category;
  const details = typeof req.body?.details === 'string' ? req.body.details.trim() : '';
  const validCategories = ['spam', 'fake_profile', 'harassment', 'safety', 'children_misrepresentation', 'duplicate_profile', 'other'];
  if (!isUuid(reportedUserId) || reportedUserId === req.authUser.id) {
    return res.status(400).json({ error: 'invalid_report_target' });
  }
  if (!validCategories.includes(category) || details.length > 2000) {
    return res.status(400).json({ error: 'invalid_report_details' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    // Lock both accounts before the pair so account deletion/suspension cannot
    // be followed by a report created from a stale authenticated request.
    await acquireGiftSafetyUserLocks(client, req.authUser.id, reportedUserId);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('gift-safety:' || LEAST($1::uuid, $2::uuid)::text || ':' || GREATEST($1::uuid, $2::uuid)::text))",
      [req.authUser.id, reportedUserId]
    );
    const accounts = await client.query(
      "SELECT id, status FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE",
      [[req.authUser.id, reportedUserId]]
    );
    const accountsById = new Map(accounts.rows.map(row => [String(row.id).toLowerCase(), row.status]));
    if (accountsById.get(String(req.authUser.id).toLowerCase()) !== 'active') {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    // Suspended targets may still be reported; deleted targets are unavailable.
    if (!accountsById.has(String(reportedUserId).toLowerCase()) ||
        accountsById.get(String(reportedUserId).toLowerCase()) === 'deleted') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'reported_user_not_found' });
    }
    const result = await client.query(
      `INSERT INTO user_reports (reporter_id, reported_user_id, category, details)
       VALUES ($1, $2, $3, $4) RETURNING id, status, created_at AS "createdAt"`,
      [req.authUser.id, reportedUserId, category, details]
    );
    // A report immediately suspends every pre-dispatch gift for this pair,
    // including accepted/address-verified orders. Remove the address-vault reference
    // atomically; do not simulate a payment void/refund without provider reconciliation.
    const reportedGifts = await client.query(
      `WITH candidates AS (
         SELECT id, status AS previous_status, (address_vault_ref IS NOT NULL) AS had_address_pointer
         FROM gift_delivery_orders
         WHERE ((sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1))
           AND (status IN ('awaiting_recipient_consent', 'recipient_accepted', 'address_verified', 'fulfilment_authorized', 'dispatched', 'delivery_failed')
             OR (address_vault_ref IS NOT NULL AND status <> 'delivered'))
         ORDER BY id
         FOR UPDATE
       )
       UPDATE gift_delivery_orders AS o
       SET status = CASE
             WHEN c.previous_status IN ('dispatched', 'delivery_failed') THEN 'reported'
             WHEN c.previous_status IN ('reported', 'blocked', 'declined', 'expired', 'cancelled', 'refund_pending', 'refunded') THEN c.previous_status
             ELSE 'reported'
           END,
           address_vault_ref = NULL, address_verified_at = NULL, updated_at = statement_timestamp()
       FROM candidates AS c
       WHERE o.id = c.id
       RETURNING o.id, o.sender_id, o.recipient_id, c.previous_status, c.had_address_pointer, o.status AS next_status, o.payment_status`,
      [req.authUser.id, reportedUserId]
    );
    for (const gift of reportedGifts.rows) {
      if (gift.had_address_pointer) {
        await revokeGiftAddressVaultEntry(client, {
          orderId: gift.id,
          recipientUserId: gift.recipient_id,
          actorUserId: req.authUser.id
        });
      }
      await client.query(
        `INSERT INTO gift_delivery_order_events (order_id, actor_user_id, actor_type, event_type, from_status, to_status, metadata)
         VALUES ($1, $2, $3, 'reported', $4, $5, $6::jsonb)`,
        [gift.id, req.authUser.id, gift.sender_id === req.authUser.id ? 'sender' : 'recipient', gift.previous_status, gift.next_status,
          JSON.stringify({ addressRevoked: gift.had_address_pointer })]
      );
      await enqueueGiftSafetyPaymentReconciliation(client, gift, {
        actorUserId: req.authUser.id,
        actorType: gift.sender_id === req.authUser.id ? 'sender' : 'recipient'
      });
    }
    await client.query('COMMIT');
    return res.status(201).json({ report: result.rows[0] });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Report submission failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'report_submission_failed' });
  } finally {
    client?.release();
  }
});

app.get('/api/admin/screenings', requireSession, async (req, res) => {
  try {
    const read = await withActiveModeratorRead(req.authUser.id, async client => {
      const result = await client.query(
        "SELECT s.id, s.user_id AS \"userId\", s.scope, s.flags, s.severity, s.engine_version AS \"engineVersion\", s.review_status AS \"reviewStatus\", s.created_at AS \"createdAt\" FROM user_safety_screenings s JOIN users u ON u.id = s.user_id AND u.status = 'active' WHERE s.review_status = 'pending' ORDER BY s.created_at DESC LIMIT 100"
      );
      return result.rows;
    });
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    if (read.value.forbidden) return res.status(403).json({ error: 'moderator_access_required' });
    return res.json({ screenings: read.value, rawTextStored: false, externalProcessing: false });
  } catch (error) {
    console.error('Screening queue failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'screening_queue_failed' });
  }
});

app.get('/api/admin/reports', requireSession, async (req, res) => {
  if (!['admin', 'moderator'].includes(req.authUser.role)) return res.status(403).json({ error: 'moderator_access_required' });
  const limit = Number.parseInt(String(req.query.limit ?? '50'), 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return res.status(400).json({ error: 'invalid_pagination' });
  try {
    const read = await withActiveModeratorRead(req.authUser.id, async client => {
      const result = await client.query(
        `SELECT r.id, r.reporter_ref AS "reporterId", r.reported_user_ref AS "reportedUserId",
                r.reporter_id AS "reporterLiveUserId",
                r.reported_user_id AS "reportedLiveUserId",
                r.category, r.details, r.status, r.created_at AS "createdAt",
                p.display_name AS "reportedDisplayName"
         FROM user_reports r
         LEFT JOIN profiles p ON p.user_id = r.reported_user_id
         WHERE r.status IN ('open', 'reviewing')
         ORDER BY r.created_at ASC LIMIT $1`,
        [limit]
      );
      return result.rows;
    });
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    if (read.value.forbidden) return res.status(403).json({ error: 'moderator_access_required' });
    return res.json({ reports: read.value });
  } catch (error) {
    console.error('Moderation report list failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'moderation_report_list_failed' });
  }
});

app.get('/api/admin/photos', requireSession, async (req, res) => {
  try {
    const read = await withActiveModeratorRead(req.authUser.id, async client => {
      const result = await client.query(
        `SELECT a.id, a.user_id AS "userId", p.display_name AS "displayName",
                a.mime_type AS "mimeType", a.width, a.height, a.created_at AS "createdAt"
         FROM photo_assets a JOIN profiles p ON p.user_id = a.user_id
         JOIN users u ON u.id = a.user_id
         WHERE a.review_status = 'pending' AND u.status = 'active'
         ORDER BY a.created_at ASC LIMIT 100`
      );
      return result.rows;
    });
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    if (read.value.forbidden) return res.status(403).json({ error: 'moderator_access_required' });
    return res.json({ photos: read.value });
  } catch (error) {
    console.error('Pending photo list failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'pending_photo_list_failed' });
  }
});

app.post('/api/admin/photos/:photoId/review', validateRequestOrigin, requireSession, async (req, res) => {
  if (!['admin', 'moderator'].includes(req.authUser.role)) return res.status(403).json({ error: 'moderator_access_required' });
  if (!isUuid(req.params.photoId) || !['approve', 'reject'].includes(req.body?.decision)) return res.status(400).json({ error: 'invalid_photo_review' });
  const status = req.body.decision === 'approve' ? 'approved' : 'rejected';
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const preview = await client.query(
      "SELECT user_id FROM photo_assets WHERE id = $1 AND review_status = 'pending'",
      [req.params.photoId]
    );
    if (!preview.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'pending_photo_not_found' });
    }
    const ownerId = preview.rows[0].user_id;
    await acquireGiftSafetyUserLocks(client, req.authUser.id, ownerId);
    const moderator = await client.query(
      "SELECT role FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!moderator.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (!['admin', 'moderator'].includes(moderator.rows[0].role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'moderator_access_required' });
    }
    const result = await client.query(
      `UPDATE photo_assets SET review_status = $2
       WHERE id = $1 AND user_id = $3 AND review_status = 'pending'
         AND EXISTS (SELECT 1 FROM users WHERE id = $3 AND status = 'active')
       RETURNING id, user_id AS "userId"`,
      [req.params.photoId, status, ownerId]
    );
    if (!result.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'pending_photo_not_found' });
    }
    await client.query(
      'INSERT INTO moderation_audit_log (moderator_id, action, target_type, target_id, reason, details) VALUES ($1, $2, $3, $4, $5, $6::jsonb)',
      [req.authUser.id, 'photo_' + status, 'photo_asset', req.params.photoId, reason || null, JSON.stringify({ userId: result.rows[0].userId })]
    );
    await client.query('COMMIT');
    return res.json({ id: req.params.photoId, reviewStatus: status });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Photo moderation failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'photo_review_failed' });
  } finally {
    client?.release();
  }
});

app.get('/api/admin/voice-intros', profileActionLimiter, requireSession, async (req, res) => {
  try {
    const read = await withActiveModeratorRead(req.authUser.id, async client => {
      const result = await client.query(
        `SELECT a.id, a.user_id AS "userId", p.display_name AS "displayName",
                a.mime_type AS "mimeType", a.byte_size AS "byteSize",
                a.duration_ms AS "durationMs", a.created_at AS "createdAt"
         FROM profile_voice_intros a
         JOIN profiles p ON p.user_id = a.user_id
         JOIN users u ON u.id = a.user_id
         WHERE a.review_status = 'pending' AND u.status = 'active'
         ORDER BY a.created_at ASC, a.id ASC LIMIT 100`
      );
      return result.rows;
    });
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    if (read.value.forbidden) return res.status(403).json({ error: 'moderator_access_required' });
    return res.json({ voiceIntros: read.value });
  } catch (error) {
    console.error('Pending voice intro list failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'pending_voice_intro_list_failed' });
  }
});

app.get('/api/admin/voice-intros/:voiceIntroId/audio', profileActionLimiter, requireSession, async (req, res) => {
  if (!isUuid(req.params.voiceIntroId)) return res.status(404).end();
  const key = parseVoiceIntroEncryptionKeyring();
  if (!key) return res.status(503).json({ error: 'voice_intro_encryption_not_configured' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const preview = await client.query(
      "SELECT user_id FROM profile_voice_intros WHERE id = $1 AND review_status = 'pending'",
      [req.params.voiceIntroId]
    );
    if (!preview.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).end();
    }
    const ownerId = preview.rows[0].user_id;
    await acquireGiftSafetyUserLocks(client, req.authUser.id, ownerId);
    const moderator = await client.query(
      "SELECT role FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!moderator.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (!['admin', 'moderator'].includes(moderator.rows[0].role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'moderator_access_required' });
    }
    const result = await client.query(
      `SELECT storage_path AS "storagePath", mime_type AS "mimeType"
       FROM profile_voice_intros
       WHERE id = $1 AND user_id = $2 AND review_status = 'pending'
         AND EXISTS (SELECT 1 FROM users WHERE id = $2 AND status = 'active')
         AND EXISTS (
           SELECT 1 FROM profile_voice_intro_consents c
           WHERE c.user_id = $2 AND c.consent_version = ${VOICE_INTRO_CONSENT_VERSION}
             AND c.withdrawn_at IS NULL
         )`,
      [req.params.voiceIntroId, ownerId]
    );
    if (!result.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).end();
    }
    await client.query(
      'INSERT INTO moderation_audit_log (moderator_id, action, target_type, target_id, reason, details) VALUES ($1, $2, $3, $4, $5, $6::jsonb)',
      [req.authUser.id, 'voice_intro_media_viewed', 'profile_voice_intro', req.params.voiceIntroId, null, JSON.stringify({ userId: ownerId })]
    );
    await ensurePrivateVoiceIntroStorageDirectory();
    const encrypted = await readFile(resolvePrivateVoiceIntroPath(result.rows[0].storagePath, voiceIntroStorageDir));
    const bytes = decryptVoiceIntro(encrypted, key);
    await client.query('COMMIT');
    res.setHeader('Content-Type', result.rows[0].mimeType);
    res.setHeader('Content-Length', bytes.length);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(bytes);
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    if (error?.code === 'ENOENT') return res.status(404).end();
    console.error('Moderator voice intro read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'voice_intro_review_audio_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/admin/voice-intros/:voiceIntroId/review', validateRequestOrigin, profileActionLimiter, requireSession, async (req, res) => {
  if (!isUuid(req.params.voiceIntroId) || !['approve', 'reject'].includes(req.body?.decision)) {
    return res.status(400).json({ error: 'invalid_voice_intro_review' });
  }
  const status = req.body.decision === 'approve' ? 'approved' : 'rejected';
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const preview = await client.query(
      "SELECT user_id FROM profile_voice_intros WHERE id = $1 AND review_status = 'pending'",
      [req.params.voiceIntroId]
    );
    if (!preview.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'pending_voice_intro_not_found' });
    }
    const ownerId = preview.rows[0].user_id;
    await acquireGiftSafetyUserLocks(client, req.authUser.id, ownerId);
    const moderator = await client.query(
      "SELECT role FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!moderator.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (!['admin', 'moderator'].includes(moderator.rows[0].role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'moderator_access_required' });
    }
    const reviewed = await persistVoiceIntroReview(client, {
      voiceIntroId: req.params.voiceIntroId,
      ownerId,
      moderatorId: req.authUser.id,
      status,
      reason
    });
    if (!reviewed) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'pending_voice_intro_not_found' });
    }
    await client.query('COMMIT');
    return res.json(reviewed);
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Voice intro moderation failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'voice_intro_review_failed' });
  } finally {
    client?.release();
  }
});

app.get('/api/admin/paddle-adjustment-reconciliation', requireSession, async (req, res) => {
  const limit = Number.parseInt(String(req.query.limit ?? '50'), 10);
  const afterCreatedAt = req.query.afterCreatedAt === undefined ? null : String(req.query.afterCreatedAt);
  const afterEventId = req.query.afterEventId === undefined ? null : String(req.query.afterEventId);
  const hasCursor = afterCreatedAt !== null || afterEventId !== null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (hasCursor && (!afterCreatedAt || !afterEventId ||
        !Number.isFinite(Date.parse(afterCreatedAt)) ||
        !/^evt_[a-z0-9]{26}$/i.test(afterEventId)))) {
    return res.status(400).json({ error: 'invalid_pagination' });
  }
  try {
    const read = await withActiveModeratorRead(req.authUser.id, async client => {
      const result = await client.query(
        `SELECT c.event_id AS "eventId", c.reason_code AS "reasonCode",
                to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
                webhook.event_type AS "eventType",
                COALESCE(e.adjustment_id, c.provider_adjustment_id) AS "adjustmentId",
                COALESCE(e.transaction_id, c.provider_transaction_id) AS "transactionId",
                c.provider_user_ref AS "providerUserRef", c.provider_plan AS "providerPlan",
                c.provider_subscription_id AS "providerSubscriptionId",
                e.action, e.status AS "adjustmentStatus",
                e.amount_minor_units AS "amountMinorUnits",
                e.currency_code AS "currencyCode", e.occurred_at AS "occurredAt"
         FROM paddle_adjustment_reconciliation_cases AS c
         JOIN paddle_webhook_events AS webhook USING (event_id)
         LEFT JOIN paddle_adjustment_events AS e USING (event_id)
         WHERE c.status = 'open'
           AND ($2::timestamptz IS NULL OR (c.created_at, c.event_id) > ($2::timestamptz, $3::text))
         ORDER BY c.created_at ASC, c.event_id ASC
         LIMIT $1`,
        [limit, afterCreatedAt, afterEventId]
      );
      return result.rows;
    });
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    if (read.value.forbidden) return res.status(403).json({ error: 'moderator_access_required' });
    const lastCase = read.value.at(-1);
    const nextCursor = read.value.length === limit && lastCase
      ? { createdAt: lastCase.createdAt, eventId: lastCase.eventId }
      : null;
    return res.json({ cases: read.value, nextCursor });
  } catch (error) {
    console.error('Paddle adjustment reconciliation queue failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'paddle_adjustment_reconciliation_queue_failed' });
  }
});

app.post('/api/admin/paddle-adjustment-reconciliation/:eventId/resolve',
  validateRequestOrigin, requireSession, async (req, res) => {
    const eventId = req.params.eventId;
    const resolutionNote = typeof req.body?.resolutionNote === 'string'
      ? req.body.resolutionNote.trim() : '';
    const providerEvidenceReference = typeof req.body?.providerEvidenceReference === 'string'
      ? req.body.providerEvidenceReference.trim() : '';
    if (!/^evt_[a-z0-9]{26}$/i.test(eventId) ||
        resolutionNote.length < 1 || resolutionNote.length > 500 ||
        providerEvidenceReference.length > 200) {
      return res.status(400).json({ error: 'invalid_adjustment_reconciliation_resolution' });
    }

    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await acquireGiftSafetyUserLocks(client, req.authUser.id);
      const moderator = await client.query(
        "SELECT id, role FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
        [req.authUser.id]
      );
      if (!moderator.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'account_not_active' });
      }
      if (!['admin', 'moderator'].includes(moderator.rows[0].role)) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'moderator_access_required' });
      }

      const pending = await client.query(
        `SELECT c.event_id, c.reason_code, webhook.event_type,
                COALESCE(e.adjustment_id, c.provider_adjustment_id) AS adjustment_id,
                COALESCE(e.transaction_id, c.provider_transaction_id) AS transaction_id,
                e.event_id AS adjustment_ledger_event_id,
                e.action AS adjustment_action, e.adjustment_type,
                EXISTS (
                  SELECT 1
                  FROM paddle_adjustment_events AS verified_scope
                  JOIN paddle_webhook_events AS verified_scope_webhook
                    ON verified_scope_webhook.event_id = verified_scope.event_id
                   AND verified_scope_webhook.event_type IN ('adjustment.created', 'adjustment.updated')
                  WHERE verified_scope_webhook.processed_at > webhook.processed_at
                    AND verified_scope.adjustment_id =
                    COALESCE(e.adjustment_id, c.provider_adjustment_id)
                    AND verified_scope.transaction_id =
                      COALESCE(e.transaction_id, c.provider_transaction_id)
                    AND verified_scope.action = 'refund'
                    AND verified_scope.adjustment_type IN ('full', 'partial')
                ) AS has_verified_refund_scope,
                EXISTS (
                  SELECT 1
                  FROM paddle_adjustment_events AS verified_adjustment
                  JOIN paddle_webhook_events AS verified_adjustment_webhook
                    ON verified_adjustment_webhook.event_id = verified_adjustment.event_id
                   AND verified_adjustment_webhook.event_type IN ('adjustment.created', 'adjustment.updated')
                  WHERE verified_adjustment_webhook.processed_at > webhook.processed_at
                    AND verified_adjustment.adjustment_id = c.provider_adjustment_id
                    AND c.provider_adjustment_id IS NOT NULL
                    AND (c.provider_transaction_id IS NULL
                      OR verified_adjustment.transaction_id = c.provider_transaction_id)
                    AND verified_adjustment.event_id <> c.event_id
                    AND (verified_adjustment.action <> 'refund'
                      OR verified_adjustment.adjustment_type IN ('full', 'partial'))
                ) AS has_verified_adjustment_evidence,
                c.provider_user_ref, c.provider_plan, c.provider_subscription_id
         FROM paddle_adjustment_reconciliation_cases AS c
         JOIN paddle_webhook_events AS webhook USING (event_id)
         LEFT JOIN paddle_adjustment_events AS e USING (event_id)
         WHERE c.event_id = $1 AND c.status = 'open'
         FOR UPDATE OF c`,
        [eventId]
      );
      if (!pending.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'open_adjustment_reconciliation_case_not_found' });
      }
      const subscriptionEvidenceCase = [
        'invalid_subscription_timestamp', 'invalid_subscription_identity'
      ].includes(pending.rows[0].reason_code) &&
        ['subscription.created', 'subscription.updated', 'subscription.canceled'].includes(pending.rows[0].event_type);
      const transactionLifecycleEvidenceCase =
        pending.rows[0].reason_code === 'provider_lifecycle_conflict' &&
        ['transaction.paid', 'transaction.completed', 'transaction.canceled', 'subscription.created'].includes(pending.rows[0].event_type) &&
        typeof pending.rows[0].transaction_id === 'string' &&
        /^txn_[A-Za-z0-9]+$/.test(pending.rows[0].transaction_id);
      const requiresProviderEvidenceReference =
        pending.rows[0].reason_code === 'provider_lifecycle_conflict';
      if ((![
        'invalid_adjustment_payload',
        'provider_identity_conflict',
        'provider_lifecycle_conflict'
      ].includes(pending.rows[0].reason_code) && !subscriptionEvidenceCase) ||
          (!subscriptionEvidenceCase && !transactionLifecycleEvidenceCase && ![
            'adjustment.created', 'adjustment.updated',
            'customer.created', 'customer.updated'
          ].includes(pending.rows[0].event_type)) ||
          (requiresProviderEvidenceReference &&
            (providerEvidenceReference.length < 1 || providerEvidenceReference.length > 200)) ||
          (pending.rows[0].adjustment_action === 'refund' &&
            pending.rows[0].adjustment_type === null &&
            pending.rows[0].has_verified_refund_scope !== true) ||
          (pending.rows[0].reason_code === 'invalid_adjustment_payload' &&
            ['adjustment.created', 'adjustment.updated'].includes(pending.rows[0].event_type) &&
            pending.rows[0].adjustment_ledger_event_id == null &&
            pending.rows[0].has_verified_adjustment_evidence !== true)) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: pending.rows[0].adjustment_action === 'refund' &&
            pending.rows[0].adjustment_type === null &&
            pending.rows[0].has_verified_refund_scope !== true
            ? 'refund_scope_requires_provider_verified_reconciliation'
            : pending.rows[0].reason_code === 'invalid_adjustment_payload' &&
                ['adjustment.created', 'adjustment.updated'].includes(pending.rows[0].event_type) &&
                pending.rows[0].adjustment_ledger_event_id == null &&
                pending.rows[0].has_verified_adjustment_evidence !== true
              ? 'adjustment_requires_later_provider_evidence'
              : 'adjustment_case_requires_verified_transaction_or_entitlement_reconciliation'
        });
      }

      const resolved = await client.query(
        `UPDATE paddle_adjustment_reconciliation_cases
         SET status = 'resolved',
             resolution_note = $2,
             resolution_source = 'manual_operator',
             resolved_by_ref = $3,
             resolved_at = statement_timestamp(),
             updated_at = statement_timestamp()
         WHERE event_id = $1 AND status = 'open'
         RETURNING event_id`,
        [eventId, resolutionNote, moderator.rows[0].id]
      );
      if (resolved.rowCount !== 1) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'adjustment_reconciliation_case_changed' });
      }

      await client.query(
        `INSERT INTO moderation_audit_log
           (moderator_id, action, target_type, target_id, reason, details)
         VALUES ($1, 'paddle_adjustment_reconciliation_resolved',
                 'paddle_adjustment_case', $2, $3, $4::jsonb)`,
        [moderator.rows[0].id, eventId, resolutionNote, JSON.stringify({
          eventId,
          reasonCode: pending.rows[0].reason_code,
          adjustmentId: pending.rows[0].adjustment_id,
          transactionId: pending.rows[0].transaction_id,
          providerUserRef: pending.rows[0].provider_user_ref,
          providerPlan: pending.rows[0].provider_plan,
          providerSubscriptionId: pending.rows[0].provider_subscription_id,
          providerEvidenceReference: providerEvidenceReference || null,
          resolutionSource: 'manual_operator'
        })]
      );
      await client.query('COMMIT');
      return res.json({ eventId, status: 'resolved', resolutionSource: 'manual_operator' });
    } catch (error) {
      if (client && !await rollbackPooledTransaction(client)) client = null;
      console.error('Paddle adjustment reconciliation resolution failed:', error?.message || 'unknown error');
      return res.status(500).json({ error: 'paddle_adjustment_reconciliation_resolution_failed' });
    } finally {
      client?.release();
    }
  });

app.get('/api/admin/audit-log', requireSession, async (req, res) => {
  if (!['admin', 'moderator'].includes(req.authUser.role)) return res.status(403).json({ error: 'moderator_access_required' });
  const limit = Number.parseInt(String(req.query.limit ?? '50'), 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return res.status(400).json({ error: 'invalid_pagination' });
  try {
    const read = await withActiveModeratorRead(req.authUser.id, async client => {
      const result = await client.query(
        'SELECT id, moderator_id AS "moderatorId", action, target_type AS "targetType", target_id AS "targetId", reason, details, created_at AS "createdAt" FROM moderation_audit_log ORDER BY created_at DESC LIMIT $1',
        [limit]
      );
      return result.rows;
    });
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    if (read.value.forbidden) return res.status(403).json({ error: 'moderator_access_required' });
    return res.json({ entries: read.value });
  } catch (error) {
    console.error('Audit log read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'audit_log_read_failed' });
  }
});

app.post('/api/admin/screenings/:screeningId/resolve', validateRequestOrigin, requireSession, async (req, res) => {
  if (!['admin', 'moderator'].includes(req.authUser.role)) return res.status(403).json({ error: 'moderator_access_required' });
  if (!isUuid(req.params.screeningId)) return res.status(400).json({ error: 'invalid_screening_id' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const preview = await client.query(
      "SELECT user_id FROM user_safety_screenings WHERE id = $1 AND review_status = 'pending'",
      [req.params.screeningId]
    );
    if (!preview.rows[0]?.user_id) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'pending_screening_not_found' });
    }
    const targetUserId = preview.rows[0].user_id;
    await acquireGiftSafetyUserLocks(client, req.authUser.id, targetUserId);
    const moderator = await client.query(
      "SELECT role FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!moderator.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (!['admin', 'moderator'].includes(moderator.rows[0].role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'moderator_access_required' });
    }
    const activeTarget = await client.query(
      "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [targetUserId]
    );
    if (!activeTarget.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'pending_screening_not_found' });
    }
    const pending = await client.query(
      "SELECT user_id FROM user_safety_screenings WHERE id = $1 AND review_status = 'pending' FOR UPDATE",
      [req.params.screeningId]
    );
    if (!pending.rows[0] || String(pending.rows[0].user_id).toLowerCase() !== String(targetUserId).toLowerCase()) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'pending_screening_not_found' });
    }
    const result = await client.query(
      "UPDATE user_safety_screenings SET review_status = 'cleared', reviewed_at = statement_timestamp(), reviewed_by = $2 WHERE id = $1 AND review_status = 'pending' RETURNING id, user_id AS \"userId\", review_status AS \"reviewStatus\"",
      [req.params.screeningId, req.authUser.id]
    );
    if (!result.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'pending_screening_not_found' });
    }
    await client.query(
      "INSERT INTO moderation_audit_log (moderator_id, action, target_type, target_id, details) VALUES ($1, 'screening_cleared', 'safety_screening', $2, $3::jsonb)",
      [req.authUser.id, req.params.screeningId, JSON.stringify({ userId: result.rows[0].userId, newStatus: result.rows[0].reviewStatus })]
    );
    await client.query('COMMIT');
    return res.json({ screening: result.rows[0] });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Screening resolve failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'screening_resolve_failed' });
  } finally {
    client?.release();
  }
});

app.post('/api/admin/reports/:reportId/action', validateRequestOrigin, requireSession, async (req, res) => {
  if (!['admin', 'moderator'].includes(req.authUser.role)) return res.status(403).json({ error: 'moderator_access_required' });
  const reportId = req.params.reportId;
  const action = req.body?.action;
  const confirmed = req.body?.confirmed === true;
  if (!isUuid(reportId) || !['review', 'resolve', 'dismiss', 'suspend_user'].includes(action)) {
    return res.status(400).json({ error: 'invalid_moderation_action' });
  }
  if (action === 'suspend_user' && !confirmed) {
    return res.status(400).json({ error: 'explicit_moderator_confirmation_required' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const preview = await client.query(
      'SELECT id, reported_user_id, reported_user_ref FROM user_reports WHERE id = $1',
      [reportId]
    );
    const previewReport = preview.rows[0];
    if (!previewReport) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'open_report_not_found' });
    }
    await acquireGiftSafetyUserLocks(client, req.authUser.id, previewReport.reported_user_ref);
    const moderator = await client.query(
      "SELECT role FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!moderator.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (!['admin', 'moderator'].includes(moderator.rows[0].role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'moderator_access_required' });
    }
    const reportResult = await client.query(
      'SELECT id, reported_user_id, reported_user_ref, category, status FROM user_reports WHERE id = $1 FOR UPDATE',
      [reportId]
    );
    const report = reportResult.rows[0];
    if (!report || report.status === 'resolved' || report.status === 'dismissed' ||
        String(report.reported_user_ref).toLowerCase() !== String(previewReport.reported_user_ref).toLowerCase()) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'open_report_not_found' });
    }
    if (action === 'review' && report.status !== 'open') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'report_not_open_for_review' });
    }
    let accountSuspended = false;
    if (action === 'suspend_user') {
      if (!report.reported_user_id) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'reported_user_account_unavailable' });
      }
      if (!['children_misrepresentation', 'duplicate_profile', 'fake_profile', 'safety'].includes(report.category)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'category_not_eligible_for_suspension' });
      }
      const targetAccount = await client.query(
        'SELECT status FROM users WHERE id = $1 FOR UPDATE',
        [report.reported_user_id]
      );
      if (!targetAccount.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'reported_user_not_found' });
      }
      if (targetAccount.rows[0].status === 'active') {
        await suspendGiftOrdersForUser(client, report.reported_user_id, { actorUserId: req.authUser.id, actorType: 'moderator', reason: 'moderator_suspension' });
        await client.query("UPDATE users SET status = 'suspended', updated_at = statement_timestamp() WHERE id = $1 AND status = 'active'", [report.reported_user_id]);
        await client.query('UPDATE profiles SET is_visible = FALSE, updated_at = statement_timestamp() WHERE user_id = $1', [report.reported_user_id]);
        await client.query(
          "UPDATE matches SET status = 'blocked' WHERE status = 'active' AND (user_a_id = $1 OR user_b_id = $1)",
          [report.reported_user_id]
        );
        await client.query('DELETE FROM sessions WHERE user_id = $1', [report.reported_user_id]);
        await client.query(
          `UPDATE mobile_sessions
           SET revoked_at = NOW(), revoked_reason = 'account_unavailable'
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [report.reported_user_id]
        );
        accountSuspended = true;
      }
    }
    const status = action === 'review' ? 'reviewing' : action === 'dismiss' ? 'dismissed' : 'resolved';
    await client.query('UPDATE user_reports SET status = $2 WHERE id = $1', [reportId, status]);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    await client.query(
      'INSERT INTO moderation_audit_log (moderator_id, action, target_type, target_id, reason, details) VALUES ($1, $2, $3, $4, $5, $6::jsonb)',
      [req.authUser.id, action, 'user_report', reportId, reason || null, JSON.stringify({ category: report.category, targetUserId: report.reported_user_ref, newStatus: status })]
    );
    await client.query('COMMIT');
    return res.json({ ok: true, action, accountSuspended });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Moderation action failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'moderation_action_failed' });
  } finally {
    client?.release();
  }
});

app.get('/api/gifts/matches', requireSession, requirePaidFeatures, profileActionLimiter, async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const pairs = await client.query(
      `SELECT CASE WHEN user_a_id = $1 THEN user_b_id ELSE user_a_id END AS partner_id
       FROM matches WHERE (user_a_id = $1 OR user_b_id = $1) AND status = 'active'
       ORDER BY created_at DESC LIMIT 100`,
      [req.authUser.id]
    );
    const partnerIds = pairs.rows.map(pair => pair.partner_id);
    await acquireGiftSafetyUserLocks(client, req.authUser.id, ...partnerIds);
    const account = await client.query(
      "SELECT 1 FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!account.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    const result = await client.query(
      `SELECT m.id, other.display_name AS "displayName"
       FROM matches m
       JOIN profiles other
         ON other.user_id = CASE WHEN m.user_a_id = $1 THEN m.user_b_id ELSE m.user_a_id END
       JOIN users partner ON partner.id = other.user_id AND partner.status = 'active'
       WHERE (m.user_a_id = $1 OR m.user_b_id = $1)
         AND m.status = 'active'
         AND other.user_id = ANY($2::uuid[])
         AND (other.gender <> 'male' OR EXISTS (
           SELECT 1 FROM identity_verifications iv
           WHERE iv.user_id = other.user_id AND iv.provider = 'didit'
             AND iv.status = 'verified' AND iv.provider_environment = 'live'
         ) AND identity_l3_has_active_approval(other.user_id))
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $1 AND b.blocked_id = other.user_id)
              OR (b.blocker_id = other.user_id AND b.blocked_id = $1)
         )
       ORDER BY m.created_at DESC
       LIMIT 100`,
      [req.authUser.id, partnerIds]
    );
    await client.query('COMMIT');
    return res.json({ matches: result.rows });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Gift match list failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_matches_unavailable' });
  } finally {
    client?.release();
  }
});

app.get('/api/gifts/catalog', requireSession, requirePaidFeatures, profileActionLimiter, async (req, res) => {
  const matchId = typeof req.query.matchId === 'string' ? req.query.matchId : '';
  if (!isUuid(matchId)) return res.status(400).json({ error: 'invalid_match_id' });

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const pairResult = await client.query(
      `SELECT user_a_id, user_b_id
       FROM matches
       WHERE id = $1 AND (user_a_id = $2 OR user_b_id = $2)`,
      [matchId.toLowerCase(), req.authUser.id]
    );
    const pair = pairResult.rows[0];
    if (!pair) {
      await acquireGiftSafetyUserLocks(client, req.authUser.id);
      const actor = await client.query(
        "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
        [req.authUser.id]
      );
      if (!actor.rowCount) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'account_not_active' });
      }
    }
    if (pair) {
      const recipientId = String(pair.user_a_id).toLowerCase() === String(req.authUser.id).toLowerCase()
        ? pair.user_b_id
        : pair.user_a_id;
      await acquireGiftOrderRateLocks(client, req.authUser.id, recipientId);
      await acquireGiftSafetyUserLocks(client, req.authUser.id, recipientId);
      const actor = await client.query(
        "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
        [req.authUser.id]
      );
      if (!actor.rowCount) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'account_not_active' });
      }
      await acquireGiftSafetyPairLock(client, req.authUser.id, recipientId);
      const expiration = await expireStaleGiftRequestsForPair(client, {
        matchId: matchId.toLowerCase(), senderId: req.authUser.id, recipientId
      });
      if (!expiration.ok) {
        // Expiry may have enqueued durable payment reconciliation work. Commit
        // that outbox record before rejecting the catalog request.
        if (expiration.commit === true) await client.query('COMMIT');
        else await client.query('ROLLBACK');
        return res.status(409).json({
          error: expiration.error || 'gift_catalog_unavailable'
        });
      }
    }
    const result = await listGiftCatalogForMatch(client, {
      senderId: req.authUser.id, matchId: matchId.toLowerCase()
    });
    await client.query('COMMIT');
    return res.status(result.status).json({ items: result.items });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Gift catalog read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_catalog_unavailable' });
  } finally {
    client?.release();
  }
});

app.get('/api/gifts/preferences', requireSession, async (req, res) => {
  try {
    const read = await withActiveAccountRead(req.authUser.id, client => client.query(
      'SELECT requests_enabled FROM gift_receiving_preferences WHERE user_id = $1',
      [req.authUser.id]
    ));
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    const { serializeGiftReceivingPreferences } = await import('./giftReceivingPreferences.js');
    return res.json({ preferences: serializeGiftReceivingPreferences(read.value.rows[0]) });
  } catch (error) {
    console.error('Gift receiving preferences read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_preferences_unavailable' });
  }
});

app.put('/api/gifts/preferences', validateRequestOrigin, requireSession, profileActionLimiter, async (req, res) => {
  const { normalizeGiftReceivingPreferences, serializeGiftReceivingPreferences } = await import('./giftReceivingPreferences.js');
  const validation = normalizeGiftReceivingPreferences(req.body);
  if (!validation.ok) {
    return res.status(400).json({ error: validation.error, ...(validation.field ? { field: validation.field } : {}) });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');

    // Serialize preference changes with gift creation and acceptance. Without
    // this lock, creation could read the old opt-in after opt-out has scanned
    // pending orders, then insert a request that the opt-out transaction misses.
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const activeAccount = await client.query(
      "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!activeAccount.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }

    // Lock pending orders before the preference row. Gift acceptance locks an
    // order before reading the preference, so this ordering avoids reversing
    // the order/preference lock sequence and creating a deadlock.
    if (!validation.value.requestsEnabled) {
      await client.query(
        `SELECT id FROM gift_delivery_orders
         WHERE recipient_id = $1
           AND status = 'awaiting_recipient_consent'
           AND recipient_requests_disabled_at IS NULL
         ORDER BY id
         FOR UPDATE`,
        [req.authUser.id]
      );
      // Permanently invalidate every request that was still awaiting consent at
      // opt-out time, including orders whose payment state needs reconciliation.
      // Re-enabling future requests must never revive these old requests.
      const invalidatedOrders = await client.query(
        `UPDATE gift_delivery_orders
         SET recipient_requests_disabled_at = COALESCE(recipient_requests_disabled_at, statement_timestamp()),
             updated_at = statement_timestamp()
         WHERE recipient_id = $1
           AND status = 'awaiting_recipient_consent'
           AND recipient_requests_disabled_at IS NULL
         RETURNING id, sender_id, public_reference, payment_status`,
        [req.authUser.id]
      );
      // Every invalidated request gets its own durable opt-out event, even
      // when no provider payment reconciliation task is needed.
      for (const order of invalidatedOrders.rows) {
        await client.query(
          `INSERT INTO gift_delivery_order_events
             (order_id, actor_user_id, actor_type, event_type, from_status, to_status, metadata)
           SELECT id, $2, 'recipient', 'recipient_opted_out', status, status,
                  jsonb_build_object('reason', 'recipient_opted_out')
           FROM gift_delivery_orders
           WHERE id = $1
             AND NOT EXISTS (
               SELECT 1 FROM gift_delivery_order_events e
               WHERE e.order_id = gift_delivery_orders.id
                 AND e.event_type = 'recipient_opted_out'
                 AND e.metadata->>'reason' = 'recipient_opted_out'
             )`,
          [order.id, req.authUser.id]
        );
      }
      // Notify every affected sender, including requests awaiting payment
      // reconciliation. The generic notification exposes no address or contact data.
      for (const order of invalidatedOrders.rows) {
        await notifyGiftRequestUpdate(
          client, order.sender_id, order.public_reference, 'recipient_opted_out'
        );
      }
      // Durable outbox entry for requests that cannot be cancelled safely because
      // their payment may still be active. Enqueueing is not a payment outcome.
      for (const order of invalidatedOrders.rows) {
        if (!['authorization_pending', 'authorized', 'captured', 'refund_pending'].includes(order.payment_status)) continue;
        await client.query(
          `INSERT INTO gift_payment_reconciliation_tasks (order_id, reason)
           VALUES ($1, 'recipient_opted_out')
           ON CONFLICT DO NOTHING`,
          [order.id]
        );
        // Preserve the opt-out cause even when a decline or safety trigger
        // already created the single open reconciliation task.
        await client.query(
          `INSERT INTO gift_delivery_order_events
             (order_id, actor_user_id, actor_type, event_type, from_status, to_status, metadata)
           SELECT id, $2, 'recipient', 'payment_reconciliation_required', status, status,
                  jsonb_build_object('reason', 'recipient_opted_out')
           FROM gift_delivery_orders
           WHERE id = $1
             AND NOT EXISTS (
               SELECT 1 FROM gift_delivery_order_events e
               WHERE e.order_id = gift_delivery_orders.id
                 AND e.event_type = 'payment_reconciliation_required'
                 AND e.metadata->>'reason' = 'recipient_opted_out'
             )`,
          [order.id, req.authUser.id]
        );
      }
    }

    const result = await client.query(
      `INSERT INTO gift_receiving_preferences (user_id, requests_enabled, updated_at)
       VALUES ($1, $2, statement_timestamp())
       ON CONFLICT (user_id) DO UPDATE SET
         requests_enabled = EXCLUDED.requests_enabled,
         updated_at = statement_timestamp()
       RETURNING requests_enabled`,
      [req.authUser.id, validation.value.requestsEnabled]
    );

    if (!validation.value.requestsEnabled) {
      const cancelled = await client.query(
        `UPDATE gift_delivery_orders
         SET status = 'cancelled', updated_at = statement_timestamp()
         WHERE recipient_id = $1
           AND status = 'awaiting_recipient_consent'
           AND payment_status IN ('not_started', 'voided', 'failed')
         RETURNING id, sender_id`,
        [req.authUser.id]
      );
      for (const order of cancelled.rows) {
        await client.query(
          `INSERT INTO gift_delivery_order_events
             (order_id, actor_user_id, actor_type, event_type, from_status, to_status)
           VALUES ($1, $2, 'recipient', 'cancelled', 'awaiting_recipient_consent', 'cancelled')`,
          [order.id, req.authUser.id]
        );
      }
    }

    await client.query('COMMIT');
    return res.json({ preferences: serializeGiftReceivingPreferences(result.rows[0]) });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Gift receiving preferences save failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_preferences_unavailable' });
  } finally {
    client?.release();
  }
});

app.post('/api/gifts/orders', validateRequestOrigin, requireSession, requirePaidFeatures, profileActionLimiter, async (req, res) => {
  const validation = normalizeGiftRequestInput(req.body);
  if (!validation.ok) {
    return res.status(400).json({
      error: validation.error,
      ...(validation.field ? { field: validation.field } : {})
    });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const result = await createGiftOrderRequest(client, {
      senderId: req.authUser.id,
      matchId: validation.value.matchId,
      catalogItemId: validation.value.catalogItemId,
      idempotencyKey: validation.value.idempotencyKey
    });
    await client.query(result.commit ? 'COMMIT' : 'ROLLBACK');
    return res.status(result.status).json(result.body);
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    if (error?.code === '23505') {
      const constraint = String(error.constraint || '');
      return res.status(409).json({
        error: constraint.includes('pending_per_unordered_pair')
          ? 'gift_request_already_pending'
          : 'gift_idempotency_key_conflict'
      });
    }
    if (error?.code === '23503' || error?.code === '23514') {
      return res.status(409).json({ error: 'gift_request_unavailable' });
    }
    console.error('Gift request creation failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_request_creation_unavailable' });
  } finally {
    client?.release();
  }
});

app.post('/api/gifts/orders/:publicReference/decision', validateRequestOrigin, requireSession, profileActionLimiter, async (req, res) => {
  const validation = validateGiftDecisionInput(req.body, req.params.publicReference);
  if (!validation.valid) {
    return res.status(validation.notFound ? 404 : 400).json({ error: validation.error });
  }
  const { action, publicReference: reference } = validation;

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    // Both decisions share the account and pair safety locks. A stale decline
    // must not mutate an order after deletion/suspension, and block/report paths
    // use the same pair -> order lock order.
    const pair = await client.query(
      `SELECT sender_id, recipient_id
       FROM gift_delivery_orders
       WHERE public_reference = $1 AND recipient_id = $2`,
      [reference, req.authUser.id]
    );
    if (!pair.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'gift_request_not_available' });
    }
    if (action === 'accept') {
      await acquireGiftOrderRateLocks(client, pair.rows[0].sender_id, pair.rows[0].recipient_id);
    }
    await acquireGiftSafetyUserLocks(client, pair.rows[0].sender_id, pair.rows[0].recipient_id);
    await acquireGiftSafetyPairLock(client, pair.rows[0].sender_id, pair.rows[0].recipient_id);
    const accountStates = await client.query(
      'SELECT id, status FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
      [[pair.rows[0].sender_id, pair.rows[0].recipient_id]]
    );
    const currentAccount = accountStates.rows.find(account =>
      String(account.id).toLowerCase() === String(req.authUser.id).toLowerCase()
    );
    if (!currentAccount || currentAccount.status !== 'active') {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (accountStates.rowCount !== 2 || accountStates.rows.some(account => account.status !== 'active')) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'gift_request_not_actionable' });
    }

    const selected = await client.query(
      `SELECT o.id, o.match_id, o.sender_id, o.recipient_id, o.status, o.payment_status, o.expires_at,
              o.recipient_requests_disabled_at,
               statement_timestamp() AS decision_at,
              m.status AS match_status,
              sender.status AS sender_status,
              recipient.status AS recipient_status,
              sender_profile.gender AS sender_gender,
              recipient_profile.gender AS recipient_gender,
              EXISTS (
                SELECT 1 FROM user_identity_verifications iv
                WHERE iv.user_id = sender.id AND iv.status = 'approved'
                  AND iv.verified_at <= statement_timestamp() AND iv.expires_at > statement_timestamp()
                  AND iv.verification_level >= CASE WHEN sender_profile.gender = 'male' THEN 3 WHEN sender_profile.gender = 'female' THEN 1 ELSE 2147483647 END
              ) AS sender_identity_verified,
              CASE
                WHEN recipient_profile.gender = 'female' THEN TRUE
                WHEN recipient_profile.gender = 'male' THEN EXISTS (
                  SELECT 1 FROM user_identity_verifications iv
                  WHERE iv.user_id = recipient.id AND iv.status = 'approved'
                    AND iv.verified_at <= statement_timestamp() AND iv.expires_at > statement_timestamp()
                    AND iv.verification_level >= 3
                )
                ELSE FALSE
              END AS recipient_identity_verified,
              (sender_profile.gender <> 'male' OR identity_l3_has_active_approval(sender.id)) AS sender_l3_approved,
              (recipient_profile.gender = 'female' OR
                (recipient_profile.gender = 'male' AND identity_l3_has_active_approval(recipient.id))) AS recipient_l3_approved,
              COALESCE(pref.requests_enabled, FALSE) AS requests_enabled,
              EXISTS (
                SELECT 1 FROM user_blocks b
                WHERE (b.blocker_id = o.sender_id AND b.blocked_id = o.recipient_id)
                   OR (b.blocker_id = o.recipient_id AND b.blocked_id = o.sender_id)
              ) AS has_block,
              EXISTS (
                SELECT 1 FROM user_reports r
                WHERE r.status IN ('open', 'reviewing')
                  AND ((r.reporter_ref = o.sender_id AND r.reported_user_ref = o.recipient_id)
                    OR (r.reporter_ref = o.recipient_id AND r.reported_user_ref = o.sender_id))
              ) AS has_open_report,
              EXISTS (
                SELECT 1 FROM user_safety_screenings ss
                WHERE ss.user_id IN (o.sender_id, o.recipient_id)
                  AND ss.severity = 'high'
                  AND ss.review_status IN ('pending', 'reviewing', 'actioned')
              ) AS safety_restricted
       FROM gift_delivery_orders o
       JOIN matches m ON m.id = o.match_id
       JOIN users sender ON sender.id = o.sender_id
       JOIN users recipient ON recipient.id = o.recipient_id
       JOIN profiles sender_profile ON sender_profile.user_id = sender.id
       JOIN profiles recipient_profile ON recipient_profile.user_id = recipient.id
       LEFT JOIN gift_receiving_preferences pref ON pref.user_id = o.recipient_id
       WHERE o.public_reference = $1 AND o.recipient_id = $2
       FOR UPDATE OF o`,
      [reference, req.authUser.id]
    );
    const order = selected.rows[0];
    if (!order) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'gift_request_not_available' });
    }
    if (order.recipient_requests_disabled_at != null) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'gift_request_not_actionable' });
    }
    if (order.match_status !== 'active' || order.has_block === true ||
        order.has_open_report === true || order.safety_restricted === true) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'gift_request_not_actionable' });
    }
    if (order.status === 'awaiting_recipient_consent' &&
        new Date(order.expires_at).getTime() <= new Date(order.decision_at).getTime() &&
        !['not_started', 'voided', 'failed'].includes(order.payment_status)) {
      // Expiry cannot stand in for a payment void/refund. Persist provider
      // reconciliation work in this transaction before returning the conflict.
      await enqueueExpiredGiftPaymentReconciliation(client, order.id);
      await client.query('COMMIT');
      return res.status(409).json({ error: 'gift_payment_requires_reconciliation' });
    }

    if (order.status !== 'awaiting_recipient_consent' || new Date(order.expires_at).getTime() <= new Date(order.decision_at).getTime()) {
      if (order.status === 'awaiting_recipient_consent') {
        const expiredOrder = await client.query(
          `UPDATE gift_delivery_orders SET status = 'expired', updated_at = statement_timestamp()
           WHERE id = $1 AND status = 'awaiting_recipient_consent'
           RETURNING public_reference AS "publicReference"`,
          [order.id]
        );
        if (expiredOrder.rowCount === 1) {
          await client.query(
            `INSERT INTO gift_delivery_order_events (order_id, actor_type, event_type, from_status, to_status)
             VALUES ($1, 'system', 'expired', 'awaiting_recipient_consent', 'expired')`,
            [order.id]
          );
          await notifyGiftRequestUpdate(
            client, order.sender_id, expiredOrder.rows[0].publicReference, 'request_expired'
          );
        }
      }
      await client.query('COMMIT');
      return res.status(409).json({ error: 'gift_request_not_actionable' });
    }

    if (action === 'accept') {
      // The pair lock is already held before the order row lock. Re-read
      // safety-critical state now that block/report actions are serialized.
      // Lock the existing preference row against a concurrent opt-out. A
      // missing row remains disabled; the preference endpoint's upsert will
      // serialize on this row whenever it already exists.
      const preferenceState = await client.query(
        'SELECT requests_enabled FROM gift_receiving_preferences WHERE user_id = $1 FOR SHARE',
        [order.recipient_id]
      );
      const currentSafety = await client.query(
        `SELECT m.status AS match_status,
                sender.status AS sender_status,
                recipient.status AS recipient_status,
                COALESCE(pref.requests_enabled, FALSE) AS requests_enabled,
                EXISTS (
                  SELECT 1 FROM user_blocks b
                  WHERE (b.blocker_id = $1 AND b.blocked_id = $2)
                     OR (b.blocker_id = $2 AND b.blocked_id = $1)
                ) AS has_block,
                EXISTS (
                  SELECT 1 FROM user_reports r
                  WHERE r.status IN ('open', 'reviewing')
                    AND ((r.reporter_ref = $1 AND r.reported_user_ref = $2)
                      OR (r.reporter_ref = $2 AND r.reported_user_ref = $1))
                ) AS has_open_report,
                EXISTS (
                  SELECT 1 FROM user_safety_screenings ss
                  WHERE ss.user_id IN ($1, $2)
                    AND ss.severity = 'high'
                    AND ss.review_status IN ('pending', 'reviewing', 'actioned')
                ) AS safety_restricted
         FROM matches m
         JOIN users sender ON sender.id = $1
         JOIN users recipient ON recipient.id = $2
         LEFT JOIN gift_receiving_preferences pref ON pref.user_id = $2
         WHERE m.id = $3`,
        [order.sender_id, order.recipient_id, order.match_id]
      );
      const safety = currentSafety.rows[0];
      const requestsEnabled = preferenceState.rows[0]?.requests_enabled === true;
      if (!safety || safety.match_status !== 'active' ||
          safety.sender_status !== 'active' || safety.recipient_status !== 'active' ||
          !requestsEnabled || safety.requests_enabled !== true ||
          safety.has_block === true || safety.has_open_report === true ||
          safety.safety_restricted === true) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'gift_request_not_actionable' });
      }
    }

    // Persist the recipient's decline intent before asking for provider
    // reconciliation. The order remains non-terminal until the provider confirms
    // a void/refund; the durable reason also prevents a later acceptance.
    if (action === 'decline' &&
        !['not_started', 'voided', 'failed'].includes(order.payment_status)) {
      await client.query(
        `INSERT INTO gift_payment_reconciliation_tasks (order_id, reason)
         VALUES ($1, 'recipient_declined_active_payment')
         ON CONFLICT DO NOTHING`,
        [order.id]
      );
      await client.query(
        `INSERT INTO gift_delivery_order_events
           (order_id, actor_user_id, actor_type, event_type, from_status, to_status, metadata)
         SELECT id, $2, 'recipient', 'payment_reconciliation_required',
                'awaiting_recipient_consent', 'awaiting_recipient_consent',
                jsonb_build_object('reason', 'recipient_declined_active_payment')
         FROM gift_delivery_orders
         WHERE id = $1
           AND NOT EXISTS (
             SELECT 1 FROM gift_delivery_order_events e
             WHERE e.order_id = gift_delivery_orders.id
               AND e.event_type = 'payment_reconciliation_required'
               AND e.metadata->>'reason' = 'recipient_declined_active_payment'
           )`,
        [order.id, req.authUser.id]
      );
      await client.query('COMMIT');
      return res.status(202).json({
        request: { id: reference, status: 'decision_pending_reconciliation' },
        nextStep: 'payment_reconciliation_required'
      });
    }

    if (action === 'accept') {
      if (await hasPendingRecipientDecline(client, order.id)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'gift_request_not_actionable' });
      }
      // Identity eligibility is checked after terminal-state and reconciliation
      // guards so those durable safety outcomes are never masked.
      if (!order.sender_identity_verified || !order.recipient_identity_verified ||
          !order.sender_l3_approved || !order.recipient_l3_approved) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'gift_identity_verification_required' });
      }
      // The same recipient-level rate lock is used by request creation. Count
      // historical consent events (including later withdrawn/cancelled requests)
      // so parallel acceptances cannot exceed one accepted gift per 7 days.
      const acceptanceLimitReached = await recipientGiftAcceptanceLimitReached(client, order.recipient_id);
      if (acceptanceLimitReached) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'gift_recipient_rate_limit' });
      }
    }

    const nextStatus = action === 'accept' ? 'recipient_accepted' : 'declined';
    const updated = await client.query(
      `UPDATE gift_delivery_orders
       SET status = $2,
           recipient_consent_at = CASE WHEN $2 = 'recipient_accepted' THEN statement_timestamp() ELSE recipient_consent_at END,
           recipient_consent_version = CASE WHEN $2 = 'recipient_accepted' THEN 1 ELSE recipient_consent_version END,
           updated_at = statement_timestamp()
       WHERE id = $1
         AND status = 'awaiting_recipient_consent'
         AND ($3::boolean = FALSE OR expires_at > statement_timestamp())
       RETURNING public_reference AS "publicReference", status`,
      [order.id, nextStatus, action === 'accept']
    );
    if (updated.rowCount !== 1) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'gift_request_not_actionable' });
    }
    await client.query(
      `INSERT INTO gift_delivery_order_events (order_id, actor_user_id, actor_type, event_type, from_status, to_status)
       VALUES ($1, $2, 'recipient', $3, 'awaiting_recipient_consent', $4)`,
      [order.id, req.authUser.id, action === 'accept' ? 'accepted' : 'declined', nextStatus]
    );
    // Sender gets a deliberately generic update. Neither the exact decision nor
    // any safety/moderation details are copied into notification metadata.
    await notifyGiftRequestUpdate(client, order.sender_id, updated.rows[0].publicReference, 'recipient_decision');
    await client.query('COMMIT');
    // A decision records consent only; it does not authorize payment, address access, or fulfilment.
    return res.json({
      request: {
        id: updated.rows[0].publicReference,
        status: action === 'accept' ? 'recipient_accepted' : 'not_available'
      },
      nextStep: action === 'accept' ? 'recipient_address_setup_required' : 'closed'
    });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Gift request decision failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_request_decision_unavailable' });
  } finally {
    client?.release();
  }
});

app.post('/api/gifts/orders/:publicReference/withdraw-consent', validateRequestOrigin, requireSession, profileActionLimiter, async (req, res) => {
  const reference = req.params.publicReference;
  if (typeof reference !== 'string' || !/^gift_[a-f0-9]{32}$/i.test(reference)) {
    return res.status(400).json({ error: 'invalid_gift_reference' });
  }

  try {
    // This read is deliberately lock-free: no domain locks may be held while
    // the independent Ledger is contacted. All facts are revalidated in apply().
    const preflight = await pool.query(
      `SELECT id, sender_id, recipient_id, status,
              payment_status AS "paymentStatus",
              consent_withdrawn_at AS "consentWithdrawnAt",
              dispatched_at AS "dispatchedAt"
       FROM gift_delivery_orders
       WHERE public_reference = $1 AND recipient_id = $2`,
      [reference, req.authUser.id]
    );
    const candidate = preflight.rows[0];
    if (!candidate) return res.status(404).json({ error: 'gift_order_not_available' });
    // A completed withdrawal is an idempotent success on client retry; do not
    // reject it merely because the order is now cancelled and no longer eligible.
    if (candidate.consentWithdrawnAt) {
      return res.json({ order: { id: reference, status: 'cancelled', consentWithdrawn: true }, duplicate: true });
    }
    if (!evaluateGiftConsentWithdrawalEligibility(candidate).eligible) {
      return res.status(409).json({ error: 'gift_order_not_withdrawable' });
    }

    const operationId = derivePrivacyRecoveryOperationId({
      eventType: 'gift_order_consent_withdrawn',
      userId: req.authUser.id,
      resourceId: candidate.id,
      generation: candidate.id
    });
    const result = await runAckGatedPrivacyRecoveryOperation({
      pool,
      operationId,
      event: {
        eventType: 'gift_order_consent_withdrawn',
        userId: req.authUser.id,
        resourceId: candidate.id
      },
      apply: async client => {
        // Match account deletion, moderation, and decision lock order. The
        // preflight participants are checked again after all locks are held.
        await acquireGiftSafetyUserLocks(client, candidate.sender_id, candidate.recipient_id);
        await acquireGiftSafetyPairLock(client, candidate.sender_id, candidate.recipient_id);
        const accountStates = await client.query(
          'SELECT id, status FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
          [[candidate.sender_id, candidate.recipient_id]]
        );
        if (accountStates.rowCount !== 2 || accountStates.rows.some(account => account.status !== 'active')) {
          throw new Error('gift_order_not_withdrawable');
        }

        const selected = await client.query(
          `SELECT id, sender_id, recipient_id, status,
                  payment_status AS "paymentStatus",
                  consent_withdrawn_at AS "consentWithdrawnAt",
                  dispatched_at AS "dispatchedAt"
           FROM gift_delivery_orders
           WHERE public_reference = $1 AND recipient_id = $2
           FOR UPDATE`,
          [reference, req.authUser.id]
        );
        const order = selected.rows[0];
        if (!order || order.id !== candidate.id ||
            order.sender_id !== candidate.sender_id ||
            order.recipient_id !== candidate.recipient_id ||
            !evaluateGiftConsentWithdrawalEligibility(order).eligible) {
          throw new Error('gift_order_not_withdrawable');
        }

        const updated = await client.query(
          `UPDATE gift_delivery_orders
           SET status = 'cancelled',
               consent_withdrawn_at = statement_timestamp(),
               address_vault_ref = NULL,
               address_verified_at = NULL,
               updated_at = statement_timestamp()
           WHERE id = $1
             AND recipient_id = $2
             AND status IN ('recipient_accepted', 'address_verified')
             AND consent_withdrawn_at IS NULL
           RETURNING public_reference`,
          [order.id, req.authUser.id]
        );
        if (updated.rowCount !== 1) throw new Error('gift_order_not_withdrawable');

        // Revoke ciphertext in the same transaction as the order pointer.
        await revokeGiftAddressVaultEntry(client, {
          orderId: order.id,
          recipientUserId: req.authUser.id,
          actorUserId: req.authUser.id
        });

        await client.query(
          `INSERT INTO gift_delivery_order_events
             (order_id, actor_user_id, actor_type, event_type, from_status, to_status)
           VALUES ($1, $2, 'recipient', 'consent_withdrawn', $3, 'cancelled')`,
          [order.id, req.authUser.id, order.status]
        );
        await notifyGiftRequestUpdate(client, candidate.sender_id, updated.rows[0].public_reference, 'consent_withdrawn');
        return updated.rows[0].public_reference;
      }
    });

    return res.json({
      order: { id: reference, status: 'cancelled', consentWithdrawn: true },
      ...(result.duplicate === true ? { duplicate: true } : {})
    });
  } catch (error) {
    if (error?.message === 'gift_order_not_withdrawable') {
      return res.status(409).json({ error: 'gift_order_not_withdrawable' });
    }
    if (String(error?.message || '').startsWith('privacy_recovery_ledger_')) {
      console.error('Privacy recovery Ledger blocked gift consent withdrawal:', error?.message || 'unknown error');
      return res.status(503).json({ error: 'privacy_recovery_ledger_unavailable' });
    }
    console.error('Gift consent withdrawal failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_consent_withdrawal_unavailable' });
  }
});


app.put('/api/gifts/orders/:publicReference/address-draft', validateRequestOrigin, requireSession, profileActionLimiter, async (req, res) => {
  const reference = req.params.publicReference;
  const body = req.body;
  if (typeof reference !== 'string' || !/^gift_[a-f0-9]{32}$/i.test(reference) ||
      !body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['consent', 'consentVersion', 'address'].includes(key)) ||
      body.consent !== true || body.consentVersion !== GIFT_ADDRESS_DRAFT_CONSENT_VERSION) {
    return res.status(400).json({ error: 'gift_address_draft_consent_required' });
  }
  const normalized = normalizeGiftAddress(body.address);
  if (!normalized.ok) return res.status(400).json({ error: normalized.error });
  const keyring = parseGiftAddressDraftKeyring();
  if (!keyring) return res.status(503).json({ error: 'gift_address_draft_storage_not_configured' });

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const locked = await lockGiftAddressDraftOrder(client, {
      publicReference: reference, recipientUserId: req.authUser.id
    });
    if (!locked.ok) {
      await client.query('ROLLBACK');
      return res.status(locked.status).json({ error: locked.error });
    }

    // Persist the recipient's separate draft-processing consent in this same
    // transaction. The database scope trigger requires a current grant before
    // ciphertext can be inserted; gift acceptance alone is never sufficient.
    const currentDraftConsent = await client.query(
      `SELECT action, consent_version
         FROM gift_address_draft_consent_events
        WHERE order_id = $1 AND recipient_user_id = $2
        ORDER BY id DESC LIMIT 1`,
      [locked.order.id, req.authUser.id]
    );
    if (currentDraftConsent.rows[0]?.action !== 'granted' ||
        Number(currentDraftConsent.rows[0]?.consent_version) !== GIFT_ADDRESS_DRAFT_CONSENT_VERSION) {
      await client.query(
        `INSERT INTO gift_address_draft_consent_events
           (order_id, recipient_user_id, consent_version, action, actor_user_id)
         VALUES ($1, $2, $3, 'granted', $2)`,
        [locked.order.id, req.authUser.id, GIFT_ADDRESS_DRAFT_CONSENT_VERSION]
      );
    }

    const encrypted = encryptGiftAddressDraft({
      address: normalized.address, orderId: locked.order.id,
      recipientUserId: req.authUser.id, keyring
    });
    await client.query(
      `INSERT INTO gift_address_drafts
         (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext, created_at, expires_at)
       SELECT $1, $2, $3, $4, $5, $6, statement_timestamp(),
              LEAST(statement_timestamp() + INTERVAL '24 hours', o.expires_at)
         FROM gift_delivery_orders o
        WHERE o.id = $1
       ON CONFLICT (order_id) DO UPDATE
         SET recipient_user_id = EXCLUDED.recipient_user_id,
             key_version = EXCLUDED.key_version,
             nonce = EXCLUDED.nonce,
             auth_tag = EXCLUDED.auth_tag,
             ciphertext = EXCLUDED.ciphertext,
             created_at = statement_timestamp(),
             expires_at = LEAST(EXCLUDED.expires_at, statement_timestamp() + INTERVAL '24 hours')
       RETURNING expires_at`,
      [locked.order.id, req.authUser.id, encrypted.keyVersion, encrypted.nonce,
        encrypted.authTag, encrypted.ciphertext]
    );
    const savedDraft = await client.query(
      'SELECT expires_at AS "expiresAt" FROM gift_address_drafts WHERE order_id = $1 AND recipient_user_id = $2',
      [locked.order.id, req.authUser.id]
    );
    if (!savedDraft.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'gift_address_draft_not_available' });
    }
    await client.query('COMMIT');
    return res.status(201).json({
      draft: { status: 'saved', expiresAt: new Date(savedDraft.rows[0].expiresAt).toISOString() },
      addressVerified: false,
      fulfilmentAuthorized: false
    });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    if (error?.code === '23514' || error?.code === '23503') {
      return res.status(409).json({ error: 'gift_address_draft_not_available' });
    }
    console.error('Gift address draft save failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_address_draft_save_unavailable' });
  } finally {
    client?.release();
  }
});

app.get('/api/gifts/orders/:publicReference/address-draft', requireSession, profileActionLimiter, async (req, res) => {
  const reference = req.params.publicReference;
  if (typeof reference !== 'string' || !/^gift_[a-f0-9]{32}$/i.test(reference)) {
    return res.status(400).json({ error: 'invalid_gift_reference' });
  }
  const keyring = parseGiftAddressDraftKeyring();
  if (!keyring) return res.status(503).json({ error: 'gift_address_draft_storage_not_configured' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const locked = await lockGiftAddressDraftOrder(client, {
      publicReference: reference, recipientUserId: req.authUser.id
    });
    if (!locked.ok) {
      await client.query('ROLLBACK');
      return res.status(locked.status).json({ error: locked.error });
    }
    const selected = await client.query(
      `SELECT d.key_version AS "keyVersion", d.nonce, d.auth_tag AS "authTag",
              d.ciphertext, d.expires_at AS "expiresAt",
              latest.action, latest.consent_version AS "consentVersion"
         FROM gift_address_drafts d
         JOIN LATERAL (
           SELECT action, consent_version
             FROM gift_address_draft_consent_events
            WHERE order_id = d.order_id AND recipient_user_id = d.recipient_user_id
            ORDER BY id DESC LIMIT 1
         ) latest ON TRUE
        WHERE d.order_id = $1 AND d.recipient_user_id = $2
          AND d.expires_at > statement_timestamp()`,
      [locked.order.id, req.authUser.id]
    );
    const draft = selected.rows[0];
    if (!draft || draft.action !== 'granted' ||
        Number(draft.consentVersion) !== GIFT_ADDRESS_DRAFT_CONSENT_VERSION) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'gift_address_draft_not_found' });
    }
    const address = decryptGiftAddressDraft({
      encrypted: {
        keyVersion: draft.keyVersion, nonce: draft.nonce,
        authTag: draft.authTag, ciphertext: draft.ciphertext
      },
      orderId: locked.order.id, recipientUserId: req.authUser.id, keyring
    });
    await client.query('COMMIT');
    return res.json({
      draft: { address, expiresAt: new Date(draft.expiresAt).toISOString() },
      addressVerified: false,
      fulfilmentAuthorized: false
    });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('Gift address draft read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_address_draft_read_unavailable' });
  } finally {
    client?.release();
  }
});

app.delete('/api/gifts/orders/:publicReference/address-draft', validateRequestOrigin, requireSession, profileActionLimiter, async (req, res) => {
  const reference = req.params.publicReference;
  if (typeof reference !== 'string' || !/^gift_[a-f0-9]{32}$/i.test(reference)) {
    return res.status(400).json({ error: 'invalid_gift_reference' });
  }
  try {
    // Lock-free preflight: capture the exact consent grant lifecycle. The
    // Ledger request must never run while PostgreSQL row/advisory locks are held.
    const preflight = await pool.query(
      `SELECT o.id, o.sender_id, o.recipient_id, c.id AS consent_event_id,
              c.consent_version AS "consentVersion", c.action
         FROM gift_delivery_orders o
         LEFT JOIN LATERAL (
           SELECT id, consent_version, action
             FROM gift_address_draft_consent_events
            WHERE order_id = o.id AND recipient_user_id = o.recipient_id
            ORDER BY id DESC LIMIT 1
         ) c ON TRUE
        WHERE o.public_reference = $1 AND o.recipient_id = $2`,
      [reference, req.authUser.id]
    );
    const candidate = preflight.rows[0];
    if (!candidate) return res.status(404).json({ error: 'gift_address_draft_not_available' });
    if (candidate.action !== 'granted') return res.status(204).end();

    const operationId = derivePrivacyRecoveryOperationId({
      eventType: 'gift_address_draft_consent_withdrawn',
      userId: req.authUser.id,
      resourceId: candidate.id,
      generation: candidate.consent_event_id
    });
    await runAckGatedPrivacyRecoveryOperation({
      pool,
      operationId,
      event: {
        eventType: 'gift_address_draft_consent_withdrawn',
        userId: req.authUser.id,
        resourceId: candidate.id
      },
      apply: async client => {
        const locked = await lockGiftAddressDraftOrder(client, {
          publicReference: reference, recipientUserId: req.authUser.id
        });
        if (!locked.ok || locked.order.id !== candidate.id ||
            locked.order.sender_id !== candidate.sender_id ||
            locked.order.recipient_id !== candidate.recipient_id) {
          throw new Error('gift_address_draft_state_changed_retry');
        }
        const current = await client.query(
          `SELECT id, consent_version, action
             FROM gift_address_draft_consent_events
            WHERE order_id = $1 AND recipient_user_id = $2
            ORDER BY id DESC LIMIT 1
            FOR UPDATE`,
          [candidate.id, req.authUser.id]
        );
        if (current.rows[0]?.id !== candidate.consent_event_id ||
            current.rows[0]?.action !== 'granted' ||
            Number(current.rows[0]?.consent_version) !== GIFT_ADDRESS_DRAFT_CONSENT_VERSION) {
          throw new Error('gift_address_draft_state_changed_retry');
        }
        await withdrawGiftAddressDraft(client, {
          orderId: candidate.id, recipientUserId: req.authUser.id,
          actorUserId: req.authUser.id, consentVersion: GIFT_ADDRESS_DRAFT_CONSENT_VERSION
        });
        return { withdrawn: true };
      }
    });
    return res.status(204).end();
  } catch (error) {
    if (String(error?.message || '').startsWith('privacy_recovery_ledger_')) {
      console.error('Privacy recovery Ledger blocked gift address draft withdrawal:', error?.message || 'unknown error');
      return res.status(503).json({ error: 'privacy_recovery_ledger_unavailable' });
    }
    if (error?.message === 'gift_address_draft_state_changed_retry') {
      return res.status(409).json({ error: 'gift_address_draft_state_changed_retry' });
    }
    console.error('Gift address draft withdrawal failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_address_draft_withdrawal_unavailable' });
  }
});

app.get('/api/gifts/orders', requireSession, profileActionLimiter, async (req, res) => {
  try {
    const read = await withActiveAccountRead(req.authUser.id, client => client.query(
      `SELECT public_reference AS "publicReference", product_name_snapshot AS "productName",
              product_category AS "productCategory", CASE
                WHEN total_minor_units BETWEEN 0 AND 9007199254740991::bigint
                  THEN total_minor_units::double precision
                ELSE NULL
              END AS "totalMinorUnits",
              currency, status, expires_at AS "expiresAt",
              payment_status AS "paymentStatus",
              recipient_requests_disabled_at AS "recipientRequestsDisabledAt",
              EXISTS (
                SELECT 1 FROM gift_delivery_order_events decline_event
                WHERE decline_event.order_id = gift_delivery_orders.id
                  AND decline_event.event_type = 'payment_reconciliation_required'
                  AND decline_event.metadata->>'reason' = 'recipient_declined_active_payment'
              ) AS "pendingRecipientDecline",
              statement_timestamp() AS "serverNow",
              created_at AS "createdAt",
              estimated_delivery_start AS "estimatedDeliveryStart",
              estimated_delivery_end AS "estimatedDeliveryEnd",
              CASE WHEN recipient_id = $1 THEN 'recipient' ELSE 'sender' END AS "myRole"
       FROM gift_delivery_orders
       WHERE sender_id = $1 OR recipient_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.authUser.id]
    ));
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    const result = read.value;
    // PostgreSQL int8 values otherwise serialize as decimal strings, which the
    // privacy-safe UI intentionally rejects. Keep only exact safe-integer prices.
    // Expiry and recipient opt-out are projected independently of payment state:
    // a payment awaiting reconciliation must never leave consent actions enabled.
    const orders = result.rows
      .filter(order => Number.isSafeInteger(order.totalMinorUnits) && order.totalMinorUnits >= 0)
      .map(order => {
        const status = projectGiftOrderStatus({ ...order, pendingRecipientDecline: order.pendingRecipientDecline }, new Date(order.serverNow).getTime());
        const {
          expiresAt,
          paymentStatus,
          recipientRequestsDisabledAt,
          serverNow,
          ...safeOrder
        } = order;
        return { ...safeOrder, status };
      });
    return res.json({ orders });
  } catch (error) {
    console.error('Gift order list failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'gift_orders_unavailable' });
  }
});

app.get('/api/moderation/identity-l3/submissions', requireSession, async (req, res) => {
  if (process.env.IDENTITY_L3_ENABLED !== 'true') return res.status(503).json({ error: 'l3_feature_disabled' });
  try {
    const result = await withActiveModeratorRead(req.authUser.id, client => client.query(
      `SELECT s.id AS "submissionId", s.user_id AS "applicantReference", s.uploaded_at AS "uploadedAt",
              s.media_mime_type AS "mimeType", s.media_size_bytes AS "sizeBytes",
              s.media_duration_seconds AS "durationSeconds",
              s.processing_attempts AS "processingAttempts"
       FROM identity_l3_submissions s
       JOIN users u ON u.id = s.user_id AND u.status = 'active'
       JOIN identity_l3_consents c ON c.user_id = s.user_id
         AND c.consent_version = $1 AND c.withdrawn_at IS NULL
       WHERE s.status = 'pending_review'
       ORDER BY s.processing_completed_at NULLS LAST, s.uploaded_at, s.id
       LIMIT 50`,
      [IDENTITY_L3_CONSENT_VERSION]
    ));
    if (!result.active) return res.status(401).json({ error: 'account_not_active' });
    if (result.value?.forbidden) return res.status(403).json({ error: 'moderator_access_required' });
    return res.json({ submissions: result.value.rows });
  } catch (error) {
    console.error('L3 moderator queue read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'l3_moderation_unavailable' });
  }
});

app.get('/api/moderation/identity-l3/submissions/:submissionId/media', requireSession, identityL3Limiter, async (req, res) => {
  if (process.env.IDENTITY_L3_ENABLED !== 'true') return res.status(503).json({ error: 'l3_feature_disabled' });
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.submissionId)) {
    return res.status(400).json({ error: 'l3_submission_id_invalid' });
  }
  let encryptionKey;
  try {
    encryptionKey = parseIdentityL3EncryptionKeyring();
  } catch {
    return res.status(503).json({ error: 'l3_media_unavailable' });
  }
  let client;
  let transactionOpen = false;
  let mediaStream = null;
  try {
    client = await pool.connect();
    // BEGIN may have reached PostgreSQL even if its acknowledgement is lost.
    transactionOpen = true;
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const moderator = await client.query(
      "SELECT role FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!moderator.rowCount) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (!['admin', 'moderator'].includes(moderator.rows[0].role)) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(403).json({ error: 'moderator_access_required' });
    }
    const candidate = await client.query(
      'SELECT user_id FROM identity_l3_submissions WHERE id = $1',
      [req.params.submissionId]
    );
    if (!candidate.rowCount) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(404).json({ error: 'l3_submission_not_found' });
    }
    await acquireGiftSafetyUserLocks(client, candidate.rows[0].user_id);
    const submission = await client.query(
      `SELECT s.storage_object_key, s.media_mime_type, s.media_size_bytes
       FROM identity_l3_submissions s
       JOIN users u ON u.id = s.user_id AND u.status = 'active'
       JOIN identity_l3_consents c ON c.user_id = s.user_id
         AND c.consent_version = $2 AND c.withdrawn_at IS NULL
       WHERE s.id = $1 AND s.status = 'pending_review'
       FOR SHARE OF s, u, c`,
      [req.params.submissionId, IDENTITY_L3_CONSENT_VERSION]
    );
    const row = submission.rows[0];
    if (!row || !row.storage_object_key || !['video/mp4', 'video/webm'].includes(row.media_mime_type)) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(404).json({ error: 'l3_media_not_available' });
    }
    mediaStream = await openIdentityL3Stream({
      objectKey: row.storage_object_key,
      root: process.env.IDENTITY_L3_STORAGE_DIR,
      tempRoot: process.env.IDENTITY_L3_TEMP_DIR,
      key: encryptionKey,
      maxBytes: IDENTITY_L3_MAX_MEDIA_BYTES
    });
    await client.query(
      "INSERT INTO identity_l3_media_access_events (submission_id, moderator_user_id, access_type) VALUES ($1, $2, 'viewed')",
      [req.params.submissionId, req.authUser.id]
    );
    await client.query('COMMIT');
    transactionOpen = false;
    res.setHeader('Content-Type', row.media_mime_type);
    res.setHeader('Content-Length', String(row.media_size_bytes));
    res.setHeader('Content-Disposition', 'inline; filename="identity-l3-review.' + (row.media_mime_type === 'video/mp4' ? 'mp4' : 'webm') + '"');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    await pipeline(mediaStream, res);
  } catch (error) {
    if (transactionOpen && client) {
      // This catch also handles a lost COMMIT response. A successful ROLLBACK
      // would not prove that the access-audit transaction did not commit, so
      // discard the connection instead of returning it to the pool.
      client.release(error);
      client = null;
      transactionOpen = false;
    }
    if (!res.headersSent) {
      const status = error instanceof IdentityL3StorageError ? 503 : 500;
      return res.status(status).json({ error: 'l3_media_unavailable' });
    }
    res.destroy(error);
  } finally {
    client?.release();
    if (mediaStream && !mediaStream.destroyed) mediaStream.destroy();
  }
});

app.post('/api/moderation/identity-l3/submissions/:submissionId/decision', validateRequestOrigin, requireSession, identityL3Limiter, async (req, res) => {
  if (process.env.IDENTITY_L3_ENABLED !== 'true') return res.status(503).json({ error: 'l3_feature_disabled' });
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.submissionId)) {
    return res.status(400).json({ error: 'l3_submission_id_invalid' });
  }
  const keys = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? Object.keys(req.body).sort()
    : [];
  const decision = req.body?.decision;
  const reasonCode = req.body?.reasonCode;
  const reasonAllowed = decision === 'approved'
    ? reasonCode === 'video_matches_l2'
    : decision === 'rejected' && ['video_mismatch', 'statement_incomplete', 'suspected_spoofing', 'quality_insufficient', 'other'].includes(reasonCode);
  if (keys.length !== 2 || keys[0] !== 'decision' || keys[1] !== 'reasonCode' || !reasonAllowed) {
    return res.status(400).json({ error: 'l3_moderation_decision_invalid' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const moderator = await client.query(
      "SELECT role FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [req.authUser.id]
    );
    if (!moderator.rowCount) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (!['admin', 'moderator'].includes(moderator.rows[0].role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'moderator_access_required' });
    }
    const candidate = await client.query(
      'SELECT user_id FROM identity_l3_submissions WHERE id = $1',
      [req.params.submissionId]
    );
    if (!candidate.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'l3_submission_not_found' });
    }
    await acquireGiftSafetyUserLocks(client, candidate.rows[0].user_id);
    const submission = await client.query(
      `SELECT s.id, s.user_id
       FROM identity_l3_submissions s
       JOIN users u ON u.id = s.user_id AND u.status = 'active'
       JOIN identity_l3_consents c ON c.user_id = s.user_id
         AND c.consent_version = $2 AND c.withdrawn_at IS NULL
       WHERE s.id = $1 AND s.status = 'pending_review'
       FOR UPDATE OF s, u, c`,
      [req.params.submissionId, IDENTITY_L3_CONSENT_VERSION]
    );
    if (!submission.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'l3_submission_not_reviewable' });
    }
    const mediaReview = await client.query(
      'SELECT 1 FROM identity_l3_media_access_events WHERE submission_id = $1 AND moderator_user_id = $2 LIMIT 1',
      [req.params.submissionId, req.authUser.id]
    );
    if (!mediaReview.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'l3_media_review_required' });
    }
    await client.query(
      "SELECT set_config('app.identity_l3_actor_user_id', $1, true), set_config('app.identity_l3_reason_code', $2, true)",
      [req.authUser.id, reasonCode]
    );
    const updated = decision === 'approved'
      ? await client.query(
        `UPDATE identity_l3_submissions
         SET status = 'approved', reviewed_by = $2, reviewed_at = statement_timestamp(),
             decision_reason_code = $3, approved_at = statement_timestamp(),
             expires_at = statement_timestamp() + INTERVAL '6 months'
         WHERE id = $1 AND status = 'pending_review'
         RETURNING id, status, expires_at`,
        [req.params.submissionId, req.authUser.id, reasonCode]
      )
      : await client.query(
        `UPDATE identity_l3_submissions
         SET status = 'rejected', reviewed_by = $2, reviewed_at = statement_timestamp(),
             decision_reason_code = $3
         WHERE id = $1 AND status = 'pending_review'
         RETURNING id, status`,
        [req.params.submissionId, req.authUser.id, reasonCode]
      );
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'l3_submission_not_reviewable' });
    }
    await client.query('COMMIT');
    return res.json({
      submissionId: updated.rows[0].id,
      status: updated.rows[0].status,
      expiresAt: updated.rows[0].expires_at || null,
      purgeStatus: decision === 'rejected' ? 'queued' : 'not_required'
    });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('L3 moderator decision failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'l3_moderation_unavailable' });
  } finally {
    client?.release();
  }
});

app.post('/api/identity/l3/upload-capability', validateRequestOrigin, requireSession, identityL3Limiter, async (req, res) => {
  if (process.env.IDENTITY_L3_ENABLED !== 'true') return res.status(503).json({ error: 'l3_feature_disabled' });
  try {
    const capability = await withPooledTransaction(pool, client =>
      issueIdentityL3UploadCapability(client, { userId: req.authUser.id })
    );
    return res.status(201).json(capability);
  } catch (error) {
    if (error instanceof IdentityL3UploadTokenError) {
      const status = error.code === 'l3_consent_required' ? 403
        : error.code === 'l3_submission_not_uploadable' ? 409 : 403;
      return res.status(status).json({ error: error.code });
    }
    console.error('L3 upload capability issue failed:', error?.message || 'unknown error');
    return res.status(503).json({ error: 'l3_upload_unavailable' });
  }
});

app.post('/api/identity/l3/upload', validateRequestOrigin, requireSession, identityL3Limiter, async (req, res) => {
  if (process.env.IDENTITY_L3_ENABLED !== 'true') return res.status(503).json({ error: 'l3_feature_disabled' });
  const contentType = String(req.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  const contentEncoding = String(req.get('content-encoding') || 'identity').trim().toLowerCase();
  const token = req.get('x-identity-l3-upload-token');
  const lengthHeader = req.get('content-length');
  if (!['video/mp4', 'video/webm'].includes(contentType) || contentEncoding !== 'identity') {
    return res.status(415).json({ error: 'l3_media_type_not_supported' });
  }
  if (typeof token !== 'string' || token.length > 64) {
    return res.status(401).json({ error: 'l3_upload_token_invalid_or_expired' });
  }
  if (lengthHeader !== undefined &&
      (!/^\d+$/.test(lengthHeader) || Number(lengthHeader) < 1 || Number(lengthHeader) > IDENTITY_L3_MAX_MEDIA_BYTES)) {
    return res.status(Number(lengthHeader) > IDENTITY_L3_MAX_MEDIA_BYTES ? 413 : 400).json({
      error: Number(lengthHeader) > IDENTITY_L3_MAX_MEDIA_BYTES ? 'l3_media_too_large' : 'l3_content_length_invalid'
    });
  }
  const storageRoot = process.env.IDENTITY_L3_STORAGE_DIR;
  let encryptionKey;
  try {
    encryptionKey = parseIdentityL3EncryptionKeyring();
  } catch {
    return res.status(503).json({ error: 'l3_upload_unavailable' });
  }
  if (!storageRoot) return res.status(503).json({ error: 'l3_upload_unavailable' });

  let storedObject = null;
  let committed = false;
  try {
    const uploaded = await withPooledTransaction(pool, async client => {
      // Shared transaction lock excludes the exclusive orphan sweep from the
      // moment before publication until the DB reference is committed/rolled back.
      await client.query(
        "SELECT pg_advisory_xact_lock_shared(hashtext('identity-l3-orphan-sweep'))"
      );
      const { submissionId } = await consumeIdentityL3UploadCapability(client, {
        userId: req.authUser.id,
        uploadToken: token
      });
      storedObject = await storeIdentityL3Stream({
        source: req,
        root: storageRoot,
        key: encryptionKey,
        maxBytes: IDENTITY_L3_MAX_MEDIA_BYTES
      });
      if (storedObject.sizeBytes < 1) {
        throw new IdentityL3StorageError('l3_media_empty');
      }
      await client.query(
        "SELECT set_config('app.identity_l3_actor_user_id', $1, true), set_config('app.identity_l3_reason_code', 'applicant_media_uploaded', true)",
        [req.authUser.id]
      );
      const saved = await client.query(
        `UPDATE identity_l3_submissions
         SET status = 'uploaded',
             storage_object_key = $3,
             media_sha256 = $4,
             media_mime_type = $5,
             media_size_bytes = $6,
             uploaded_at = statement_timestamp()
         WHERE id = $1 AND user_id = $2 AND status = 'upload_authorized'
         RETURNING id, status, uploaded_at`,
        [submissionId, req.authUser.id, storedObject.objectKey, storedObject.sha256, contentType, storedObject.sizeBytes]
      );
      if (!saved.rowCount) throw new IdentityL3UploadTokenError('l3_submission_not_uploadable');
      return saved.rows[0];
    });
    committed = true;
    return res.status(201).json({
      submissionId: uploaded.id,
      status: uploaded.status,
      uploadedAt: uploaded.uploaded_at
    });
  } catch (error) {
    // A failed COMMIT has an ambiguous outcome: a separate pooled SELECT can
    // race the original transaction and report no reference before it commits.
    // Never unlink here. The hourly orphan sweeper waits its age grace period and
    // removes this encrypted object only after confirming no submission references it.
    if (storedObject && !committed) {
      console.warn('L3 upload object retained for delayed orphan verification');
    }
    if (error instanceof IdentityL3UploadTokenError) {
      return res.status(error.code === 'l3_consent_required' ? 403
        : error.code === 'l3_upload_requires_live_l2' ? 403
          : error.code === 'l3_submission_not_uploadable' ? 409 : 401).json({ error: error.code });
    }
    if (error instanceof IdentityL3StorageError) {
      const status = error.code === 'l3_media_too_large' ? 413
        : error.code === 'l3_media_empty' ? 400
          : ['l3_storage_key_invalid', 'l3_storage_keyring_invalid', 'l3_storage_key_unavailable', 'l3_storage_root_missing'].includes(error.code) ? 503 : 400;
      return res.status(status).json({ error: error.code });
    }
    console.error('L3 encrypted upload failed:', error?.code || 'upload_failed');
    return res.status(500).json({ error: 'l3_upload_failed' });
  }
});

app.get('/api/identity/l3/consent', requireSession, async (req, res) => {
  try {
    const read = await withActiveAccountRead(req.authUser.id, async client => {
      const consent = await client.query(
        `SELECT consent_version, granted_at, withdrawn_at
         FROM identity_l3_consents WHERE user_id = $1`,
        [req.authUser.id]
      );
      const purge = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE status IN ('queued', 'processing'))::int AS pending,
           COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
         FROM identity_l3_media_purge_jobs
         WHERE user_id = $1`,
        [req.authUser.id]
      );
      return { consent: consent.rows[0] || null, purge: purge.rows[0] };
    });
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    const consent = read.value.consent;
    const pendingPurgeJobs = Number(read.value.purge?.pending || 0);
    const failedPurgeJobs = Number(read.value.purge?.failed || 0);
    return res.json({
      version: IDENTITY_L3_CONSENT_VERSION,
      notice: IDENTITY_L3_CONSENT_NOTICE,
      enabled: process.env.IDENTITY_L3_ENABLED === 'true',
      accepted: Boolean(consent && consent.consent_version === IDENTITY_L3_CONSENT_VERSION && !consent.withdrawn_at),
      grantedAt: consent?.granted_at || null,
      withdrawnAt: consent?.withdrawn_at || null,
      purgeStatus: failedPurgeJobs > 0 ? 'failed' : pendingPurgeJobs > 0 ? 'pending' : 'complete',
      pendingPurgeJobs,
      failedPurgeJobs
    });
  } catch (error) {
    console.error('L3 consent read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'l3_consent_unavailable' });
  }
});

app.put('/api/identity/l3/consent', validateRequestOrigin, requireSession, identityL3Limiter, async (req, res) => {
  const keys = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? Object.keys(req.body).sort()
    : [];
  if (keys.length !== 2 || keys[0] !== 'accepted' || keys[1] !== 'version' ||
      req.body.accepted !== true || req.body.version !== IDENTITY_L3_CONSENT_VERSION) {
    return res.status(400).json({ error: 'explicit_l3_consent_required' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await acquireGiftSafetyUserLocks(client, req.authUser.id);
    const account = await client.query(
      `SELECT u.status AS account_status, p.gender,
              iv.status AS identity_status, iv.provider_environment,
              iv.provider_status, iv.provider_session_id
       FROM users u
       JOIN profiles p ON p.user_id = u.id
       JOIN identity_verifications iv ON iv.user_id = u.id
       WHERE u.id = $1 AND iv.provider = 'didit'
       FOR UPDATE OF u, p, iv`,
      [req.authUser.id]
    );
    const verified = account.rows[0];
    if (!verified || verified.account_status !== 'active' || verified.gender !== 'male' ||
        verified.identity_status !== 'verified' || verified.provider_environment !== 'live' ||
        verified.provider_status !== 'Approved' || !verified.provider_session_id) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'l3_consent_requires_live_l2' });
    }

    const current = await client.query(
      'SELECT consent_version, withdrawn_at FROM identity_l3_consents WHERE user_id = $1 FOR UPDATE',
      [req.authUser.id]
    );
    const existing = current.rows[0];
    if (existing && existing.consent_version === IDENTITY_L3_CONSENT_VERSION && !existing.withdrawn_at) {
      await client.query('COMMIT');
      return res.json({ version: IDENTITY_L3_CONSENT_VERSION, accepted: true, alreadyAccepted: true });
    }

    await client.query(
      `INSERT INTO identity_l3_consents (user_id, consent_version, granted_at, withdrawn_at, updated_at)
       VALUES ($1, $2, statement_timestamp(), NULL, statement_timestamp())
       ON CONFLICT (user_id) DO UPDATE SET
         consent_version = EXCLUDED.consent_version,
         granted_at = EXCLUDED.granted_at,
         withdrawn_at = NULL,
         updated_at = statement_timestamp()`,
      [req.authUser.id, IDENTITY_L3_CONSENT_VERSION]
    );
    await client.query(
      `INSERT INTO identity_l3_consent_events
         (user_id, actor_user_id, event_type, consent_version, occurred_at)
       VALUES ($1, $1, 'granted', $2, statement_timestamp())`,
      [req.authUser.id, IDENTITY_L3_CONSENT_VERSION]
    );
    await client.query('COMMIT');
    return res.status(201).json({ version: IDENTITY_L3_CONSENT_VERSION, accepted: true });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    console.error('L3 consent grant failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'l3_consent_unavailable' });
  } finally {
    client?.release();
  }
});

app.delete('/api/identity/l3/consent', validateRequestOrigin, requireSession, identityL3Limiter, async (req, res) => {
  const userId = req.authUser.id;
  let client;

  const applyWithdrawal = async (transactionClient, expectedConsent, expectedActive) => {
    // Match the grant/upload lock order. These locks are acquired only after
    // the Ledger ACK for an active consent withdrawal.
    await acquireGiftSafetyUserLocks(transactionClient, userId);
    const account = await transactionClient.query(
      "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR UPDATE",
      [userId]
    );
    if (!account.rowCount) throw new Error('account_not_active');

    const currentResult = await transactionClient.query(
      `SELECT consent_version, granted_at::text AS granted_at,
              withdrawn_at::text AS withdrawn_at
         FROM identity_l3_consents WHERE user_id = $1 FOR UPDATE`,
      [userId]
    );
    const current = currentResult.rows[0] || null;
    const sameLifecycle = expectedConsent === null
      ? current === null
      : Boolean(current &&
          current.consent_version === expectedConsent.consent_version &&
          current.granted_at === expectedConsent.granted_at &&
          current.withdrawn_at === expectedConsent.withdrawn_at);
    if (!sameLifecycle || Boolean(current && !current.withdrawn_at) !== expectedActive) {
      throw new Error('identity_l3_consent_state_changed_retry');
    }
    if (expectedConsent === null) {
      const residual = await transactionClient.query(
        `SELECT
           (SELECT COUNT(*) FROM identity_l3_upload_tokens WHERE user_id = $1) +
           (SELECT COUNT(*) FROM identity_l3_submissions WHERE user_id = $1) +
           (SELECT COUNT(*) FROM identity_l3_media_purge_jobs WHERE user_id = $1) AS residual_count`,
        [userId]
      );
      if (Number(residual.rows[0]?.residual_count || 0) > 0) {
        throw new Error('identity_l3_consent_lifecycle_missing_reconciliation_required');
      }
    }

    // Revoke every outstanding upload capability before changing submissions.
    await transactionClient.query(
      `UPDATE identity_l3_upload_tokens
          SET revoked_at = statement_timestamp()
        WHERE user_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL`,
      [userId]
    );
    await transactionClient.query(
      "SELECT set_config('app.identity_l3_actor_user_id', '', true), set_config('app.identity_l3_reason_code', 'consent_withdrawn', true)"
    );

    const submissions = await transactionClient.query(
      `SELECT id, status, storage_object_key
         FROM identity_l3_submissions
        WHERE user_id = $1
          AND (
            status IN ('draft', 'upload_authorized', 'uploaded', 'processing', 'pending_review', 'approved')
            OR storage_object_key IS NOT NULL
          )
        ORDER BY created_at, id
        FOR UPDATE`,
      [userId]
    );
    let queuedPurgeJobs = 0;
    for (const submission of submissions.rows) {
      if (['draft', 'upload_authorized', 'uploaded', 'processing', 'pending_review'].includes(submission.status)) {
        await transactionClient.query(
          "UPDATE identity_l3_submissions SET status = 'withdrawn' WHERE id = $1 AND user_id = $2",
          [submission.id, userId]
        );
      } else if (submission.status === 'approved') {
        // Revoke profile access immediately while preserving the original
        // reviewer decision as immutable evidence.
        await transactionClient.query(
          "UPDATE identity_l3_submissions SET status = 'revoked', revoked_at = statement_timestamp() WHERE id = $1 AND user_id = $2",
          [submission.id, userId]
        );
      }

    }

    // The consent trigger requires every active submission to be terminal
    // before withdrawal is recorded. Keep the transition and audit event in
    // this same transaction, after token revocation and submission updates.
    if (expectedActive) {
      const withdrawn = await transactionClient.query(
        `UPDATE identity_l3_consents
            SET withdrawn_at = statement_timestamp(), updated_at = statement_timestamp()
          WHERE user_id = $1 AND withdrawn_at IS NULL
          RETURNING consent_version, withdrawn_at::text AS withdrawn_at`,
        [userId]
      );
      if (withdrawn.rowCount !== 1) throw new Error('identity_l3_consent_state_changed_retry');
      await transactionClient.query(
        `INSERT INTO identity_l3_consent_events
           (user_id, actor_user_id, event_type, consent_version, occurred_at)
         VALUES ($1, $1, 'withdrawn', $2, $3)`,
        [userId, withdrawn.rows[0].consent_version, withdrawn.rows[0].withdrawn_at]
      );
    }

    // Requeue only after the immutable withdrawal event and current consent
    // state are visible to the DB guard in this same transaction. For an
    // already-withdrawn account, the prior matching event remains the proof.
    for (const submission of submissions.rows) {
      if (!submission.storage_object_key) continue;
      const requeued = await transactionClient.query(
        `UPDATE identity_l3_media_purge_jobs
            SET status = 'queued',
                attempts = 0,
                next_attempt_at = statement_timestamp(),
                lease_token = NULL,
                lease_expires_at = NULL,
                last_error_code = NULL,
                updated_at = statement_timestamp()
          WHERE submission_id = $1
            AND user_id = $2
            AND status = 'failed'
          RETURNING id`,
        [submission.id, userId]
      );
      queuedPurgeJobs += requeued.rowCount;
    }

    const purgeCounts = await transactionClient.query(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ('queued', 'processing'))::int AS pending,
         COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
         FROM identity_l3_media_purge_jobs
        WHERE user_id = $1`,
      [userId]
    );
    const pendingCount = Number(purgeCounts.rows[0]?.pending || 0);
    const failedCount = Number(purgeCounts.rows[0]?.failed || 0);
    return {
      withdrawn: expectedActive,
      purgeStatus: failedCount > 0 ? 'failed' : pendingCount > 0 ? 'pending' : 'complete',
      pendingPurgeJobs: pendingCount,
      failedPurgeJobs: failedCount,
      requeuedFailedJobs: queuedPurgeJobs
    };
  };

  try {
    // Capture the exact grant lifecycle without holding locks during the
    // independent Ledger round-trip.
    const preflight = await pool.query(
      `SELECT u.id AS active_user_id, c.consent_version,
              c.granted_at::text AS granted_at, c.withdrawn_at::text AS withdrawn_at
         FROM users u
         LEFT JOIN identity_l3_consents c ON c.user_id = u.id
        WHERE u.id = $1 AND u.status = 'active'`,
      [userId]
    );
    if (!preflight.rows[0]) return res.status(401).json({ error: 'account_not_active' });
    const expectedConsent = preflight.rows[0].consent_version == null
      ? null
      : {
          consent_version: preflight.rows[0].consent_version,
          granted_at: preflight.rows[0].granted_at,
          withdrawn_at: preflight.rows[0].withdrawn_at
        };
    const wasActive = Boolean(expectedConsent && !expectedConsent.withdrawn_at);
    const failedPurgeSnapshot = await pool.query(
      `SELECT id::text AS id, updated_at::text AS updated_at
         FROM identity_l3_media_purge_jobs
        WHERE user_id = $1 AND status = 'failed'
        ORDER BY id`,
      [userId]
    );
    let result;

    if (expectedConsent && (
        typeof expectedConsent.granted_at !== 'string' ||
        expectedConsent.granted_at.length === 0 || expectedConsent.granted_at.length > 64 ||
        !Number.isSafeInteger(Number(expectedConsent.consent_version)))) {
      throw new Error('identity_l3_consent_lifecycle_invalid');
    }
    const lifecycleGeneration = expectedConsent
      ? `${expectedConsent.consent_version}:${expectedConsent.granted_at}`
      : 'missing-consent-lifecycle';
    const retryGeneration = !wasActive && failedPurgeSnapshot.rowCount > 0
      ? `:failed-retry:${createHash('sha256')
          .update(JSON.stringify(failedPurgeSnapshot.rows))
          .digest('hex')}`
      : '';
    const operationId = derivePrivacyRecoveryOperationId({
      eventType: 'identity_l3_consent_withdrawn',
      userId,
      resourceId: 'identity-l3-consent',
      generation: `${lifecycleGeneration}${retryGeneration}`
    });
    const operation = await runAckGatedPrivacyRecoveryOperation({
      pool,
      operationId,
      event: { eventType: 'identity_l3_consent_withdrawn', userId },
      apply: transactionClient => applyWithdrawal(transactionClient, expectedConsent, wasActive)
    });
    if (operation.duplicate) {
      const counts = await pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status IN ('queued', 'processing'))::int AS pending,
           COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
         FROM identity_l3_media_purge_jobs
        WHERE user_id = $1`,
        [userId]
      );
      const pendingCount = Number(counts.rows[0]?.pending || 0);
      const failedCount = Number(counts.rows[0]?.failed || 0);
      result = {
        withdrawn: wasActive,
        purgeStatus: failedCount > 0 ? 'failed' : pendingCount > 0 ? 'pending' : 'complete',
        pendingPurgeJobs: pendingCount,
        failedPurgeJobs: failedCount,
        requeuedFailedJobs: 0
      };
    } else {
      result = operation.result;
    }

    return res.json({
      version: IDENTITY_L3_CONSENT_VERSION,
      accepted: false,
      withdrawn: result.withdrawn,
      purgeStatus: result.purgeStatus,
      pendingPurgeJobs: result.pendingPurgeJobs,
      failedPurgeJobs: result.failedPurgeJobs,
      requeuedFailedJobs: result.requeuedFailedJobs
    });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    if (error?.message === 'identity_l3_consent_state_changed_retry') {
      return res.status(409).json({ error: 'identity_l3_consent_state_changed_retry' });
    }
    if (error?.message === 'account_not_active') {
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (String(error?.message || '').startsWith('privacy_recovery_ledger_') ||
        String(error?.message || '').startsWith('privacy_recovery_operation_')) {
      console.error('Privacy recovery ledger rejected L3 consent withdrawal:', error?.message || 'unknown error');
      return res.status(503).json({ error: 'privacy_recovery_ledger_unavailable' });
    }
    console.error('L3 consent withdrawal failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'l3_consent_withdrawal_unavailable' });
  } finally {
    client?.release();
  }
});

app.get('/api/ads/consent', requireSession, async (req, res) => {
  try {
    const read = await withActiveAccountRead(req.authUser.id, client => client.query(
      `SELECT ads_consent, date_offers_consent, wedding_offers_consent,
              marriage_planning_opt_in, category_consents, consent_version
       FROM ad_consent_preferences WHERE user_id = $1`,
      [req.authUser.id]
    ));
    if (!read.active) return res.status(401).json({ error: 'account_not_active' });
    return res.json({
      version: AD_CONSENT_VERSION,
      preferences: serializeAdConsentPreferences(read.value.rows[0])
    });
  } catch (error) {
    console.error('Ad consent preferences read failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'ad_consent_preferences_unavailable' });
  }
});

app.put('/api/ads/consent', validateRequestOrigin, requireSession, profileActionLimiter, async (req, res) => {
  const validation = normalizeAdConsentPreferences(req.body);
  if (!validation.ok) {
    return res.status(400).json({
      error: validation.error,
      ...(validation.field ? { field: validation.field } : {}),
      ...(validation.category ? { category: validation.category } : {})
    });
  }

  const preferences = validation.value;
  const userId = req.authUser.id;
  let client;

  const persistPreferencesAndHistory = async transactionClient => {
    const result = await transactionClient.query(
      `INSERT INTO ad_consent_preferences
         (user_id, ads_consent, date_offers_consent, wedding_offers_consent,
          marriage_planning_opt_in, category_consents, consent_version, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, statement_timestamp())
       ON CONFLICT (user_id) DO UPDATE SET
         ads_consent = EXCLUDED.ads_consent,
         date_offers_consent = EXCLUDED.date_offers_consent,
         wedding_offers_consent = EXCLUDED.wedding_offers_consent,
         marriage_planning_opt_in = EXCLUDED.marriage_planning_opt_in,
         category_consents = EXCLUDED.category_consents,
         consent_version = EXCLUDED.consent_version,
         updated_at = statement_timestamp()
       RETURNING ads_consent, date_offers_consent, wedding_offers_consent,
                 marriage_planning_opt_in, category_consents, consent_version`,
      [
        userId,
        preferences.adsConsent,
        preferences.dateOffersConsent,
        preferences.weddingOffersConsent,
        preferences.marriagePlanningOptIn,
        JSON.stringify(preferences.categoryConsents),
        AD_CONSENT_VERSION
      ]
    );
    const savedPreferences = serializeAdConsentPreferences(result.rows[0]);
    await transactionClient.query(
      'INSERT INTO ad_consent_history (user_id, consent_version, preferences) VALUES ($1, $2, $3::jsonb)',
      [userId, AD_CONSENT_VERSION, JSON.stringify(savedPreferences)]
    );
    return savedPreferences;
  };

  try {
    // This read is deliberately lock-free: no PostgreSQL lock may be held while
    // waiting for the independent Privacy Ledger acknowledgement.
    const preflight = await pool.query(
      `SELECT u.id AS active_user_id, p.user_id, p.ads_consent, p.date_offers_consent,
              p.wedding_offers_consent, p.marriage_planning_opt_in,
              p.category_consents, p.consent_version, p.updated_at::text AS updated_at
         FROM users u
         LEFT JOIN ad_consent_preferences p ON p.user_id = u.id
        WHERE u.id = $1 AND u.status = 'active'`,
      [userId]
    );
    if (!preflight.rows[0]) return res.status(401).json({ error: 'account_not_active' });
    const previous = preflight.rows[0].user_id ? preflight.rows[0] : null;
    const consentRevoked = hasAdConsentRevocation(previous, preferences);

    if (consentRevoked) {
      const generation = getAdConsentLifecycleGeneration(previous);
      const operationId = derivePrivacyRecoveryOperationId({
        eventType: 'ad_consent_revoked',
        userId,
        resourceId: 'ad-consent',
        generation
      });
      const operation = await runAckGatedPrivacyRecoveryOperation({
        pool,
        operationId,
        event: { eventType: 'ad_consent_revoked', userId },
        apply: async transactionClient => {
          // Reacquire locks only after the ACK. A re-consent or any other update
          // during the network round-trip makes this operation non-applicable.
          const activeAccount = await transactionClient.query(
            'SELECT id FROM users WHERE id = $1 AND status = \'active\' FOR SHARE',
            [userId]
          );
          if (activeAccount.rowCount !== 1) throw new Error('account_not_active');
          const currentResult = await transactionClient.query(
            `SELECT user_id, ads_consent, date_offers_consent, wedding_offers_consent,
                    marriage_planning_opt_in, category_consents, consent_version, updated_at::text AS updated_at
               FROM ad_consent_preferences WHERE user_id = $1 FOR UPDATE`,
            [userId]
          );
          const current = currentResult.rows[0] || null;
          if (!isSameAdConsentLifecycle(previous, current)) {
            throw new Error('ad_consent_state_changed_retry');
          }
          return persistPreferencesAndHistory(transactionClient);
        }
      });
      return res.json({
        version: AD_CONSENT_VERSION,
        preferences: operation.result,
        privacyRecovery: { acknowledged: true, duplicate: operation.duplicate === true }
      });
    }

    // Non-revoking writes retain the normal transaction. Re-check under lock:
    // if a concurrent grant made this request a revocation, fail closed and let
    // the client retry through the ACK-gated path instead of bypassing the Ledger.
    client = await pool.connect();
    await client.query('BEGIN');
    const activeAccount = await client.query(
      "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [userId]
    );
    if (activeAccount.rowCount !== 1) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    const currentResult = await client.query(
      `SELECT user_id, ads_consent, date_offers_consent, wedding_offers_consent,
              marriage_planning_opt_in, category_consents, consent_version, updated_at::text AS updated_at
         FROM ad_consent_preferences WHERE user_id = $1 FOR UPDATE`,
      [userId]
    );
    const current = currentResult.rows[0] || null;
    if (hasAdConsentRevocation(current, preferences)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'ad_consent_state_changed_retry' });
    }
    const savedPreferences = await persistPreferencesAndHistory(client);
    await client.query('COMMIT');
    return res.json({ version: AD_CONSENT_VERSION, preferences: savedPreferences });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    if (error?.message === 'ad_consent_state_changed_retry') {
      return res.status(409).json({ error: 'ad_consent_state_changed_retry' });
    }
    if (error?.message === 'account_not_active') {
      return res.status(401).json({ error: 'account_not_active' });
    }
    if (String(error?.message || '').startsWith('privacy_recovery_ledger_') ||
        String(error?.message || '').startsWith('privacy_recovery_operation_')) {
      console.error('Privacy recovery ledger rejected ad consent revocation:', error?.message || 'unknown error');
      return res.status(503).json({ error: 'privacy_recovery_ledger_unavailable' });
    }
    console.error('Ad consent preferences update failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'ad_consent_preferences_unavailable' });
  } finally {
    client?.release();
  }
});

app.post('/api/ads/events', validateRequestOrigin, requireSession, profileActionLimiter, async (req, res) => {
  // No production ad-serving endpoint currently issues trusted placement receipts.
  // Keep ingestion closed so clients cannot manufacture impressions/clicks for an
  // approved campaign without proving that contextual eligibility allowed delivery.
  if (!isAdEventCollectionEnabled()) {
    return res.status(503).json({ error: 'ad_event_collection_unavailable' });
  }

  const validation = validateAdEventPayload(req.body);
  if (!validation.ok) return res.status(400).json({ error: validation.error });

  const userId = req.authUser.id;
  const { eventId, campaignId, eventType } = validation.value;
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    // Lock order is event ID, then account safety, then campaign. Deletion never
    // waits on an event lock, so this order serializes idempotency without a cycle.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ad-event:${eventId}`]);
    await acquireGiftSafetyUserLocks(client, userId);
    const account = await client.query(
      `SELECT u.id, u.premium_lifetime, u.premium_until, p.country
       FROM users u JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1 AND u.status = 'active'
       FOR SHARE OF u, p`,
      [userId]
    );
    if (!account.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'account_not_active' });
    }
    const user = account.rows[0];
    const hasPremium = Boolean(user.premium_until && new Date(user.premium_until).getTime() > Date.now());
    if (hasPremium) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'ads_disabled_for_premium' });
    }
    // No stored row means consent is off. Hold the row lock through insertion
    // so a concurrent revocation is ordered before or after this event.
    const consent = await client.query(
      'SELECT ads_consent, consent_version FROM ad_consent_preferences WHERE user_id = $1 FOR SHARE',
      [userId]
    );
    if (!hasExplicitAdConsent(consent.rows)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'ad_consent_required' });
    }

    const duplicate = await client.query(
      'SELECT user_id, campaign_id, event_type FROM ad_events WHERE event_id = $1',
      [eventId]
    );
    const duplicateStatus = classifyDuplicateAdEvent(duplicate.rows[0], {
      userId: user.id,
      campaignId,
      eventType
    });
    if (duplicateStatus === 'duplicate') {
      await client.query('COMMIT');
      return res.json({ accepted: true, duplicate: true });
    }
    if (duplicateStatus === 'conflict') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'ad_event_id_conflict' });
    }

    // Distinct event IDs for this user/campaign serialize before frequency and
    // click-after-impression checks, preventing parallel requests bypassing either.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ad-campaign:${userId}:${campaignId}`]);

    // A well-formed client ID is not authority to track an arbitrary campaign.
    // Resolve every new event against the server-owned approval registry.
    const campaignResult = await client.query(
      `SELECT id, status, advertiser_verified, creative_version, creative_approved,
              creative_context, category, allowed_country_codes, starts_at, ends_at
       FROM ad_campaigns
       WHERE id = $1
       FOR SHARE`,
      [campaignId]
    );
    const row = campaignResult.rows[0];
    const campaignEligibility = evaluateAdCampaignEligibility(row ? {
      id: row.id,
      status: row.status,
      active: row.status === 'approved',
      advertiserVerified: row.advertiser_verified,
      creativeVersion: row.creative_version,
      creativeApproved: row.creative_approved,
      creativeContext: row.creative_context,
      category: row.category,
      startsAt: row.starts_at instanceof Date ? row.starts_at.toISOString() : row.starts_at,
      endsAt: row.ends_at instanceof Date ? row.ends_at.toISOString() : row.ends_at
    } : null);
    if (!campaignEligibility.eligible) {
      await client.query('ROLLBACK');
      const unknown = campaignEligibility.reason === 'campaign_unknown';
      return res.status(unknown ? 404 : 403).json({
        error: unknown ? 'ad_campaign_not_found' : 'ad_campaign_not_eligible'
      });
    }

    // Country targeting uses only the profile's declared country for now. It is
    // a fail-closed campaign targeting guard, not proof of physical location.
    const profileCountryCode = resolveProfileCountryCode(user.country);
    if (!isCampaignCountryAllowed(row.allowed_country_codes, profileCountryCode)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'ad_campaign_region_not_allowed' });
    }

    const counts = await client.query(AD_EVENT_FREQUENCY_COUNTS_SQL, [userId, campaignId]);
    const eventCounts = counts.rows[0];
    const frequency = evaluateAdEventFrequency({
      eventType,
      impressionCount: eventCounts.impressions,
      clickCount: eventCounts.clicks
    });
    if (!frequency.allowed) {
      await client.query('ROLLBACK');
      const status = frequency.reason === 'impression_required_before_click' ? 409 : 429;
      const retryAfterSeconds = frequency.reason === 'ad_frequency_cap_reached'
        ? eventCounts.impression_retry_after_seconds
        : frequency.reason === 'ad_click_frequency_cap_reached'
          ? eventCounts.click_retry_after_seconds
          : null;
      if (status === 429 && retryAfterSeconds !== null) {
        res.setHeader('Retry-After', String(retryAfterSeconds));
      }
      return res.status(status).json({
        error: frequency.reason,
        ...(status === 429 && retryAfterSeconds !== null ? { retryAfterSeconds } : {})
      });
    }

    await client.query(
      'INSERT INTO ad_events (event_id, user_id, campaign_id, event_type) VALUES ($1, $2, $3, $4)',
      [eventId, user.id, campaignId, eventType]
    );
    await client.query('COMMIT');
    return res.status(201).json({ accepted: true, duplicate: false });
  } catch (error) {
    if (client && !await rollbackPooledTransaction(client)) client = null;
    // Defense in depth for a primary-key collision if a request bypasses the
    // advisory-lock path; never leak this idempotency conflict as a generic 500.
    if (error?.code === '23505' && error?.constraint === 'ad_events_pkey') {
      return res.status(409).json({ error: 'ad_event_id_conflict' });
    }
    console.error('Ad event processing failed:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'ad_event_processing_failed' });
  } finally {
    client?.release();
  }
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'api_route_not_found' });
});

// Validate and lock down both private media roots before the API accepts traffic.
// A missing volume must never be mistaken for an empty store, and existing
// named volumes created by an older image must not retain permissive modes.
if (process.env.PRIVATE_MEDIA_REQUIRE_MOUNT === 'true' || process.env.NODE_ENV === 'production') {
  await ensurePrivateMediaStorageRoot(photoStorageDir, { create: true, mode: 0o700 });
  await ensurePrivateVoiceIntroStorageDirectory();
}

// Decrypted moderator-review staging files live only in the API container's
// bounded private tmpfs. Clear abandoned files on every restart, even while the
// feature flag is off; never leave plaintext from a previous enabled process.
if (process.env.IDENTITY_L3_ENABLED === 'true') {
  await assertIdentityL3StorageReady({
    root: process.env.IDENTITY_L3_STORAGE_DIR,
    tempRoot: process.env.IDENTITY_L3_TEMP_DIR,
    key: parseIdentityL3EncryptionKeyring()
  });
} else if (process.env.IDENTITY_L3_TEMP_DIR) {
  // The scratch directory is cleared even while L3 is disabled. Validate both
  // private roots and their real-path separation before any destructive cleanup.
  await assertIdentityL3TemporaryStorageReady({
    root: process.env.IDENTITY_L3_STORAGE_DIR,
    tempRoot: process.env.IDENTITY_L3_TEMP_DIR
  });
}
if (process.env.IDENTITY_L3_TEMP_DIR) {
  await clearIdentityL3TemporaryFiles({ root: process.env.IDENTITY_L3_TEMP_DIR });
}

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`Vow API listening on port ${port}`);
});

async function shutdown(signal) {
  console.log(`Received ${signal}; shutting down API`);
  server.close(async () => {
    if (pool) await pool.end();
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));