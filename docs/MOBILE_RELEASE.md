# Mobile release and API configuration

This runbook covers the Android and iOS native CI workflows. It does not deploy the API, provision DNS/TLS, sign store releases, or publish to Google Play / App Store.

## Required GitHub Actions variable

Create a repository Actions variable (not a secret) named `VOW_API_BASE_URL` with the **real public HTTPS origin of the Vow API**.

Examples of the accepted shape:

- `https://api.example.com`
- `https://vow.example.com`

The value must be an origin only: no username/password, path, query string, or fragment. Do not use localhost, an example hostname, an HTTP URL, or a placeholder. The workflows pass this variable to Vite as `VITE_API_BASE_URL` and fail before compiling if it is absent or invalid. The API must actually be deployed and reachable at that origin; satisfying the URL-format check alone does not prove service readiness.

The mobile build and virtual-device smoke workflows both require this variable for Android and iOS jobs.

## Optional app/universal links

Only after the HTTPS app-link host has been provisioned and its association files have been verified, set the repository Actions variable `VOW_APP_LINK_HOST` to that host (hostname only, without scheme or path). Leave it unset until then. Do not enter an unverified domain: a configured host can create links that users cannot resolve.

## Validate the deployed API before native builds

From a trusted machine with network access, check the deployment's health endpoints:

- `https://<api-origin>/api/health`
- `https://<api-origin>/api/ready`

Both must return the expected healthy response for the deployed revision. Confirm TLS certificate validity, database connectivity/readiness, and that the API's allowed mobile origins/CORS policy matches the shipped app. Do not treat a successful CI URL-format check as an API health check.

## What current CI artifacts mean

- **Android debug APK**: installable test artifact, not a Play Store release.
- **iOS Simulator app**: simulator-only build, not a signed device archive or App Store package.
- **Virtual-device smoke tests**: installation, launch, and selected native permission checks; not a full production acceptance test.

Store distribution additionally requires protected Android signing configuration and an Apple signing/provisioning setup. Keep keystores, passwords, certificates, provisioning profiles, API tokens, and service-account credentials in an approved secret manager / protected CI secrets. Never commit them or paste them into pull-request comments.

## Launch gates

Before enabling public production distribution:

1. Deploy the API behind verified HTTPS and confirm `/api/health` and `/api/ready`.
2. Configure `VOW_API_BASE_URL` in repository Actions variables and rerun native build and virtual-device workflows on the exact candidate commit.
3. Verify registration, email verification/recovery, authentication, profile and photo access, discovery, matches, chat delivery/persistence, reconnect/offline recovery, and account deletion against the deployed environment.
4. Provision and test database and private-media backups, off-host retention, alerting, and an isolated restore drill. See [OPERATIONS_BACKUPS.md](OPERATIONS_BACKUPS.md).
5. Complete privacy, security, accessibility, store listing, and signed release checks.
6. Keep payments disabled for this launch phase. Do not configure or activate Paddle checkout as part of the core-app release.

A green simulator build is necessary but is not sufficient evidence of production readiness. Keep the release PR in Draft until all applicable gates are verified.
