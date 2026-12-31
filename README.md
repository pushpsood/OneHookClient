# OneHook Client

React web application for the OneHook platform (`onehook.club`). Built with Vite, React 19 and
Tailwind CSS 4, and deployed with AWS CDK (S3 + CloudFront) through an AWS CodePipeline.

## Tech Stack

Versions are the ranges declared in `package.json`.

- **React 19** (`react`, `react-dom`): UI framework
- **Vite 6**: build tool and dev server
- **TypeScript 5.8**: `npm run lint` is `tsc --noEmit`
- **Tailwind CSS 4** (`@tailwindcss/vite`): utility-first styling
- **Zustand 5**: state management (`src/store/app-store.ts`)
- **Motion 12**: animations
- **Lucide React**: icons
- **React Router 7** (`react-router-dom`): client-side routing
- **AWS Amplify 6** (`aws-amplify`, `@aws-amplify/ui-react`, `@aws-amplify/ui-react-liveness`):
  Cognito auth, AppSync GraphQL client and Face Liveness UI
- **`onehook-api-client`**: Smithy-generated REST SDK for the OneHook backend, installed from the
  npm registry (`^2.44.0`, pinned in `package-lock.json`; see "Updating `onehook-api-client`")
- **`onehook-mr-onehook-client`**: Smithy-generated SDK for Mr OneHook product & connection chat and AI session persistence (`^3.0.0`)
- **`saha-equation-admin-portal-client`**: Smithy-generated SDK for admin portal feature gateways (moderation evidence and admissions) (`^2.3.0`)
- **`heic2any`** (`0.0.4`, exact): HEIC/HEIF to JPEG in the browser for Mr OneHook files, loaded on
  demand. Third-party licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- **Vitest 4**: testing (`fake-indexeddb` for the E2EE key-store tests; `jsdom` and
  `@testing-library/react` for the DOM tests that opt in with `// @vitest-environment jsdom`)
- **AWS CDK 2** (`aws-cdk-lib`, `aws-cdk`): site and pipeline infrastructure under `infra/`

## Prerequisites

- Node.js >= 20.0.0 and npm >= 10.0.0 (`package.json` `engines`). GitHub CI and CodeBuild run Node 22.

## Quick Start

```bash
# Install dependencies (also activates the telemetry pre-push hook, see "Telemetry contract")
npm install

# Start dev server (port 3000)
npm run dev

# Run tests
npm test

# Type-check
npm run lint

# Build for production (runs the telemetry contract gate first)
npm run build
```

### npm scripts

| Script | What it does |
|---|---|
| `dev` | `vite --port=3000 --mode development`; `predev` prints the telemetry contract banner |
| `build` / `build:prod` | `vite build --mode production`; the `prebuild*` hooks run the telemetry contract gate |
| `build:dev` | `vite build --mode development` (same gate) |
| `preview` | `vite preview` |
| `test` | `vitest run src/tests` |
| `test:unit` / `test:integration` | single files `src/tests/unit.test.ts` / `src/tests/integration.test.ts` |
| `test:watch` / `test:coverage` | Vitest watch / coverage over `src/tests` |
| `lint` | `tsc --noEmit` |
| `lint:fix` / `format` | type-check and/or Prettier write |
| `validate` | `npm run lint && npm test` |
| `telemetry:contract` | `node scripts/telemetry-contract.mjs` |
| `synth:prod` | `cdk synth --context env=prod` (site stacks) |
| `synth:pipeline` / `diff:pipeline` / `deploy:pipeline` | pipeline stack (`infra/pipeline/pipeline-app.ts`) |
| `cdk:deploy` / `deploy:prod` | build, then deploy the site stacks directly (break-glass only) |

`test:e2e` runs `playwright test`, but Playwright is not a dependency and there is no Playwright
config in the repository.

## Local Development Setup

The application defaults to the real Gamma backend through the public, checked-in configuration in
`src/config/deployment.config.ts`. No `.env` is required for normal development:

```bash
npm run dev
```

On `localhost` the REST SDK sends requests to the dev-server origin (`src/api/sdk-client.ts`), and
the Vite dev server proxies `/identity`, `/profile`, `/state`, `/matching`, `/chat` and `/signals` to
`https://api.gamma.onehook.club` (`src/config/dev-proxy.ts`, used by `vite.config.ts`).
`src/tests/dev-proxy.test.ts` fails when a Cognito or public route in the generated route manifest is
not covered. The proxy target is hard-coded, so
`VITE_API_BASE_URL` does not change where REST calls go on `localhost`. AppSync GraphQL, Cognito and
the Mr OneHook chatbot are called directly at their configured URLs. `vite.config.ts` also defines
proxy rules for a LocalStack backend under `/api/localstack/*` (and `/graphql` when a LocalStack
AppSync API named `OneHook-Chat-local-ChatApi` is found); the default configuration does not use them.

If you need to point your local browser at different real infrastructure, copy `.env.example` to the
git-ignored `.env` and set only the overrides you need. Local scaffolding remains each developer's
responsibility: there is no mock server, mock scenario, or fixture data in the runtime tree.

## Runtime Configuration

Public browser configuration is source-controlled in `src/config/deployment.config.ts`. The
production-site artifact and local development both select its `gamma` entry, which contains the
unified REST URL, AppSync GraphQL URL, Mr OneHook chatbot URL, Cognito public identifiers, Google
OAuth web client ID, admin-portal moderation base URL, feature defaults, timeout, and log level. Vite
bundles these values into browser JavaScript, so this file must never contain a secret.

No GitHub `VITE_*` variables or local `.env` are required. The production CodeBuild project sets
only non-secret variables: `VITE_APP_ENV=production`, the backend selector `VITE_BACKEND_STAGE=gamma`,
`CDK_DEFAULT_ACCOUNT`, `CDK_DEFAULT_REGION` and `SOURCE_COMMIT`. An unknown backend selector fails the
build. Developers may copy `.env.example` to ignored `.env` and override individual values for local
work. Explicit boolean, timeout, and log-level overrides are validated, while blank values use
source defaults. The unused `VITE_WS_URL` setting has been removed.

Overrides read by `src/utils/env.config.ts`:

| Variable | Default |
|---|---|
| `VITE_APP_ENV` | Vite `MODE`, then hostname detection |
| `VITE_BACKEND_STAGE` | `gamma` (the only entry) |
| `VITE_API_BASE_URL` | stage `apiBaseUrl`; empty in development |
| `VITE_GRAPHQL_URL`, `VITE_CHATBOT_URL`, `VITE_PORTAL_MODERATION_BASE_URL` | stage values |
| `VITE_COGNITO_REGION`, `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID`, `VITE_COGNITO_IDENTITY_POOL_ID`, `VITE_COGNITO_DOMAIN` | stage values |
| `VITE_COGNITO_ENDPOINT` | `https://cognito-idp.<region>.amazonaws.com` |
| `VITE_COGNITO_REDIRECT_SIGN_IN`, `VITE_COGNITO_REDIRECT_SIGN_OUT` | browser origin |
| `VITE_GOOGLE_CLIENT_ID` | stage value; must match the backend `GOOGLE_CLIENT_ID` |
| `VITE_ENABLE_ANALYTICS`, `VITE_ENABLE_DEBUG` | `false` |
| `VITE_API_TIMEOUT_MS` | `30000` |
| `VITE_LOG_LEVEL` | `error` |

Gamma Cognito is in `ap-south-1`. Its IDP endpoint is derived from that region. User Pool, app-client
and Identity Pool IDs are public routing identifiers rather than credentials. Redirects default to
the browser origin, but Amplify Hosted UI OAuth is enabled only when domain, sign-in redirect, and
sign-out redirect are all non-empty; direct Cognito authentication remains available without it.
The Gamma entry has an empty `cognitoDomain`, so Hosted UI OAuth is currently off.

When the production backend has been deployed and validated, add a source-controlled `prod` entry,
then change only the production build's `VITE_BACKEND_STAGE` selector. Do not switch production URLs
independently in pipeline settings.

### Discover timing

Settings → Privacy → **Share matching load times** is off by default for this browser. Set `VITE_MATCHING_TIMING=false` to disable timing in the build. A general analytics opt-out also blocks it. With consent, Discover, Search, Likes and Best Fit can report load results and timings. Likes loads up to four profiles concurrently and renders usable rows without waiting for every response. Profile and photo times are separate. Only successful cards enter the visible-time percentiles. More pages are tracked separately. The sample excludes identities, photos, counts, filters and search text.

## Application Overview

### Routes

Defined in `src/App.tsx`.

| Path | Page | Guard |
|---|---|---|
| `/` | Landing | public |
| `/messenger`, `/science`, `/pricing`, `/careers`, `/contact`, `/privacy`, `/terms` | marketing and legal pages | public |
| `/login` | sign in; also the suspended / banned screen (`AccountRestricted`) | signed-out only (`GuestOnlyRoute`) |
| `/redeem` | invite redemption; shows the "sign up in the app" notice because web sign-up is off | signed-out only |
| `/auth/setup` | post-sign-in email verification and passkey setup (`AuthSetupWizard`) | signed in |
| `/onboarding` | profile onboarding (`OnboardingWizard`) | signed in, still `ONBOARDING`, and registration prerequisites met |
| `/app` | the member app (`src/app/AppContent.tsx`) | signed in and past onboarding (`OnboardedRoute`, fails closed) |
| `*` | not-found page | public |

Inside `/app` the tabs depend on the matching mode (`src/lib/app-mode.ts`). With matching on:
Discover, Likes, Chat, Profile and Settings. A chat-only member gets the Matching intro (unless hidden
in Settings), Chat, Profile and Settings, and nothing that calls `/matching/*` is mounted.

### Turning on matching

Setup sends the member’s gender choices and omits age and distance. Profile supplies ages 18–99 within 50 km for a new draft and preserves any earlier custom limits. Matching stores these preferences before READY, even if the app closes immediately after activation. Discover and Likes never write setup defaults. The preferences editor loads the saved values and supports ages 18–120 and a distance slider from 1 to 100 km on MUST or 1 to 500 km on paid plans. An incomplete or failed read cannot overwrite saved choices.

State ON completes setup. No readiness loop runs in the profile builder or Settings. When Discover or Likes becomes visible, the app checks `GET /matching/activation` for that signed-in member and generation. PREPARING shows a setup message before any capacity prompt and permits two sequential retries at about 2 and 5 seconds after opening. After that, **Check again** makes one check without repeating enable. Leaving the screen, hiding the document or switching accounts cancels the wait.

READY permits discovery subject to entitlement and capacity. PAUSED confirms setup while keeping the deck closed. Errors, obsolete generations and inconsistent responses leave the deck closed. The member can return to chats at any time.

### Username hook requests

The sent receipt shows only the last username and the date. The app reads the current receipt before sending. Replacing it requires confirming both handles and sending the reviewed request ID. A conflict triggers another read and review. There is a limit of 20 sends per UTC day. Incoming pages retain their own chat profile passes and follow the opaque cursor in the same order.

The v3 `onehook-api-client` handles replacement IDs, incoming pagination, owner edit tokens and matching commands. Run `npx vitest run src/tests/hook-request-wire.test.ts` to check the hook request transport with the locked SDK.

For normal verification use `npm ci`, `npm run lint`, `npm test` and `npm run build`. To check a locally generated replacement SDK, build `packages/api-models` in the adjacent OneHookBackend checkout and run `node scripts/use-local-matching-sdk.mjs` from a standalone OneHookClient checkout. Run `npm ci` to restore the locked SDK.

### Best fit in Likes and commitment

[Matching controls](src/features/matching/controls.ts) checks the authenticated member’s server state. With the rollout enabled, a deliberate visit to Discover or Likes records activity. A background refresh or initial app load never records a visit. The earlier [BestFitControls](src/features/discovery/BestFitControls.tsx) opt-in stays available for legacy servers.

- Discover on the web requires Infinity. [Best fit](src/features/discovery/LikesYouView.tsx) orders eligible unanswered likes using saved preferences. The editor sends the current preference version and refreshes after a conflict.
- An active connection, outgoing unarchive reservation or manual pause blocks Discover and Likes. Hook requests remain accessible. An explicit switch sends the expected current connection and the chosen action in one request.
- A new match from likes has 48 hours to commit. The chat reports OPEN only when visible. A commitment change immediately refreshes controls. Ordinary request acceptance and restored chats have no timer.
- Pause preserves matching data and active timers. Turning matching off erases matching data. Neither action ends an existing chat.

In an active Discovery chat under 30 days old, [contact info](src/features/chat/ChatContactInfoModal.tsx) lets either member privately answer “Would you choose to keep talking?” They can update their own answer. Keep the answer out of telemetry. It has no effect on the conversation or rank. See [storage and reporting](https://github.com/pushpsood/OneHookBackend/blob/main/packages/matching/README.md#outcome-measurement).

The Science FAQ distinguishes a two-way exchange within 72 hours from compatibility. The optional Best fit study uses both people's research consent, supported score ranges and a later group of independent pairs. No client change activates a model. The server preserves the original score range and evaluates eligibility first. The web app sends no new fields. Run `npx vitest run src/tests/science-story.test.tsx` when changing this explanation.

[Science](https://onehook.club/science#best-fit) uses fictional profiles to explain the two-way calculation and show how a required goal changes eligibility. [Privacy](https://onehook.club/privacy#matching) describes the controls. Run `npx vitest run src/tests/best-fit.test.tsx` and check both routes with `npm run dev`. The [Gamma API check](https://github.com/pushpsood/OneHookBackend/blob/main/packages/matching/README.md#gamma-verification) and [proposed ranking experiments](https://github.com/pushpsood/OneHookBackend/blob/main/docs/onehook-science-experiments.md) cover different questions about functionality and outcomes.

### Backend interfaces

- **Every OneHook API call goes through the `onehook-api-client` package; nothing builds a URL or a
  request by hand.** `npm test` fails otherwise (`src/tests/api-route-contract.test.ts`): a raw
  `fetch`/XHR to a OneHook API fails whatever its path, and each SDK call must be an operation of the
  service its client serves (checked against each owner's route manifest: the synced backend one, and
  `onehook-mr-onehook-client/manifest` / `saha-equation-admin-portal-client/manifest`). The only raw requests
  are to presigned S3 URLs an API returned, each listed with a reason. A missing operation is added to
  its owner's Smithy model and published, never written in the client.
- **REST**: the generated `OneHook` client in `src/api/sdk-client.ts` against the single REST domain,
  with the Cognito ID token (falling back to the access token) as a Bearer header. SigV4 signing is
  removed. Service wrappers live in `src/api/`; `callSdk` turns SDK errors into the shared `ApiError`.
- **AppSync GraphQL**: chat messages, voice/video call signalling and in-app notifications use the
  Amplify GraphQL client with `userPool` auth (`src/api/chat.ts`, `src/api/calls.ts`,
  `src/api/notifications.ts`).
- **Mr OneHook chatbot**: `mrOneHookClient` from `onehook-mr-onehook-client` (published by
  OneHookUXEnhancement) at `chatbotUrl` (see [Mr OneHook member chat](#mr-onehook-member-chat)), in
  `src/api/external-sdk-clients.ts`.
- **Admin portal moderation gateway**: report evidence (see "Report evidence" below) presign/complete through
  `saha-equation-admin-portal-client` (published by OneHookAdminPortal for every tenant).
  `createModerationEvidenceClient` binds OneHook's tenant (`{service, stage}` from
  `portalModerationBaseUrl`) and sends the member ID token (`src/features/moderation/report/`).
- **Cognito Identity Pool**: temporary credentials for Rekognition Face Liveness streaming
  (`src/api/liveness.ts`, `src/components/profile/LivenessVerification.tsx`).

### Updating `onehook-api-client`

OneHookBackend owns the SDK and publishes it to npm; this repository only installs it. To take a new
version, run `npm install onehook-api-client@<version>` (the lockfile should change only that
package), then `npm run lint` and `npm test`. `api-route-contract.test.ts` checks every SDK call
against the synced route manifest, so take a new SDK together with the manifest sync below when it
adds routes.

GitHub Actions is not running, so the backend's `publish.yml` workflow does not release the SDK at
the moment. Releases are made by hand in OneHookBackend: a `chore(release): onehook-api-client@<version>`
commit, then `npm run publish-sdk` in `packages/api-models` (steps in OneHookBackend README
"Publishing the SDK"). Check `npm view onehook-api-client version` before bumping here.

### Synced generated files

Two files under `src/lib/analytics/generated/` are written by OneHookBackend and must not be edited
by hand:

| File | Source in OneHookBackend | Re-sync (run in OneHookBackend) |
|---|---|---|
| `apiManifest.ts` (every backend HTTP operation) | `packages/api-models/model/smithy/*.smithy` | `npm --prefix packages/api-models run build && npm run api:sync` |
| `telemetryCatalog.ts` (and the root `TELEMETRY_CONTRACT.txt`) | `packages/telemetry/src/catalog.ts` | `npm run telemetry:generate && npm run telemetry:sync` |

Both scripts write to the sibling checkout `../OneHookClient`. To write into a worktree instead, set
`API_MANIFEST_SYNC_WEB` / `TELEMETRY_SYNC_WEB` to the target file's path (`TELEMETRY_CONTRACT.txt`
always goes to the sibling checkout). `npm run api:check-sync` and `npm run telemetry:check-sync`
in OneHookBackend report a stale copy. Commit the synced files with the SDK bump they belong to.

## Authentication and Sessions

`src/lib/cognito-auth.ts` configures Amplify and wraps every sign-in method:

- **Phone or email one-time code**: Cognito custom auth (`CUSTOM_WITHOUT_SRP`) with
  `clientMetadata.authStrategy` set to `email` or `phone`. The first challenge (`CHOOSE_DELIVERY`)
  is answered with `{"send":"email"|"phone"}`, which sends the code; the code is then answered with
  `confirmSignIn`.
- **Password**: `USER_PASSWORD_AUTH`. Phone, email or username (`preferred_username`
  alias) can sign in with a password; a username has no code flow. No USER_AUTH first-factor probe
  of a typed identifier (it showed whether an account exists); passkeys only for "Use a Passkey" or
  a remembered account.
- **Set or reset a password**: Cognito `resetPassword` / `confirmResetPassword`.
- **Google**: Google Identity Services returns an ID token in-page, `POST /identity/auth/social`
  returns the linked account's Cognito username (`signInUsername`), then the first Cognito
  custom-auth challenge is answered with `{"provider":"google","token":…}`. No Hosted UI is involved.
- **Apple**: the same, with Sign in with Apple JS in a popup (`src/lib/apple-identity.ts`). Needs a
  registered Services ID (`appleServicesId`); see docs/LOGIN_SETUP.md.
- **Passkeys**: registered with `associateWebAuthnCredential` from `/auth/setup` or the profile
  account settings (`AccountSettingsCard`).

**Sign-up is app-only.** `WEB_SIGNUP_ENABLED` is `false` in `src/config/signup.config.ts`: the first
device must put the account history key into platform escrow (iCloud Keychain or Android Block
Store), which the web cannot do. `/onboarding` verifies this with `useRegistrationPrerequisites`
(an `ESCROW` wrap is required; a passkey PRF wrap is recommended) and otherwise shows
`FinishSetupInAppNotice`. `RedeemInvite.tsx` keeps the native invite flow behind the flag; there a
409 `REGISTRATION_IN_PROGRESS` (a simultaneous registration of the number won) reads "This number is
already being registered. Sign in instead." with a "Sign in" action (`src/lib/registration-code.ts`).

**Chat profile edits during onboarding.** The wizard reads the signed-in owner’s `GET /profile` before saving. A missing profile can be created. For a saved profile it sends only changed fields with the current `chat.editToken`. The name shown comes from Profile, including an approved replacement assigned by moderation. Returning to the form or hitting an edit conflict reloads the owner’s details. A conflict requires another explicit save. Moderation fields are read-only.

**Adults only.** Every date-of-birth input's `max` is today in UTC minus 18 years
(`latestAllowedDob` in `src/utils/dob.ts`; on 29 February that is 28 February 18 years back), as on
iOS and Android. An under-18 date the member confirms is still sent at once, so the account is
cancelled on the server too: `PUT /profile/chat` answers 400 `AGE_REQUIREMENT_NOT_MET` and the
backend deletes the account. The wizard then forgets the account
like Delete account does, signs out and shows "OneHook is for adults (18+) only. Your sign-up was
cancelled and nothing was kept." on `/login` (`src/lib/under-age.ts`). Nothing is kept on the
browser; older lock keys (`onehook.onboarding.ageBlocked.<sub>`) are removed.

**Suspended or banned.** `src/components/auth/AccountRestricted.tsx`, shown on `/login`, explains a
suspension (with its end date) or a ban and offers an appeal (10 to 1000 characters) and "Delete my
data" (`GetAppealStatus`, `SubmitAppeal`, `RequestDeletionWhileRestricted` in `src/api/appeals.ts`).
It is reached from the sign-in refusal (`ACCOUNT_BANNED` / `ACCOUNT_SUSPENDED:<until>` with
`;ticket=<t>`), the RegisterPhone 403, and mid-session refusals: a member REST route's 403 with
`signOut: true`, AppSync `errorInfo.reason`, or the `ACCOUNT_RESTRICTED` notification. Those sign
out keeping the message keys and show the screen without a ticket, which offers to verify the number
again. The account or ban-ledger texts come from `subjectKind` (`USER` | `LEDGER`); the appeal ticket
is opaque and never decoded (`src/tests/appeal-ticket-opaque.test.tsx`). Rules:
`src/lib/account-restricted.ts`.

**Sign-out** (`CognitoAuthService.logout`) first secures and removes this browser's history key (see
below), resets the shared encryption state, then calls Amplify `signOut`. The "sign out to set a
password" action in `src/components/profile/SetPasswordCard.tsx` calls the full store `logout()`, so
the next account signed in from that tab does not inherit the previous member's profile, state or
view passes. Every sign-out also signs out the browser's other tabs (`src/lib/sign-out-sync.ts`), and
a deleted account leaves nothing behind on the browser (`clearDeletedAccountLocalData`, see
docs/LOGIN_SETUP.md#sign-out). A skewed local clock never signs anyone out: only a session Cognito
still refuses after one refresh counts as ended (`CognitoAuthService.checkSession`). A browser signed
out from another device (the `SIGNED_OUT` notification naming its device, a Chat REST 401
or AppSync `errorInfo.reason` `SIGNED_OUT`) signs out like the member's own sign-out, keeps its device key, and
`/login` says "You were signed out from another device." (`src/lib/session-ended.ts`). AppSync
`DEVICE_REVOKED` takes the removed-device path instead (keys deleted).

**Error text** comes from `errorMessage(err, fallback)` (`src/lib/api-errors.ts`), never from
`err.message`: the SDK leaves `message` as "UnknownError". `src/tests/error-message-guard.test.ts`
fails on a new raw `.message` use.

## End-to-End Encrypted Chat (web)

Implemented in `src/lib/chat-encryption.ts` (wire format in `src/lib/chat-wire-v2.ts`). Wire v1 has
been removed; a v1 envelope fails with an "old encryption format" error.

- Each browser has a non-extractable P-256 ECDH device key stored in IndexedDB (`onehook-e2ee`,
  store `identity-keys`) and registered with `POST /chat/devices`. A message is encrypted once with
  AES-256-GCM (AAD bound to the `matchId`) and its content key is wrapped for every registered device
  of both members plus each member's account-history key.
- **One device per login.** All `ChatEncryptionManager` instances for a user share one identity load
  per page, and identity creation runs under a Web Lock (`onehook-e2ee-identity:<userId>`), so
  concurrent components and tabs no longer each register a device.
- **History unlock ladder** (`src/hooks/use-history-unlock.ts`): a device wrap sealed to this device
  (silent), then a passkey PRF wrap (biometric prompt, only when one exists and PRF is supported).
  QR transfer between devices (`KeyRecoveryResponder`, `HistoryRecoveryModal`, `QrCameraScanner`)
  is the manual fallback. Platform escrow is written only by the native apps.
- **Sign-out key hygiene** (`secureHistoryKeyForSignOut`): confirms or publishes a device wrap for
  this browser, then deletes the history private key (CryptoKey and PKCS#8 bytes) from IndexedDB.
  If the wrap cannot be confirmed the key is kept, because it may be the only copy. When the server
  cannot be asked at all (offline, or the sign-in already ended, as after `SIGNED_OUT`), the key is
  dropped only if `deviceWrapConfirmedEpoch` on the stored identity equals the held key's epoch, that
  is, this browser last saw its own DEVICE wrap for that epoch. The step is
  bounded to 4 seconds and never throws. The device key stays, so the next sign-in re-opens history
  silently. Covered by `src/tests/sign-out-key-hygiene.test.ts`.
- **Device actions** (Settings and the account recovery dialog, `DeviceManagementCard`; OneHookBackend
  `docs/history-restore-plan.md` §5.13). Each is confirmed first and reports its result:
  - per other device, **Sign out** (`SignOutDevice`; it keeps its keys and stays listed) and
    **Remove** (`RevokeDevice`, `DELETE /chat/devices/{deviceId}`; its keys are deleted);
  - **Sign out of all other devices** (`SignOutOtherSessions`, `SignOutOthersCard`): the toast counts
    `signedOutDevices` ("Signed out of N other devices."), or `revoked` from an older backend;
  - **Remove all other devices** (`RemoveOtherDevices`): a 409 `ONLY_HISTORY_HOLDERS` (the other
    devices hold the only copies of the history) shows a warning with Set up recovery / Remove anyway /
    Cancel; Remove anyway retries with `acknowledgeHistoryLoss: true`.

  This browser itself uses the normal sign-out. Calls are in `src/api/chat.ts`, `src/api/sessions.ts`
  and `src/api/devices.ts`; tests in `src/tests/device-actions.test.tsx`.
- **Structured messages (0x03 frame format)**: End-to-end encrypted rich payloads encapsulated in
  structured frames (`src/lib/chat-structured.ts`, rendered by `StructuredMessageBubble.tsx`):
  - **Location sharing**: Send current location once, or broadcast live location for 15 minutes, 1 hour,
    or 8 hours (`src/components/chat/LocationShareSheet.tsx`, `src/lib/live-location-sharing.ts`,
    `src/lib/browser-location.ts`). Includes interactive leaflet/tile map previews, real-time beacon
    updates to AppSync GraphQL, unload keepalive beacon (`fetch` keepalive on tab close), and external
    links to Apple Maps or Google Maps with turn-by-turn directions.
  - **Contact card sharing**: Send and receive contact cards (`src/components/chat/ContactShareSheet.tsx`,
    `src/lib/contact-share.ts`) containing display names, phone numbers, email addresses, and postal
    addresses. Receivers can inspect contacts, download generated `.vcf` vCard files locally, or initiate
    direct calls/emails.
- **Voice/video calls**:
  - WebRTC SDP and ICE signaling payloads are sealed with the same v2 envelope, to the peer's devices
    only (`src/lib/call-signal.ts`).
  - Video calls display the local camera preview from call start in a Picture-in-Picture window that
    swaps with the large remote window on tap, snaps to any corner (clearing in-call controls), with
    translucent controls that auto-hide on inactivity.
- There is no forward secrecy and no safety-number verification of peer keys; history recovery shows
  a 6-digit code to compare across devices.
- **Message franking** (OneHookBackend `docs/message-franking.md`; `src/lib/message-franking.ts`). Every
  chat message is sent with a `commitment`: `frankingKey = HKDF-SHA256(contentKey, salt = empty,
  info = "onehook/franking/v1")` and `commitment = HMAC-SHA256(frankingKey, label 0x00 matchId 0x00
  senderId 0x00 plaintext)` over the exact UTF-8 bytes that were sealed, frame byte included.
  `ChatEncryptionManager.sealMessage` seals with `sealV2` (which returns the per-message content key)
  and computes it; `ChatMessagingApi.sendMessage` requires it, and every `Message` selection
  (`getMessages`, `sendMessage`, `onNewMessage`) includes `commitment`. New attachment envelopes carry
  `sha256` (unpadded base64url SHA-256 of the plaintext file bytes). On receipt,
  `openInboundMessage` (`src/lib/chat-inbound.ts`, used by the history load, the subscription and the
  report evidence loader) opens the envelope with `openV2` to its exact bytes and content key,
  recomputes the commitment with the message's real `senderId` and the `matchId`, and compares it in
  constant time. On a match the message is `verifiable` and keeps `franking` (the exact bytes and the
  franking key) next to its decrypted text in the hook's in-memory message store (the web keeps no
  messages on disk; a reload opens them again). The displayed text is decoded separately, so
  `TextDecoder`'s BOM stripping never touches the bytes. A missing or different commitment (a message
  sent before franking) displays normally but can't be verified. Verifiable messages are certified by
  the Chat service for Mr OneHook and report evidence (`CertifyMessages` through the generated SDK,
  `src/lib/message-certify.ts`: proofs `{messageId, timestamp, plaintext (base64), frankingKey
  (base64url)}`, chunks of 50, a `PROOF_INVALID` drops that message and retries once,
  `RESTRICTED_BY_PARTNER` and `NOT_A_PARTICIPANT` stop). The shared vectors
  (`onehook-api-client/fixtures/message-franking-vectors.json`: 16 `commitments` cases and
  `liveRenderings`) and a storage round trip of every case through the real seal, open, store, reload
  and proof path are in `src/tests/message-franking.test.ts`.
- **Live-location updates are franked too** (§6a; `src/lib/live-location-franking.ts`). Each update is
  sealed with its own content key by `sealPayload` (`ChatEncryptionManager.sealMessage`), which also
  computes its `commitment` over the exact `0x03` bytes with this member as the publisher;
  `publishLiveLocation(matchId, sessionId, ciphertext, commitment, expiresAt)` sends it, and every
  `LiveLocationUpdate` selection (publish, stop, `getLiveLocations`, `onLiveLocation`) has all eight
  fields, `commitment` included (`src/api/live-location.ts`). Receivers open each row with
  `openLiveUpdate` (the row's `userId` and `commitment`, `openInboundMessage`), and the share's state
  (`src/lib/live-location.ts`, `LiveSessionState.certified`) keeps the latest VERIFIED update's exact
  bytes and franking key; a newer row that does not verify moves the pin but keeps that one, and the end
  of the share drops it. While the share runs, a `live_location` message's proof carries `liveUpdate`
  `{plaintext (base64), frankingKey (base64url)}` (`certifiedLiveUpdates`); a `PROOF_INVALID` with
  `reason: LIVE_UPDATE` retries that proof once without it (the start point is certified). The Ask
  confirmation, the server-requested context review and the report preview show the position that will
  be certified; Copy keeps the newest pin.

## Mr OneHook member chat

The signed-in chat surface uses `POST ${chatbotUrl}/api/member/product-connection-chat` with the
Cognito **ID token** (the member route verifies `aud` and reads the member's `roles`/tier from claims
the access token does not carry). Gamma uses `https://chatbot.gamma.onehook.club` on Azure Container Apps.
Members can use personal chat or select one active match. Match
messages remain end-to-end encrypted and are searched only after local decryption; when the service
returns `needsMoreContext` with a `contextRequest`, the browser selects bounded readable, verifiable
messages (`src/lib/mr-onehook-excerpts.ts`, after the partner's Mr OneHook restriction), shows them in
the review panel as their `T(m)`, and only after confirmation has the Chat service certify them
(`CertifyMessages`, purpose `mr_onehook`). Match messages reach Mr OneHook only as those certificates
(`ephemeralMessageContext.certificates`); Mr OneHook verifies them and builds the excerpts itself, so the
app cannot forge a message or its sender. Chat enforces the partner's "don't share my messages with
Mr OneHook" setting: a 403 `RESTRICTED_BY_PARTNER` offers to go on with only the member's own messages
(or not to share). A certificate Mr OneHook refuses (403 `MESSAGE_CERTIFICATE_INVALID`, e.g. expired
after 15 minutes) is certified again once, then the chat shows an error. Nothing of the messages is
persisted in the local Mr OneHook transcript.

**Plans.** Mr OneHook has two plans, separate from the membership tiers: Free (Must and Super: 10
messages per UTC day, 1 saved chat, no files) and Pro (a Mr OneHook Pro subscription, or a membership
tier that includes it, the top tier: unlimited messages, 3 saved chats, files). The client reads the
plan from `GET .../api/member/mr-onehook-pro` (`src/store/mr-onehook-pro-store.ts`) and from `plan` in
every reply; a 404 `ENDPOINT_NOT_FOUND` there means Pro is off and every Pro entry point hides.

**Saved chats.** Every member keeps the transcript in `localStorage` per user and scope and requests
server-side persistence (`GET`/`DELETE .../sessions[/:id]`), while the server remains authoritative. At
the plan's cap a new chat replaces the least recently active one on the server; the reply lists it in
`evictedSessionIds`, its tab goes and a short notice says "Your oldest chat was replaced". A 409
`CHAT_SESSION_LIMIT_REACHED` is only a race and is retried once. Stale, expired, denied, or unavailable
sessions are forgotten and the same question is retried without persistence.

**Mr OneHook Pro screen** (`src/components/chat/MrOneHookProSheet.tsx`, opened from the Mr OneHook chat
and Settings): offers and purchase (a fresh UUID `Idempotency-Key` per tap; 503
`PAYMENTS_NOT_CONFIGURED` shows "Coming soon"), the subscription (period end, next charge, auto-renew,
paused for the membership, refunds), "Keep Mr OneHook Pro after <date>" while State's
`membershipEndsAt` is set, a kept plan (`SCHEDULED`, withdrawable), "Activating your membership" while
State's `pendingSubscriptionTier` is set (State is polled briefly), notices and the file allowance. The
screen copy is derived purely in `src/lib/mr-onehook-pro.ts`.

**Files (Pro).** The signed-in chat's paperclip takes up to 3 files of at most 5 MB each (checked before
upload). Each file is uploaded with `UploadChatAttachment`, polled with `GetChatAttachment` (every 1.5 s,
all files sharing one gate that keeps within its 60-per-minute budget) until `READY`/`FAILED`, then sent
as `attachmentIds` (`src/lib/mr-onehook-attachments.ts`). Free members can select files, but the send
button reads "Get Mr OneHook Pro". 429 `ATTACHMENT_PROCESSING_UNAVAILABLE` reads "Files can't be
processed right now because of heavy usage. You can keep chatting." Files of a saved turn show as
chips; uploaded ones open through `GetChatAttachmentContent`, match-chat ones are labelled "From your
chat". Once every file is `READY`, Send works without text: the turn is sent as `message: ""` with
`attachmentIds`, and the server saves it as "Please look at the attached files." (shown the same way
right away). A HEIC/HEIF photo (by type or `.heic`/`.heif` name) picked in the composer is converted to
JPEG in the browser with `heic2any` before the 5 MB check and the upload (`src/lib/heic-to-jpeg.ts`;
a file from a match chat is never converted, see below);
the library is loaded only on demand with `import('heic2any')`, so it is a separate chunk outside the
main bundle, and if it fails to load or convert the original file is uploaded unchanged. heic2any (MIT)
bundles libheif (LGPL-3.0); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

**Ask Mr OneHook about messages and files.** In a match chat, "Ask Mr OneHook about messages and files"
(just "about messages" while Pro is off in the environment) opens a select mode, as on iOS. Every
readable message kind can be selected (text, photos, videos, voice notes, files, locations, live
locations, contacts) as its `T(m)` (`src/lib/chat-message-text.ts`; a live location at the newest
position Chat can certify: the share's latest verified update while it runs, sent as the proof's
`liveUpdate`, else its start point); never a locked or "[Unable to decrypt]" message, a failed or
sending one, or a call event. Only verifiable messages (message franking) can be selected: any other
readable message is listed and refused with "This message can't be verified". The partner's Mr OneHook
restriction leaves their messages out (`PartnerRestrictionGate.shareableWithMrOneHook`). The bar
enforces the excerpt limits (30 messages, 12,000 characters; a message over 4,000 characters is
shortened). "Ask Mr OneHook" then shows exactly what will be shared (each `T(m)` with who sent it and
when, and each file) and nothing leaves the device until the member taps "Share & ask"; "Don't share"
sends nothing. On confirming, the Chat service certifies the messages (`purpose: mr_onehook`); a
`PROOF_INVALID` drops that message, and a 403 `RESTRICTED_BY_PARTNER` opens "Share only your messages?"
("Share only mine" / "Cancel", `chat.mr_onehook_context_share` submit / dismiss). With Pro, each file is
decrypted on the device (`AttachmentObjectUrlCache.resolveBlob`) and its ORIGINAL bytes are uploaded
(no HEIC to JPEG) with only `X-Attachment-Match-Id` and `X-Attachment-Message-Id` (no certificate in a
header; nothing is certified at upload time). That match's Mr OneHook chat then opens with the messages
shown above the composer; they go with the next question as `ephemeralMessageContext` (`certificates`,
`historyTruncated: true`, `userConfirmed: true`), the files as `attachmentIds`. The same turn binds each
match-chat file: every file whose message the context certificates do not already hold is certified
when the turn is sent and goes in `attachmentCertificates` (at most 3; `useMrOneHookChat`'s
`certifyContext`). Mr OneHook checks the bytes against the certified `attachment.sha256`; a 403
`MESSAGE_CERTIFICATE_INVALID` certifies again once, and 400 `ATTACHMENT_HASH_MISMATCH` or a second
refusal reads "This file couldn't be uploaded." With files selected on the Free plan the button
reads "Get Mr OneHook Pro". The browser cannot read a match's `messageHistoryAllowed` ahead of a request,
so an archived match, or a match for which the server answered 403 `MESSAGE_CONTEXT_NOT_ALLOWED` (remembered
for the page), offers no message selection and says why; files can still be selected. Rules:
`src/lib/mr-onehook-ask.ts`.

The public landing widget (`src/components/Chatbot/ChatbotWidget.tsx`, shown on `/`, `/pricing` and
`/science`) remains separate on `POST ${chatbotUrl}/api/public/product-chat` without an authorization
header.

**Availability.** There is no group or permission gate; every member can chat. The client
classifies terminal availability with `classifyMemberChatAvailability`
(`src/lib/mr-onehook-contract.ts`): `LIMIT_REACHED` (402 `MESSAGE_LIMIT_REACHED`), `NOT_AUTHENTICATED`
(401 `AUTH_REQUIRED`/`INVALID_ACCESS_TOKEN`) and `NOT_CONFIGURED` (404 `ENDPOINT_NOT_FOUND`/503
`CONTEXT_NOT_CONFIGURED`). The structured error code wins; the HTTP status (402, 401 or 404) is used
only when no code is present. The UI shows a clear message and disables the composer rather than
showing a retryable error. A recognised-but-unrelated code (e.g. a session or per-request validation
code, including any 403) is handled on its own path and never gates the feature.

### Profile recommendations in personal chat

Ask “Find me someone who likes music” with no match selected. The web client sends a normal
personal text turn. The MACRS 2.0 planner decides whether to ask a question, continue the
conversation or request profiles from Matching. Only the backend searches for candidates.

- [SuggestedProfiles](src/features/chat/SuggestedProfiles.tsx) renders up to five live
  `nextStep.kind = "matches"` cards with a reason and an optional preference difference.
  Keep the text reply visible even if the server returns no cards.
- A thumbnail can load with the viewer-bound pass. Selecting a card fetches the matching
  profile and opens the existing `DiscoveryCard` in a read-only, scrollable dialog over chat.
  Closing it returns to the same thread. **Skip** records feedback without a swipe.
- The [member queue](src/lib/recommendation-outbox.ts) saves an opaque receipt, action, member
  and timestamp in local storage. Opening a profile records `open`, viewing it for ten seconds
  records `dwell`, and **Skip** records `skip`. It sends batches of up to 15 immediately to
  `POST /api/member/product-connection-chat/recommendation-events`. Only the same login can
  retry after a reload. Disabled storage limits retries to the current page. Entries expire
  after ten minutes and the server checks receipt age independently. A copy on the next
  personal text turn cannot double count the reaction. Reply ratings are separate.

**Gamma check.** Use a disposable member with matching enabled and an eligible candidate.
Open a card, scroll, close it, skip a card and ask “Show just one”. Verify that the browser
never navigates to Discover, calls the deck or internal search routes, or writes preferences.
Profile and thumbnail reads are expected. After the five-minute step expires, request fresh
suggestions. Reloading a saved chat must never restore actionable cards.

## Report evidence

The report flow (`src/features/moderation/report/`) can attach the chat, never pre-ticked. The evidence
is the Chat service's message certificates, not text the app wrote (OneHookBackend
`docs/message-franking.md` §8, OneHookAdminPortal `features/moderation/README.md`):

1. `window-selection.ts` picks the newest 200 verifiable messages of the last 30 days
   (`T(m)`; a live location at its latest verified update while the share runs, sent as the proof's
   `liveUpdate` (`withLiveUpdates`), else at its start point); the preview says when some can't be
   verified.
2. `submit.ts` certifies them with `CertifyMessages` (`purpose: report`, chunks of 50) BEFORE it files
   the report (`ReportMember`): with "Also block" the report releases the match and Chat then deletes
   its messages, after which they cannot be certified. A certification failure never stops the report;
   the upload certifies once more.
3. Once the report is filed and the server allows evidence, `evidence-bundle.ts` builds the canonical
   bundle version 2 `{"v":2,"reportId","conversationId","window","certificates":[JWS…]}` (byte for byte
   the portal's golden fixtures, read from the installed `saha-equation-admin-portal-client` in
   `src/tests/report-evidence-bundle.test.ts`), presigns with `messageCount` = the certified items, PUTs
   the exact bytes and completes with exactly the certified `messageIds` and their earliest / latest
   `sentAt`. A 400 `EVIDENCE_CERTIFICATE_INVALID` certifies again once and uploads a new bundle; a 503
   `EVIDENCE_CERTIFICATE_KEYS_UNAVAILABLE` (retryable) retries the complete like
   `EVIDENCE_FINALIZE_RETRY`; Chat's `NOT_A_PARTICIPANT` is final (no Retry).

## Telemetry Contract

`TELEMETRY_CONTRACT.txt` (synced from OneHookBackend, catalog version `1.49.0`) is a hard rule: every
user interaction emits one `ui_interaction` with a backend-generated `UiElement` id via `trackProps` /
`trackUi` (`src/lib/analytics/`). The generated catalog `src/lib/analytics/generated/telemetryCatalog.ts`
must not be edited by hand; re-sync it as described in "Synced generated files". It covers chat
reactions, message multi-select for Mr OneHook, structured location sharing (current and live
duration options), contact cards, device actions and the `ACCOUNT_RESTRICTED` screen.

`scripts/telemetry-contract.mjs` prints the contract, checks the catalog's sha256 integrity stamp,
and runs the `telemetry-coverage`, `telemetry-guard`, `telemetry-sdk` and `telemetry-standard`
tests. Local builds (`prebuild*`), GitHub pull requests and `.githooks/pre-push` use the
standalone telemetry check. AWS `Verify` uses `--full-suite` to include those four files in
the main test run. The hook installer in `scripts/install-git-hooks.mjs` configures
`core.hooksPath=.githooks` on install and local builds.

Events are batched to `POST /signals` with the caller's Cognito JWT. Emission is gated by
`enableAnalytics` and the user's stored consent; the Gamma entry sets `enableAnalytics: false`, so the
current artifact sends nothing until that flag is turned on.

## Engineering Policy: No Test Code in Production (strict)

**Test, mock, and local-development code must never reach a production artifact, and must not be
committed to this repository.** This is a hard requirement, not a preference.

What this forbids:

| Forbidden | Why |
|---|---|
| Mock servers, mock scenarios, fixture data in the shipped tree | They become an alternate, untested code path that can activate in prod via a stray env var |
| `if (useMockApi) { ... }` style branches inside `src/` | The fake path ships in the bundle; one misconfigured variable silently serves fake data |
| Stub/fallback modules substituted at build time | A failed SDK/codegen step then produces a build that *looks* healthy but isn't |
| `import.meta.env.DEV` short-circuits that fake success | Especially dangerous in auth: swallowing a Cognito error and returning "signed in" hides real failures |
| Committing personal `.env` wiring | Local setup is per-developer; committed copies drift and leak environment details |

What this requires instead:

- **Fail loudly.** Missing prerequisites (e.g. the generated SDK) must break the build with an
  actionable message, never degrade to a stub.
- **Real backends for real behaviour.** Develop against a deployed environment; keep that wiring in untracked files.
- **Tests stay, mocks go.** Unit/integration tests under `src/tests` are *not* shipped (Vitest files
  are never bundled) and remain first-class. What is banned is test-support code living in the
  application's runtime path.
- **Tests must be hermetic.** A committed test must not depend on a developer's local `.env`; stub
  every variable it reads. (A previously committed env test silently passed only on machines with no
  local `.env`, which is exactly the failure mode this rule prevents.)

Anything test-related that must exist locally belongs in your own untracked working files.

### Deployments are gated on tests

`.github/workflows/ci.yml` runs `npm run lint`, `npm run telemetry:contract` and `npm test`
on pull requests to `main` and `develop`.

On every push to `main`, AWS CodePipeline checks the merged revision once before building it.

1. `Verify` runs `npm run lint` and `npm run telemetry:contract -- --full-suite`. The latter
   checks the generated catalog's integrity and runs `npm test` once, including the telemetry tests.
2. `BuildProduction` runs `build:prod` and `build:mr` from the same source artifact. Both use
   `npm --ignore-scripts run` to avoid repeating the telemetry check. The build verifies the
   bundled Gamma REST and GraphQL URLs, rejects `https://api.onehook.club`, and packages both
   CDK assemblies in one artifact.
3. After manual approval, `DeployProduction` deploys `cdk.out.prod` followed by `cdk.out.mr`.
   `SmokeProduction` checks both live sites.

A failure in Verify or BuildProduction stops the pipeline before approval.

> **Repository setting:** keep `lint-and-test` as a required GitHub status check for `main`, so a
> failing pull request cannot merge. CodePipeline then independently verifies the merged commit
> before deployment.

## Rendering Model & Tier Personalization (SSR tradeoffs)

Today this app is a **client-rendered SPA** with **build-time pre-rendering**: Vite builds static
assets, S3 serves them, CloudFront caches them. There is no server-side rendering tier and no
Lambda@Edge. The only edge compute is CloudFront Functions on viewer request (see "Infrastructure").

After the client build, the `prerender-pages` plugin in `vite.config.ts` writes
`dist/<route>/index.html` for every route in `src/config/seo-routes.ts`, plus `dist/404.html`.
Each HTML file carries the route's own title, description, robots, canonical, Open Graph /
Twitter tags and JSON-LD. Public pages (`src/prerender-entry.tsx`) also get their body rendered with
React at build time. `/app`, `/onboarding` and `/auth/setup` are `noindex` and left out of the
sitemap. In the browser, `createRoot` replaces the pre-rendered markup.

Use `https://onehook.club/sitemap-pages.xml` in Search Console and `robots.txt`. The build also
writes the same contents to `/sitemap.xml` for crawlers that still use the original address.
Mr.OneHook publishes its own [sitemap](https://mr.onehook.club/sitemap-pages.xml) under the
same Search Console domain property. The introduction and pricing page share a route list with
the sitemap generator in `scripts/build-mr-onehook.ts`. Its `robots.txt` keeps `/api/` excluded.

### How the subscription tier is resolved (implemented)

The tier is **server-authoritative**. It is read from the State service (`GET /state/{userId}`),
which owns the connection state machine and the entitlement, and published to the Zustand store as
`userState`; the UI derives paid status with the `isPaidTier` selector (`src/store/app-store.ts`),
which uses `isPaidSubscriptionTier` from the backend-owned membership catalogue in
`onehook-api-client/membership` (tiers `MUST`, `SUPER`, `INFINITY`).

It is deliberately **not** read from the profile: the Profile service intentionally omits
`subscriptionTier` from its read model, so reading it off a profile silently yields `undefined`,
which previously made *every* user render as a paid tier and hid the upgrade CTA from free users.

`isPaidTier` **fails closed**: until the snapshot loads it returns `false`, so the UI shows the free
`MUST` tier and never briefly promises a paid one.

> **The UI is not a security boundary.** A user can edit their own browser and reveal a premium
> control; clicking it still fails, because entitlement is enforced independently server-side (State
> enforces capacity in a DynamoDB condition expression, Chat rejects premium mutations for `MUST`
> callers, Profile derives the tier from the verified JWT claim and ignores any tier in a request
> body). Tier in the client is a **rendering input only**.

### Options considered for server-side personalization

| | What it does | Cost | First paint |
|---|---|---|---|
| **A — Edge tier-routing** | Lambda@Edge verifies the JWT and serves one of ~3 pre-rendered per-tier HTML variants; CDN cache key includes a coarse tier cookie | ~3–5 days | Already correct |
| **B — SSR/BFF on Lambda** | Real per-user server rendering behind CloudFront; httpOnly session cookie; OAuth code exchange | ~1.5–3 weeks | Already correct, per-user |
| **C — Server-authoritative bootstrap** ✅ | Keep the SPA; render from the tier the server reports | ~1 day | Generic, then corrects |

**We chose C.** Rationale: the goal was correctness of the rendered value, and enforcement was
already server-side, so A and B would have added infrastructure without adding security. A/B only
become worthwhile for first-paint/SEO reasons (no flicker, correct HTML for crawlers).

### Prerequisites if A or B is ever adopted

Real blockers found while scoping; they apply regardless of which option:

1. **No Cognito hosted-UI domain exists**, and the backend app client defines no OAuth settings, so
   its callback URL is the CDK default placeholder (`https://example.com`). The OAuth *code* flow
   this client configures when a domain is set cannot work in deployed environments until a
   `UserPoolDomain` and real callback/logout URLs are added. Google and Apple sign-in use in-page
   provider SDKs plus Cognito custom auth and are not affected.
2. **Tokens are invisible to the server.** Amplify keeps them in browser storage, so an origin never
   receives them. Server-side tier reading needs an httpOnly session cookie (a BFF), not
   JS-readable cookie storage.
3. **CloudFront would leak personalized HTML.** The cache policy ignores cookies with a 1-day TTL, so
   personalized HTML would be served across users. Any per-tier rendering must add the tier to the
   cache key (coarse buckets) or mark authenticated HTML `private, no-store`.
4. **Drop the `implicit` OAuth flow** (currently enabled by CDK default) and keep `code` only.
5. **Staleness**: the JWT claim is only as fresh as the token (ID and access tokens are valid for 60
   minutes). After a purchase, force a token refresh and re-read `GET /state/{userId}`.
   `POST /state/upgrade` already returns the freshly reconciled state for this purpose; the current
   upgrade handler in `src/app/AppContent.tsx` calls it, refreshes the session and refetches state
   and profile.

## Android credential association

The OneHook Gamma app uses Android Credential Manager with the Cognito relying party `onehook.club`. [Digital Asset Links](https://developer.android.com/identity/credential-manager/prerequisites) binds the package `club.onehook.android.gamma` to its dedicated signing certificate. The gamma certificate grants access to credentials for this domain. Protect its private key accordingly. The website holds only public certificate fingerprints.

The approved list in `scripts/android-passkeys.mjs` generates `public/.well-known/assetlinks.json`. For a Play release, add a *separate* entry for `club.onehook.android` with its Play app signing SHA-256 fingerprint. Keep debug keys, upload keys and the test runner off this list. Update the allowlist test when changing the trusted identities. Keep the Apple association and other approved statements intact.

```sh
node scripts/android-passkeys.mjs generate > public/.well-known/assetlinks.json
npm run test:android-passkeys
npm run build:prod
# After the approved website deployment
node scripts/android-passkeys.mjs check
```

The production build checks the generated file in `dist/.well-known`. The live check requires a direct HTTP 200 response, JSON and the exact approved associations. Each website deployment synchronizes that directory with pruning enabled, so an older release can remove a file introduced later.

## Deployment

A push to protected `main` is delivered directly to AWS through the CDK-managed GitHub
CodeConnection. A CodePipeline V2 execution then deploys the production site into frontend account
`851725215059`; GitHub Actions and GitHub OIDC are not in the deployment path. The pipeline uses
`SUPERSEDED` execution mode: a newer push replaces an older execution still waiting (for example at
manual approval), so only the latest tested assembly is deployed. The frontend lives in Mumbai
(`ap-south-1`). The backend accounts own **only** the API zones (`api.gamma.onehook.club` in gamma
account `627367419734`, `api.onehook.club` in prod account `934140897625`); this pipeline never deploys
backend resources.

The member app has one deployed site, production `onehook.club`. Both it and local development point
their browser traffic at the Gamma backend for now (see "Runtime Configuration"). There is no
separate `gamma.onehook.club` frontend website.

| Stage | AWS account | Site | Runtime backend used by current artifact | Hosted zone | CloudFront certificate |
|---|---|---|---|---|---|
| **production** | `851725215059` (owns the `onehook.club` zone) | `onehook.club` (+ `www`, which redirects to the apex) | **temporarily the Gamma REST/GraphQL backend** (`api.gamma.onehook.club` / `graphql.api.gamma.onehook.club`); switch to `api.onehook.club` / `graphql.api.onehook.club` only after backend production promotion | existing `onehook.club` zone | dedicated `OneHook-Certificate-prod` stack in `us-east-1` (ownership preserved) |

The pipeline is strictly sequential (`Source`, `Verify`, `BuildProduction`, `ApproveProduction`,
`DeployProduction`, `SmokeProduction`):

```text
Source (exact main commit)
→ Verify (lint, catalog integrity, full test suite including telemetry)
→ BuildProduction (bundle both sites, check endpoints, synthesize both assemblies)
→ AWS manual approval
→ Deploy both assemblies from the approved artifact
→ Smoke-test onehook.club and mr.onehook.club with up to 10 attempts
```

`DeployProduction` deploys `OneHook-Certificate-prod`, `OneHook-Frontend-prod` and
`OneHook-ChatbotDns-prod` from `cdk.out.prod`. It passes the wildcard certificate output to
`OneHook-MrIntro-prod` in `cdk.out.mr`. Both sites keep their own buckets and distributions.

CodePipeline stores source and build outputs in its encrypted, private, versioned S3 artifact
bucket. `BuildProduction` has only pipeline-required artifact-bucket and build-log access; it has no
infrastructure API or role-assumption permission. The stable public `onehook.club` hosted-zone ID is
source-controlled, so synthesis is deterministic and lookup-free.
`DeployProduction` receives only the immutable assembly artifact and can assume only the four exact
deploy and file-publishing bootstrap roles in `ap-south-1` and `us-east-1`. No project can assume
lookup or image-publishing roles, wildcard `cdk-*` roles, or roles in backend account
`627367419734`.

For now, the production artifact deliberately selects the checked-in Gamma backend entry. Production
backend promotion is a separate backend-repository operation; once it has been tested and deployed,
add a `prod` entry to `src/config/deployment.config.ts` and change only the production build's
`VITE_BACKEND_STAGE` selector. The frontend stack creates **A and AAAA** aliases in account
`851725215059`, and the app rejects a deploy attempted with credentials from any other account.

### AWS pipeline infrastructure

The delivery plane is defined in `infra/pipeline/frontend-pipeline-stack.ts` and its source-controlled
buildspecs in `infra/pipeline/buildspecs/` (`verify.yml`, `production-build.yml`,
`production-deploy.yml`, `smoke.yml`). It provisions:

- A GitHub `AWS::CodeConnections::Connection`; IAM permits `UseConnection` only on its exact ARN,
  the source action fixes `pushpsood/OneHookClient` branch `main`, and the GitHub App installation
  is granted access only to that repository.
- A CodePipeline V2 pipeline named `OneHook-Frontend` in `SUPERSEDED` execution mode.
- Separate CodeBuild projects and service roles for verification, smoke tests, production
  build/synth and production deployment.
- A private, encrypted, versioned S3 artifact bucket with lifecycle cleanup (objects expire after 30
  days, noncurrent versions after 7).
- CloudWatch build logs retained for one month.
- An SNS production-approval topic.
- An unattached managed policy granting only the exact production `PutApprovalResult` action; attach
  it to the designated AWS IAM Identity Center permission set or approver role.

The pipeline is not self-mutating. Pipeline-infrastructure changes are intentionally reviewed and
bootstrapped with frontend-account administrator credentials:

```bash
AWS_PROFILE=pushp-sde-aws npm run synth:pipeline
AWS_PROFILE=pushp-sde-aws npm run diff:pipeline
AWS_PROFILE=pushp-sde-aws npm run deploy:pipeline
```

If this CDK CLI reports that no credentials are configured even though the SSO profile is valid,
export that profile's temporary credentials into the current shell without writing them to disk,
then rerun the commands:

```bash
eval "$(aws configure export-credentials --profile pushp-sde-aws --format env)"
npm run diff:pipeline
npm run deploy:pipeline
```

Deploying this stack is a high-impact infrastructure change and must be explicitly approved after
reviewing `diff:pipeline`. The stack has termination protection enabled.

### One-time CodeConnections authorization

A connection created by CloudFormation always starts in `PENDING`; there is no API-only way to
complete GitHub OAuth. After the initial pipeline-stack deployment:

1. Open AWS Console in frontend account `851725215059`, region `ap-south-1`.
2. Go to **Developer Tools → Settings → Connections**.
3. Select `OneHookClient-GitHub` and choose **Update pending connection**.
4. Install/select the AWS Connector for GitHub App with access to only
   `pushpsood/OneHookClient`, then complete **Connect**.
5. Verify the status is `AVAILABLE` before pushing the cutover commit.

The connection fetches the exact commit directly. GitHub does not send AWS credentials and no
GitHub Actions OIDC role is involved.

### Production approval authority

The pipeline outputs `ProductionApprovalPolicyArn`. Attach that managed policy only to the
designated AWS approver identity. It grants `codepipeline:PutApprovalResult` only for
`OneHook-Frontend/ApproveProduction/ApproveTestedArtifact`. Subscribe the desired release
notification destination to the output `ApprovalTopicArn`; an email subscription requires explicit
recipient confirmation.

### Safe cutover from GitHub Actions

There is no GitHub deployment workflow, deployment environment, `AWS_ROLE_ARN` secret or GitHub
`VITE_*` configuration in the new path. `.github/workflows/ci.yml` remains PR-only.

Do not delete the existing live GitHub OIDC roles until this migration succeeds end to end. Cut over
in this order:

1. Deploy the pipeline stack manually and authorize its PENDING connection.
2. Attach the generated production-approval policy to the designated AWS approver.
3. Push the frontend cutover commit and observe CodePipeline build the production assembly.
4. Approve and verify the exact production assembly and production smoke test.
5. Only then remove GitHub environment secrets and the old
   `GitHubActionsDeployRole-gamma`, `GitHubActionsDeployRole-production`, and broad
   `GitHubActionsDeployRole` in a separately reviewed cleanup.

`setup-aws-oidc.sh` is retained temporarily as a guarded rollback utility and refuses to run unless
`ALLOW_LEGACY_GITHUB_OIDC=1` is explicitly set.

### Domain and DNS Setup

The frontend account `851725215059` hosts the Route53 zone for the site domain: the existing
`onehook.club` zone. The backend account keeps only the `api.gamma.onehook.club` /
`api.onehook.club` API zones. If you are migrating a domain, point the registrar's nameservers at
the corresponding Route53 hosted zone. During deployment CDK provisions the CloudFront certificate
in `us-east-1` for production (dedicated `OneHook-Certificate-prod` stack, covering `onehook.club`
and `*.onehook.club`, DNS-validated in the `onehook.club` zone).

## Infrastructure

The production site is deployed as a static site via:
- **S3 (ap-south-1)**: hosts the built assets; private, encrypted, versioned and retained on stack
  deletion; read by CloudFront through an Origin Access Identity
- **CloudFront (Global)**: CDN with HTTPS (TLS 1.2 minimum), caching, security headers (HSTS,
  `X-Frame-Options: DENY`, nosniff, referrer policy, `Permissions-Policy`) and access logging. A
  viewer-request CloudFront Function redirects `www` to the apex with a 301 and maps
  `/<route>` to `/<route>/index.html`. Missing objects (S3 404 or 403) return `/404.html` with a
  real 404 status.
- **[Mr.OneHook introduction](docs/MR_ONEHOOK_INTRO.md)** at `mr.onehook.club` has its own production stack. The main site's CloudFront function redirects `/onehook` and `/onehook/` there.
- **`app.onehook.club` smart link**: a second CloudFront distribution whose viewer-request function
  302-redirects to the App Store or Play Store by User-Agent. Both store links are `null` today
  (`src/config/app-store-links.ts`), so every device goes to `https://onehook.club/login`.
- **Route53**: A + AAAA alias records for CloudFront, in the frontend account's `onehook.club`
  zone (apex, `www` and `app`)
- **AWS Certificate Manager (us-east-1)**: CloudFront TLS cert; a dedicated `OneHook-Certificate-prod`
  stack (ownership preserved)
- **Mr OneHook chatbot DNS** (`OneHook-ChatbotDns-prod`, `infra/stacks/chatbot-dns-stack.ts`): CNAME
  and `asuid` TXT records for `chatbot.gamma.onehook.club` and `chatbot.onehook.club`, pointing at
  the stage-specific Azure endpoints

Stage infrastructure is defined in `infra/stacks/frontend-app.ts`, `infra/stacks/frontend-stack.ts`,
`infra/stacks/chatbot-dns-stack.ts` and `infra/stacks/constants.ts`; delivery infrastructure is
defined separately in `infra/pipeline/pipeline-app.ts` and `infra/pipeline/frontend-pipeline-stack.ts`.
Synthesize the production stage with `npm run synth:prod` and the pipeline with
`AWS_PROFILE=pushp-sde-aws npm run synth:pipeline`. The direct `npm run deploy:prod` script remains
available for break-glass recovery, not the normal release path.

## Related Repositories

- **OneHookBackend**: backend microservices (REST API, AppSync, Cognito, intelligence, telemetry
  catalog) and the source of `onehook-api-client`
- **OneHookPlatform**: iOS and Android mobile applications (where sign-up happens)
- **OneHookUXEnhancement** hosts the Mr OneHook API on Azure Container Apps in Gamma.
- **OneHookAdminPortal**: admin portal, including the public member moderation gateway used for report evidence

## Publishing Mr OneHook product context to gamma

[Mr OneHook - Gamma product context](https://dev.azure.com/onehookclub/OneHook/_build?definitionId=2) runs
[`azure-pipelines-crux.yml`](azure-pipelines-crux.yml) for changes to the root `CRUX.md` on
GitHub `main`. The repository sends signed push events to the Azure DevOps incoming webhook
`OneHookClientGammaContext`. Azure filters by repository and branch, then checks all commits in
the push for the file before starting an agent. Forced pushes also recheck the file. The job
runs independently of website and chatbot releases and has no production target.

The `onehook-client-crux-gamma` service connection uses workload identity federation.
Azure DevOps enforces `refs/heads/main` and grants the connection only to the context pipeline.
Its storage role is conditional on reading or writing the single blob
`onehookstorageag8rob/codecontext/CRUX.md`. This is the account and container configured on
`onehook-chatbot-api` in `onehook-chatbot-rg`. Keep the destination, role condition and tests
in sync if gamma storage changes.

The webhook queues the latest commit on main. The publisher checks the file again against
GitHub main immediately before writing, skips superseded versions
and uses conditional writes to prevent older runs from overwriting a newer upload. It downloads
the blob and compares the exact bytes, including line endings. A matching blob needs no write.
The task logs the verified commit, byte count and SHA-256. A missing or empty source fails
without deleting the last good copy.

For recovery, run the pipeline on the latest `main` and check the verification line. If pushes
stop triggering jobs, check the repository webhook deliveries and the Azure definition's default
branch. Use the full `refs/heads/main` and save the definition to refresh the webhook subscription.
A successful HTTP delivery alone does not confirm publication. Check the Azure task log for
`Verified` and compare its SHA-256 with `git show <commit>:CRUX.md | shasum -a 256`.

To run the publication tests locally without Azure credentials, use
`python3 -B -m unittest discover -v -s pipelines` with Python 3.11 or newer.
