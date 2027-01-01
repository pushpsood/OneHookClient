# OneHook Client

This repository builds the [OneHook web app](https://onehook.club) and the separate
[Mr.OneHook introduction](https://mr.onehook.club). AWS CodePipeline deploys both static sites
from one approved artifact. **The checked-in production builds target Gamma services.** The member app
uses the Gamma REST, GraphQL, Cognito, portal and chatbot configuration. The introduction proxies
anonymous product questions to the Gamma chatbot.

| Entry point | Build output | Infrastructure |
|---|---|---|
| [Member app and public pages](src/App.tsx) | `dist/` | [Site, install redirect, certificate and chatbot DNS](infra/stacks/frontend-app.ts) |
| [Mr.OneHook introduction and pricing](src/mr-onehook/) | `dist-infra/mr-onehook/` | [Separate site and public API behavior](infra/stacks/mr-intro-app.ts) |
| [Site releases](infra/pipeline/frontend-pipeline-stack.ts) | `cdk.out.prod/` and `cdk.out.mr/` | [CodeBuild instructions](infra/pipeline/buildspecs/) |
| [Product context](azure-pipelines-crux.yml) | Root `CRUX.md` | [Independent Gamma blob publisher](pipelines/publish_crux.py) |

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
- **AWS Amplify 6** (`aws-amplify`, `@aws-amplify/ui-react`) and `@aws-amplify/ui-react-liveness` 3:
  Cognito auth, AppSync GraphQL client and Face Liveness UI
- **`onehook-api-client`**: Smithy-generated REST SDK for the OneHook backend, installed from the
  npm registry (`^3.0.0`, locked to `3.0.0` in `package-lock.json`)
- **`onehook-mr-onehook-client`**: Smithy-generated SDK for Mr OneHook product & connection chat and AI session persistence (`^3.0.0`)
- **`saha-equation-admin-portal-client`**: Smithy-generated SDK for report evidence (`^2.3.0`). Admissions is mobile-only.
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
npm ci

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
| `build:mr` | Pre-render the separate introduction and pricing pages with `scripts/build-mr-onehook.ts` |
| `test:android-passkeys` | Check the approved Android associations with Node’s test runner |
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
| `cdk:deploy` / `deploy:prod` | Build and directly deploy the main CDK app for recovery. This omits the Mr.OneHook introduction. |

`test:e2e` invokes `playwright test`, but the repository pins only `playwright-core` and supplies
no Playwright Test configuration. The [Gamma browser journey](#profile-recommendations-in-personal-chat)
uses `playwright-core` directly and requires an installed Chrome browser.

## Local Development Setup

The application defaults to the real Gamma backend through the public, checked-in configuration in
`src/config/deployment.config.ts`. No `.env` is required for normal development:

```bash
npm run dev
```

On `localhost` or `127.0.0.1` the REST SDK sends requests to the dev-server origin (`src/api/sdk-client.ts`), and
the Vite dev server proxies `/identity`, `/profile`, `/state`, `/matching`, `/chat` and `/signals` to
`https://api.gamma.onehook.club` (`src/config/dev-proxy.ts`, used by `vite.config.ts`).
`src/tests/dev-proxy.test.ts` fails when a Cognito or public route in the generated route manifest is
not covered. The proxy target is hard-coded, so
`VITE_API_BASE_URL` does not change where REST calls go on `localhost`. AppSync GraphQL, Cognito and
the Mr OneHook chatbot are called directly at their configured URLs. `vite.config.ts` also defines
proxy rules for a LocalStack backend under `/api/localstack/*` (and `/graphql` when a LocalStack
AppSync API named `OneHook-Chat-local-ChatApi` is found); the default configuration does not use them.

If you need to point your local browser at different real infrastructure, copy `.env.example` to the
git-ignored `.env` and set only the overrides you need. Use disposable Gamma accounts for testing.
The normal development server proxies real requests, including writes.

## Runtime Configuration

Public browser configuration is source-controlled in `src/config/deployment.config.ts`. The
production-site artifact and local development both select its `gamma` entry, which contains the
unified REST URL, AppSync GraphQL URL, Mr OneHook chatbot URL, Cognito public identifiers, Google
web client IDs, Apple Services ID and return URL, admin-portal moderation base URL, feature defaults, timeout, and log level. Vite
bundles these values into browser JavaScript, so this file must never contain a secret.

No GitHub `VITE_*` variables or local `.env` are required. The production build action passes `VITE_APP_ENV=production`, the backend selector `VITE_BACKEND_STAGE=gamma`,
`CDK_DEFAULT_ACCOUNT`, `CDK_DEFAULT_REGION` and `SOURCE_COMMIT`. An unknown backend selector throws during
configuration initialization. Developers may copy `.env.example` to ignored `.env` and override individual values for local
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
| `VITE_GOOGLE_CLIENT_ID` | Production uses `hostedSiteGoogleClientId` when set. Development uses `googleClientId`. Both must be accepted by the backend. |
| `VITE_APPLE_SERVICES_ID`, `VITE_APPLE_REDIRECT_URI` | Gamma uses `club.onehook.services.gamma` and `https://onehook.club`. The popup requires the browser to be on the registered HTTPS origin. |
| `VITE_MATCHING_TIMING` | `true` permits voluntary timing samples. The browser must also opt in. |
| `VITE_ENABLE_ANALYTICS`, `VITE_ENABLE_DEBUG` | `false` |
| `VITE_API_TIMEOUT_MS` | `30000` |
| `VITE_LOG_LEVEL` | `error` |

Gamma Cognito is in `ap-south-1`. Its IDP endpoint is derived from that region. User Pool, app-client
and Identity Pool IDs are public routing identifiers rather than credentials. Redirects default to
the browser origin, but Amplify Hosted UI OAuth is enabled only when domain, sign-in redirect, and
sign-out redirect are all non-empty; direct Cognito authentication remains available without it.
The Gamma entry has an empty `cognitoDomain`, so Hosted UI OAuth is currently off.

Before changing stages, review the [promotion checks](#deployment). The pipeline validates
the bundled URLs independently of the stage selector.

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

[The app shell](src/lib/app-mode.ts) always offers Chat, Profile and Settings. With matching
`ON` it adds Discover and Likes. Only Infinity opens on live Discover. MUST and SUPER see a
locked preview and start on Chat. With matching `OFF` or `ERASING`, the optional tab shows
the Matching intro for Infinity or the locked Discover preview for other tiers. Hiding it
leaves just the three core tabs. The same three tabs appear while State is unknown.

The [Likes badge](src/app/NavigationItems.tsx) combines pending likes with
[hook and resume requests](src/features/discovery/use-likes-request-counts.ts).
[AppContent](src/app/AppContent.tsx) hides both counts while matching is blocked.

### Profile edits and photos

The [Profile API](src/api/profile.ts) separates the chat profile from the matching draft.
The editor sends an `editToken` for the version being edited. For a new draft,
[the editor](src/features/profile/profile-photos.ts) uses the suffix after `~` in the owner's
chat token when present, or `new` for a first draft. Keep the full token for chat edits.
Each matching save has an `operationId`. [Save receipt checks](src/lib/profile-receipt.ts)
validate the operation, base token and advancing revision when the response includes a receipt.
After a refresh the editor can reapply an edit when another device changed an unrelated field. It preserves conflicting
edits for review and discards erased drafts.

- A matching update uses `clearFields` for explicit removals. The chat avatar uses `clearAvatar`.
- [Photo promotion](src/features/profile/profile-photos.ts) submits `promotePicture` and the
  matching token together. The owner view reconciles the main picture and the chat avatar.
  A failed confirmation can retry the read without resubmitting the write.
- The enable command sends the draft token to `POST /state/matching/enable`. A swipe can
  carry the signed `viewPass`. Run
  `npx vitest run src/tests/profile-edit-token.test.ts src/tests/profile-photos.test.tsx src/tests/profile-editor-fields.test.tsx`
  to check serialization, photo confirmation and conflicting edits.

### Turning on matching

Setup sends the member’s gender choices and omits age and distance. The backend’s `InitialMatchingLimits.DEFAULTS` supplies ages 18–99 within 50 km when limits are missing. Existing custom limits are preserved. The app checks activation before loading the deck. Discover and Likes never write setup defaults. The preferences editor loads the saved values and supports ages 18–120 and a distance slider from 1 to 100 km on MUST or 1 to 500 km on paid plans. An incomplete or failed read cannot overwrite saved choices.

State ON completes setup. No readiness loop runs in the profile builder or Settings. When Discover or Likes becomes visible, the app checks `GET /matching/activation` for that signed-in member and generation. PREPARING shows a setup message before any capacity prompt and permits two sequential retries at about 2 and 5 seconds after opening. After that, **Check again** makes one check without repeating enable. Leaving the screen, hiding the document or switching accounts cancels the wait.

READY permits discovery subject to entitlement and capacity. PAUSED confirms setup while keeping the deck closed. Errors, obsolete generations and inconsistent responses leave the deck closed. The member can return to chats at any time.

### Username hook requests

A member can have one outgoing username request with no deadline. The sent receipt shows the last username and date without revealing whether the recipient declined. The app reads the current receipt before sending. Replacing it requires confirming both handles and sending the reviewed request ID. A conflict triggers another read and review. State limits sends to 20 per UTC day (`SocialConstants.SEND_PER_DAY`). The client handles the `HOOK_REQUEST_DAILY_LIMIT` refusal. Incoming pages retain their own chat profile passes and follow the opaque cursor in the same order.

The v3 `onehook-api-client` handles replacement IDs, incoming pagination, owner edit tokens and matching commands. Run `npx vitest run src/tests/hook-request-wire.test.ts` to check the hook request transport with the locked SDK.

For normal verification use `npm ci`, `npm run lint`, `npm test` and `npm run build`. To check a locally generated replacement SDK, build `packages/api-models` in the adjacent OneHookBackend checkout and run `node scripts/use-local-matching-sdk.mjs` from a standalone OneHookClient checkout. Run `npm ci` to restore the locked SDK.

### Best fit in Likes and commitment

[Matching controls](src/features/matching/controls.ts) check the authenticated member’s server state. With the rollout enabled, a deliberate visit to Discover or Likes records activity. A background refresh or initial app load never records a visit. The earlier [BestFitControls](src/features/discovery/BestFitControls.tsx) opt-in stays available for legacy servers.

- Discover on the web requires Infinity. [Best fit](src/features/discovery/LikesYouView.tsx) orders eligible unanswered likes using saved preferences. The editor sends the current preference version and refreshes after a conflict.
- An active connection, outgoing unarchive reservation or manual pause blocks Discover and Likes. Hook requests remain accessible. An explicit switch sends the expected current connection and the chosen action in one request.
- For a new match from likes, the 48 hours start when the match forms. The
  [commitment banner](src/features/matching/CommitmentBanner.tsx) reports OPEN only
  while the chat is visible and asks for confirmation before committing. Both members can
  commit early. At expiry they continue automatically only if both opened the chat and both
  allow automatic commitment. Ordinary request acceptance and restored chats have no timer.
- [The commitment guide](src/features/matching/commitment-guide.ts) explains that commitment
  clears both members’ other pending likes, roses and ordinary hook requests. Archives and
  requests to reopen them remain. The private expiry choice applies to current and future timers.
- Pause preserves matching data and active timers. Turning matching off erases matching data. Neither action ends an existing chat.

In an active Discovery chat under 30 days old, [contact info](src/features/chat/ChatContactInfoModal.tsx) lets either member privately answer “Would you choose to keep talking?” They can update their own answer. Keep the answer out of telemetry. It has no effect on the conversation or rank. See [storage and reporting](https://github.com/pushpsood/OneHookBackend/blob/main/packages/matching/README.md#outcome-measurement).

The Science FAQ distinguishes a two-way exchange within 72 hours from compatibility. The optional Best fit study uses both people's research consent, supported score ranges and a later group of independent pairs. No client change activates a model. The server preserves the original score range and evaluates eligibility first. The web app sends no new fields. Run `npx vitest run src/tests/science-story.test.tsx` when changing this explanation.

[Science](https://onehook.club/science#best-fit) uses fictional profiles to explain the two-way calculation and show how a required goal changes eligibility. [Privacy](https://onehook.club/privacy#matching) describes the controls. Run `npx vitest run src/tests/best-fit.test.tsx` and check both routes with `npm run dev`. The [Gamma API check](https://github.com/pushpsood/OneHookBackend/blob/main/packages/matching/README.md#gamma-verification) and [proposed ranking experiments](https://github.com/pushpsood/OneHookBackend/blob/main/docs/onehook-science-experiments.md) cover different questions about functionality and outcomes.

### Backend interfaces

[The route contract test](src/tests/api-route-contract.test.ts) checks service ownership against
the synced backend manifest and the Mr OneHook and portal packages’ manifests. It also lists
the allowed direct requests. These include presigned S3 transfers, Cognito passkey handle
lookup, the AppSync stop-on-unload mutation and a temporary authenticated
`POST /api/member/product-connection-chat/feedback` for reply ratings. The pinned Mr OneHook
SDK lacks that last operation. Replace the exception when the SDK exposes it.

The three SDK clients set `maxAttempts: 1`. [RecoveryHandler](src/api/recovery-handler.ts) gives
GET and HEAD requests up to two retries on selected transient failures. Writes have no automatic
replay from that handler. [Request recovery](src/lib/request-recovery.ts) also covers GraphQL
queries and media transfers.

- **REST**: the generated `OneHook` client in `src/api/sdk-client.ts` against the single REST domain,
  with the Cognito ID token (falling back to the access token) as a Bearer header. SigV4 signing is
  removed. Service wrappers live in `src/api/`; `callSdk` turns SDK errors into the shared `ApiError`.
- **AppSync GraphQL**: chat messages, voice/video call signalling and in-app notifications use the
  Amplify GraphQL client with `userPool` auth (`src/api/chat.ts`, `src/api/calls.ts`,
  `src/api/notifications.ts`). The new-message subscription carries only `messageId` and
  `timestamp`. Chat fetches the message from history and checks the match, ID and timestamp.
  Other subscriptions deliver an opaque `wake`. [Delivery](src/api/delivery.ts) opens each
  through `openMatchDelivery` or `openAccountDelivery` in subscription order and ignores
  outstanding responses after unsubscribe.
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

The backend’s `.github/workflows/publish.yml` defines manual dispatch and path-filtered
`main` pushes. Confirm that the version is published with `npm view onehook-api-client version`
before updating this repository. Use `npm ci` after switching branches so the installed SDK
matches the lockfile.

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
  is answered with `{"send":"email"|"phone"}` when requested. If the challenge already asks
  for a code, proceed directly to `confirmSignIn`.
- **Password**: `USER_PASSWORD_AUTH`. Phone, email or username (`preferred_username`
  alias) can sign in with a password; a username has no code flow. No USER_AUTH first-factor probe
  of a typed identifier (it showed whether an account exists); passkeys only for "Use a Passkey" or
  a remembered account.
- **Set or reset a password**: Cognito `resetPassword` / `confirmResetPassword`.
- **Google**: Google Identity Services returns an ID token in-page, `POST /identity/auth/social`
  returns the linked account's Cognito username (`signInUsername`), then the first Cognito
  custom-auth challenge is answered with `{"provider":"google","token":…}`. No Hosted UI is involved.
- **Apple** uses a Sign in with Apple JS popup ([implementation](src/lib/apple-identity.ts)).
  The social lookup passes the ID token and authorization code, then the Cognito challenge
  uses the ID token. The checked-in return URL keeps this popup disabled on localhost.
- **Passkeys**: registered with `associateWebAuthnCredential` from `/auth/setup` or the profile
  account settings (`AccountSettingsCard`).

**Sign-up is app-only.** `WEB_SIGNUP_ENABLED` is `false` in `src/config/signup.config.ts`: the first
device must put the account history key into platform escrow (iCloud Keychain or Android Block
Store), which the web cannot do. `/onboarding` verifies this with `useRegistrationPrerequisites`
(the active epoch must have an `ESCROW` wrap, and `PASSKEY_BLOB` is recommended) and otherwise shows
`FinishSetupInAppNotice`. `RedeemInvite.tsx` keeps the native invite flow behind the flag; there a
409 `REGISTRATION_IN_PROGRESS` (a simultaneous registration of the number won) reads "This number is
already being registered. Sign in instead." with a "Sign in" action (`src/lib/registration-code.ts`).

**Chat profile edits during onboarding.** The wizard reads the signed-in owner’s `GET /profile` before saving. A missing profile can be created. For a saved profile it sends only changed fields with the current `chat.editToken`. The name shown comes from Profile, including an approved replacement assigned by moderation. Returning to the form or hitting an edit conflict reloads the owner’s details. A conflict requires another explicit save. Moderation fields are read-only.

**Adults only.** [Date validation](src/utils/dob.ts) sets the latest allowed birth date to
18 years ago in UTC. If `PUT /profile/chat` returns 400 `AGE_REQUIREMENT_NOT_MET` during
onboarding, the wizard clears the account locally, signs out and explains the cancellation
on `/login`. [Under-age handling](src/lib/under-age.ts) also removes legacy age-lock keys.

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
- The browser keeps the history private key as a non-extractable CryptoKey. A separate
  non-extractable AES-GCM key in the `browser-keys` store protects the PKCS#8 copy used
  for recovery transfers. See [history storage tests](src/tests/history-key-storage.test.ts).
- **One browser identity per member.** All `ChatEncryptionManager` instances for a user share one identity load
  per page, and identity creation uses a Web Lock when available
  (`onehook-e2ee-identity:<userId>`). IndexedDB also serializes competing creation attempts.
- **History recovery** first tries this device’s wrap, then a key stored in the sign-in
  passkey via WebAuthn `largeBlob`. [The unlock hook](src/hooks/use-history-unlock.ts)
  prompts for a restore passkey only when requested. QR transfer between devices
  (`KeyRecoveryResponder`, `HistoryRecoveryModal`, `QrCameraScanner`) is the manual fallback.
  Only native apps write platform escrow.

- **Sign-out key hygiene** (`secureHistoryKeyForSignOut`): confirms or publishes a device wrap for
  this browser, then deletes the history private key and its sealed PKCS#8 copy from IndexedDB.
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
    `src/lib/browser-location.ts`). The preview shows coordinates and accuracy.
    AppSync carries encrypted live updates. On tab close, a best-effort `fetch` with
    `keepalive` asks AppSync to stop the share. Apple Maps and Google Maps links open
    the chosen location or directions externally.
  - **Contact card sharing**: Send and receive contact cards (`src/components/chat/ContactShareSheet.tsx`,
    `src/lib/contact-share.ts`) containing a name, optional organization and selected phone numbers
    and email addresses. Receivers can inspect contacts, download generated `.vcf` vCard files locally, or initiate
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
  and computes it; `ChatMessagingApi.sendMessage` requires it, and the `getMessages` and `sendMessage`
  selections include `commitment`. A subscription hint triggers a read through `getMessages`. New attachment envelopes carry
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
  (`onehook-api-client/fixtures/message-franking-vectors.json`, including `commitments` and
  `liveRenderings`) and a storage round trip of every case through the real seal, open, store, reload
  and proof path are in `src/tests/message-franking.test.ts`.
- **Live-location updates are franked too** (§6a; `src/lib/live-location-franking.ts`). Each update is
  sealed with its own content key by `sealPayload` (`ChatEncryptionManager.sealMessage`), which also
  computes its `commitment` over the exact `0x03` bytes with this member as the publisher;
  `publishLiveLocation(matchId, sessionId, ciphertext, commitment, expiresAt)` sends it.
  Publish, stop and `getLiveLocations` select all eight update fields. The
  [live subscription](src/api/live-location.ts) selects only `wake` and resolves it with
  `openMatchDelivery`. Receivers open each row with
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

**Plans.** The [Pro store](src/store/mr-onehook-pro-store.ts) reads
`GET /api/member/mr-onehook-pro`. Its status and limits determine access. The client defaults
to Free (10 messages per UTC day, one saved chat, no files) and hides Pro controls until
status loads. A 404 `ENDPOINT_NOT_FOUND` leaves them hidden. The Pro screen describes
unlimited messages, three saved chats and file access through a subscription or qualifying
membership.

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

**Files (Pro).** The composer checks `maxAttachmentsPerMessage` and `maxAttachmentBytes`
before upload. Client fallback values are three files and 5 MiB per file. Each file is uploaded with `UploadChatAttachment`, polled with `GetChatAttachment` (every 1.5 s,
all files sharing one gate that keeps within its 60-per-minute budget) until `READY`/`FAILED`, then sent
as `attachmentIds` (`src/lib/mr-onehook-attachments.ts`). Free members can select files, but the send
button reads "Get Mr OneHook Pro". 429 `ATTACHMENT_PROCESSING_UNAVAILABLE` reads "Files can't be
processed right now because of heavy usage. You can keep chatting." Files of a saved turn show as
chips; uploaded ones open through `GetChatAttachmentContent`, match-chat ones are labelled "From your
chat". Once every file is `READY`, Send works without text: the turn is sent as `message: ""` with
`attachmentIds`, and the server saves it as "Please look at the attached files." (shown the same way
right away). A HEIC/HEIF photo (by type or `.heic`/`.heif` name) picked in the composer is converted to
JPEG in the browser with `heic2any` before the size check and the upload (`src/lib/heic-to-jpeg.ts`;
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
reads "Get Mr OneHook Pro". The browser cannot read a match’s `messageHistoryAllowed` ahead of a request,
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
personal text turn. The service can ask a question, continue the conversation or return
profile suggestions. The browser does not query the Matching deck for this journey.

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

[SDK middleware](src/api/external-sdk-clients.ts) preserves recommendation events on outgoing
member turns and restores fields omitted by the 3.0 deserializer, including card details, rating
and feedback token. A card expires at the server deadline or after five minutes, whichever comes first.

**Optional Gamma browser check.** [The Chrome journey](scripts/gamma-conversations.mjs) uses
real Gamma services and deletes its current saved session during cleanup. Use a disposable
test member and an owner-only JSON file outside the checkout that meets
[the fixture checks](scripts/gamma-pair.mjs). Set `ONEHOOK_GAMMA_TEST_FILE` to its path and run
`node scripts/gamma-conversations.mjs`. For a recommendation test, supply a fresh Gamma ID
token in `token`, a candidate `target` and a `query`. Set `expectPhoto` to `true` for a seeded
photo. The test checks the thumbnail against the first profile picture, opens and scrolls
one read-only profile, then verifies exactly one each of `open`, `dwell` and `skip` in that
order, with no browser calls to `/matching/`. Separate modes use `feedbackOnly` or a verified
connected pair’s `match` ID.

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

`TELEMETRY_CONTRACT.txt` (synced from OneHookBackend, catalog version `1.51.0`) is a hard rule: every
user interaction emits one `ui_interaction` with a backend-generated `UiElement` id via `trackProps` /
`trackUi` (`src/lib/analytics/`). The generated catalog `src/lib/analytics/generated/telemetryCatalog.ts`
must not be edited by hand; re-sync it as described in "Synced generated files". It covers chat
reactions, message multi-select for Mr OneHook, structured location sharing (current and live
duration options), contact cards, device actions and the `ACCOUNT_RESTRICTED` screen.

`scripts/telemetry-contract.mjs` prints the contract, checks the catalog's sha256 integrity stamp,
and runs the `telemetry-coverage`, `telemetry-guard`, `telemetry-sdk` and `telemetry-standard`
tests. Local builds (`prebuild*`), GitHub pull requests and `.githooks/pre-push` use the
standalone telemetry check. AWS `Verify` uses `--full-suite` to include those four files in
the main test run. The [hook installer](scripts/install-git-hooks.mjs) sets
`core.hooksPath=.githooks` on install and local builds in Git checkouts without a custom path.

General analytics batches go to `POST /signals` when enabled and the member has not opted out.
Gamma disables this queue by default. The [Discover timing](#discover-timing) opt-in has its
own queue and can send `deck_performance` even when general analytics is disabled.
[Consent tests](src/tests/analytics-integration.test.ts) cover both paths.

## Testing and release checks

Keep test fixtures and mocks out of the runtime dependency graph. Use `src/tests/` for Vitest,
stub test environment values and keep local overrides in ignored files. The application uses
real services during development. Missing generated SDK dependencies must fail the build.
The [Gamma journey](scripts/gamma-conversations.mjs) runs separately from the offline suite.

### Deployments are gated on tests

`.github/workflows/ci.yml` runs `npm run lint`, `npm run telemetry:contract` and `npm test`
on pull requests to `main` and `develop`.

On every push to `main`, AWS CodePipeline checks the merged revision once before building it.

1. `Verify` runs `npm run lint` and `npm run telemetry:contract -- --full-suite`. The latter
   checks the generated catalog's integrity and runs `npm test` once, including the telemetry tests.
2. `BuildProduction` runs `build:prod` and `build:mr` from the same source artifact. Both use
   `npm --ignore-scripts run`, skipping the telemetry prehooks and the Android postbuild check. The build verifies the
   bundled Gamma REST and GraphQL URLs, rejects `https://api.onehook.club`, and packages both
   CDK assemblies in one artifact.
3. After manual approval, `DeployProduction` deploys `cdk.out.prod` followed by `cdk.out.mr`.
   `SmokeProduction` checks both live sites.

A failure in Verify or BuildProduction stops the pipeline before approval.

> **Repository setting:** keep `lint-and-test` as a required GitHub status check for `main`, so a
> failing pull request cannot merge. CodePipeline then independently verifies the merged commit
> before deployment.

## Rendering and membership

The member app is a client-rendered SPA with pre-rendered public pages. At build time
[the Vite plugin](vite.config.ts) writes HTML for the [configured routes](src/config/seo-routes.ts),
`404.html` and both sitemap files. [The React renderer](src/prerender-entry.tsx) generates the
public page bodies, including login, redemption and the error page. The homepage and Messenger
have route-specific JSON-LD. Signed-in routes `/app`, `/onboarding` and `/auth/setup` have
empty app shells, use `noindex` and stay out of the sitemap. The browser replaces the static
markup with `createRoot`. CloudFront serves shared HTML with no per-member rendering.

Use `https://onehook.club/sitemap-pages.xml` in Search Console and `robots.txt`. The build also
writes the same contents to `/sitemap.xml` for crawlers that still use the original address.
Mr.OneHook publishes its own [sitemap](https://mr.onehook.club/sitemap-pages.xml) under the
same Search Console domain property. The introduction and pricing page share a route list with
the sitemap generator in `scripts/build-mr-onehook.ts`. Its `robots.txt` keeps `/api/` excluded.

[The store](src/store/app-store.ts) derives `isPaidTier` from the State snapshot
(`GET /state/{userId}`) and the `onehook-api-client/membership` catalog. Until the snapshot
arrives it returns false. SUPER and INFINITY are paid tiers. Live Discover requires INFINITY.
[The upgrade handler](src/app/AppContent.tsx) calls `POST /state/upgrade` to reconcile
entitlements, refreshes the session and reloads State and Profile. The UI uses membership
to choose controls. Authorization remains a server responsibility.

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

A direct `npm run build:prod` runs `postbuild:prod` to validate the file in `dist/.well-known`.
The plain `build` command and CodeBuild’s `--ignore-scripts` invocation skip this hook. The live check requires a direct HTTP 200 response, JSON and the exact approved associations. Each website deployment synchronizes that directory with pruning enabled, so an older release can remove a file introduced later.

## Deployment

The [pipeline stack](infra/pipeline/frontend-pipeline-stack.ts) listens for pushes to
`pushpsood/OneHookClient` on `main` through a CDK-managed GitHub CodeConnection.
CodePipeline V2 uses `SUPERSEDED` execution mode in frontend account `851725215059`
(`ap-south-1`). GitHub Actions runs pull request checks. The pipeline deploys no backend
resources. The member site has one stage, `prod`, with no separate Gamma website.

The adjacent backend’s `infra/config/stages.ts` enables Gamma custom domains in account
`627367419734` and leaves production custom domains disabled in `934140897625`.
Before moving the web app to production APIs, verify those endpoints, add a `prod`
entry in [deployment configuration](src/config/deployment.config.ts), then update the
pipeline’s `VITE_BACKEND_STAGE`, [build assertions](infra/pipeline/buildspecs/production-build.yml)
and [pipeline tests](src/tests/deployment-pipeline.test.ts) together. The introduction’s
[public chat origin](infra/stacks/mr-intro-app.ts) references `BACKEND_DEPLOYMENTS.gamma`
directly and needs a separate decision.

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

The main CDK app pins the frontend account and refuses a conflicting `CDK_DEFAULT_ACCOUNT`.
The certificate is the only stack targeting `us-east-1`.

### AWS pipeline infrastructure

The delivery plane is defined in `infra/pipeline/frontend-pipeline-stack.ts` and its source-controlled
buildspecs in `infra/pipeline/buildspecs/` (`verify.yml`, `production-build.yml`,
`production-deploy.yml`, `smoke.yml`). It provisions:

- A GitHub `AWS::CodeConnections::Connection`; IAM permits `UseConnection` only on its exact ARN,
  the source action fixes `pushpsood/OneHookClient` branch `main`, and the operator grants GitHub App
  access to that repository during setup.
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

The legacy `setup-aws-oidc.sh` utility requires `ALLOW_LEGACY_GITHUB_OIDC=1`. The current
release pipeline uses CodeConnections and does not invoke that script.

## Infrastructure

The two sites and the install redirect use three CloudFront distributions.

- **S3 (ap-south-1)**: hosts the built assets; private, encrypted, versioned and retained on stack
  deletion; read by CloudFront through an Origin Access Identity
- **CloudFront (Global)**: CDN with HTTPS (TLS 1.2 minimum), caching, security headers (HSTS,
  `X-Frame-Options: DENY`, nosniff, referrer policy, `Permissions-Policy`) and access logging. A
  viewer-request CloudFront Function redirects `www` to the apex with a 301 and maps
  `/<route>` to `/<route>/index.html`. Missing objects (S3 404 or 403) return `/404.html` with a
  real 404 status.
- **[Mr.OneHook introduction](infra/stacks/mr-intro-app.ts)** at `mr.onehook.club` uses a separate
  distribution and private versioned bucket with Origin Access Control. The main site redirects
  `/onehook` and `/onehook/` there. The introduction maps `/pricing` to its own HTML and forwards
  only JSON POSTs on `/api/public/product-chat` to the Gamma chatbot over HTTPS, without caching.
  A viewer-request function rejects any supplied Origin other than `https://mr.onehook.club`.
- **`app.onehook.club` smart link** uses a dedicated CloudFront distribution whose viewer-request function
  302-redirects to the App Store or Play Store by User-Agent. Both store links are `null` today
  (`src/config/app-store-links.ts`), so every device goes to `https://onehook.club/login`.
- **Route53**: A + AAAA alias records for CloudFront, in the frontend account's `onehook.club`
  zone (apex, `www`, `app` and `mr`)
- **AWS Certificate Manager (us-east-1)**: CloudFront TLS cert; a dedicated `OneHook-Certificate-prod`
  stack covers `onehook.club` and `*.onehook.club` using DNS validation
- **Mr OneHook chatbot DNS** (`OneHook-ChatbotDns-prod`, `infra/stacks/chatbot-dns-stack.ts`): CNAME
  and `asuid` TXT records for `chatbot.gamma.onehook.club` and `chatbot.onehook.club`, pointing at
  Azure Container Apps for Gamma and an Azure App Service hostname for production

Stage infrastructure is defined in `infra/stacks/frontend-app.ts`, `infra/stacks/frontend-stack.ts`,
`infra/stacks/chatbot-dns-stack.ts` and `infra/stacks/constants.ts`; delivery infrastructure is
defined separately in `infra/pipeline/pipeline-app.ts` and `infra/pipeline/frontend-pipeline-stack.ts`.
Build both sites before synthesizing their CDK apps. CDK reads the assets from the build folders.

```sh
npm run build:prod
npm run build:mr
npm run synth:prod
npx cdk synth --strict --app 'npx tsx infra/stacks/mr-intro-app.ts' --output cdk.out.mr --quiet
```

The pipeline stack has its own `npm run synth:pipeline` command. The direct `npm run deploy:prod` script remains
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
the push for the file before starting an agent. Forced pushes, branch creation and pushes listing
at least 2,048 commits also trigger a check. The job
runs independently of website and chatbot releases and has no production target.

The Azure CLI task uses the `onehook-client-crux-gamma` service connection.
[The publisher](pipelines/publish_crux.py) checks the repository, branch and source commit
before reading or writing `onehookstorageag8rob/codecontext/CRUX.md`. Keep the service
connection scoped to this job and the blob permissions limited to this destination.

The publisher checks the file again against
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
