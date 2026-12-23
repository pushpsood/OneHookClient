# Sign-In and Invite Redemption

How members sign in to the OneHook web client, what happens after sign-in, how sessions are stored
and ended, and why the web cannot create accounts. The summary in
[Authentication and Sessions](../README.md#authentication-and-sessions) is the short version; this
page adds the screen-level flow and troubleshooting.

## Files

| File | Role |
|---|---|
| `src/lib/cognito-auth.ts` | `CognitoAuthService`: configures Amplify and wraps every Cognito call |
| `src/lib/google-identity.ts` | Loads Google Identity Services and returns a Google ID token |
| `src/lib/social-link.ts` | Links Google to a signed-in account (`POST /identity/user/social/link`) |
| `src/components/auth/Login.tsx` | `/login`: identifier, one-time code, password, set/reset password, Google, Apple |
| `src/components/auth/AuthSetupWizard.tsx` | `/auth/setup`: optional email verification, then optional passkey |
| `src/components/auth/RedeemInvite.tsx` | `/redeem`: shows `SignupInAppNotice` while web sign-up is off |
| `src/components/auth/AccountRestricted.tsx`, `src/lib/account-restricted.ts`, `src/api/appeals.ts` | The suspended / banned screen on `/login`: appeal and "Delete my data" |
| `src/lib/under-age.ts`, `src/utils/dob.ts` | The 18+ rule: the date-of-birth `max` and the cancelled sign-up |
| `src/components/auth/FinishSetupInAppNotice.tsx` | Shown at `/onboarding` when native sign-up guarantees are missing |
| `src/config/signup.config.ts` | `WEB_SIGNUP_ENABLED = false` and the app-store links |
| `src/App.tsx` | Calls `initializeCognitoAuth`, checks the session at startup, defines the route guards |
| `src/config/deployment.config.ts`, `src/utils/env.config.ts` | Cognito identifiers, Google client ID and their `VITE_*` overrides |

## Cognito configuration

The user pool ID, app-client ID, Identity Pool ID, region and Google web client ID are public values
checked into the `gamma` entry of `src/config/deployment.config.ts`. Read them there; they change when
the backend pool is recreated. No `.env` is needed. The `VITE_COGNITO_*` and `VITE_GOOGLE_CLIENT_ID`
overrides are listed in [Runtime Configuration](../README.md#runtime-configuration).

`App.tsx` initialises `CognitoAuthService` only when both the user pool ID and client ID are set.
The service calls `Amplify.configure` with:

- `loginWith: { phone: true, email: true }`;
- Hosted UI OAuth (code flow) only when `cognitoDomain`, the sign-in redirect and the sign-out
  redirect are all non-empty. The Gamma entry has an empty `cognitoDomain`, so OAuth is not
  configured (covered by `src/tests/cognito-auth-config.test.ts`);
- the Identity Pool with guest access off, used for Face Liveness credentials;
- the AppSync GraphQL endpoint with `userPool` auth.

The pool itself is defined in OneHookBackend `infra/stacks/shared-stack.ts`: self sign-up disabled;
sign-in aliases for email, phone and `preferred_username` (the Cognito username is an opaque
generated handle); password policy of at least 12 characters with a symbol; app-client flows
`USER_AUTH`, `USER_PASSWORD_AUTH`, `USER_SRP_AUTH` and custom auth; WebAuthn relying party
`onehook.club`. Token lifetimes are in OneHookBackend `infra/config/auth.ts`: 60-minute ID and access
tokens and a 30-day refresh token. The pool definition does not configure MFA.

## Sign-in at `/login`

`/login` is wrapped in `GuestOnlyRoute`, so a signed-in visitor is sent to `/app`.

### Identifier

The member picks **Phone**, **Email** or **Username**:

- **Phone**: `PhoneNumberInput` with a country selector; the value sent to Cognito is E.164.
- **Email**: the trimmed address.
- **Username**: trimmed and lower-cased (`normalizeUsername`). A username has nowhere to send a code,
  so this mode always uses a password.

### One-time code (default for phone and email)

1. `requestOtp(identifier)` calls `signIn` with `authFlowType: 'CUSTOM_WITHOUT_SRP'` and
   `clientMetadata.authStrategy` set to `email` (identifier contains `@`) or `phone`. The backend
   answers with the `CHOOSE_DELIVERY` challenge and sends nothing yet.
2. It then answers that challenge with `{"send":"email"}` or `{"send":"phone"}` (same
   `clientMetadata`). Only now is the code emailed or texted, and the next challenge
   (`PROVIDE_EMAIL_OTP` / `PROVIDE_PHONE_OTP`) asks for it. This answer is not a wrong code.
   The screen switches to the code step. Resend repeats both calls and is disabled for 60 seconds
   after each send.
3. `confirmLogin(code)` calls `confirmSignIn`. On `isSignedIn` or `DONE` the member is signed in.

"Use a different account" calls `logout()` to drop the half-finished sign-in and resets the form.

### Password

"Sign in with password instead" switches phone and email to `loginWithPassword`, which calls
`signIn` with `authFlowType: 'USER_PASSWORD_AUTH'` (the app client allows it: OneHookBackend
`infra/stacks/shared-stack.ts` `authFlows.userPassword`). USER_AUTH is not used for passwords, and the
sign-in screen never asks USER_AUTH which first factors a typed phone or email has: its answers for
an unknown identifier do not look like a real account's, so they showed whether an account exists.
A passkey is tried only for a passkey sign-in the member asks for ("Use a Passkey") or for an account
remembered on this browser, as its 64-hex Cognito username. If Cognito returns a
`CONFIRM_SIGN_IN_WITH_*` step, the code step is shown.

### Set or reset a password

"Forgot your password, or need to set one?" calls `resetPassword` for the current identifier, then
shows a code, new-password and confirm form that calls `confirmResetPassword`. This also lets a
passwordless account set its first password. On success the form returns to the identifier step in
password mode.

### Google

`signInWithGoogle()` does not use the Hosted UI:

1. Google Identity Services returns a Google ID token in the page.
2. `POST /identity/auth/social` (`IdentityApi.authSocial('GOOGLE', token)`) verifies the token and
   returns the linked account's Cognito username, `signInUsername` (`userId` is the `sub`, which
   Cognito does not accept as a username; it is only a fallback). With no linked account it throws
   "No OneHook account is linked to this Google account...".
3. `signIn({ username: signInUsername, authFlowType: 'CUSTOM_WITHOUT_SRP' })` starts custom auth,
   and the FIRST challenge is answered with `{ provider: 'google', token }`. There is no send step,
   so no code goes out.

Google sign-in works only for accounts that already linked Google (from onboarding or account
settings). `VITE_GOOGLE_CLIENT_ID` must match the backend `GOOGLE_CLIENT_ID`, because the backend
pins the token audience. Covered by `src/tests/google-signin.test.ts`.

### Apple

`signInWithApple()` works like Google, without the Hosted UI: Sign in with Apple JS
(`src/lib/apple-identity.ts`) opens Apple in a popup (`AppleID.auth.init({ clientId, scope,
redirectURI, usePopup: true })`, `AppleID.auth.signIn()`), then `authSocial('APPLE', id_token,
code)` returns `signInUsername` and the first challenge is answered with
`{ provider: 'apple', token }`.

Gamma uses the public Services ID `club.onehook.services.gamma` and registered popup return URL
`https://onehook.club`. Configure both in Apple Developer under the **OneHook Gamma** primary app
and deploy the matching Gamma backend audience before releasing this build. The browser must be on
the registered HTTPS origin. Localhost shows the local testing notice. Onboarding and Account
Settings share the authenticated Apple link flow and send the identity token and code together.

For production, add a separate backend deployment entry with its own `appleServicesId` and
`appleRedirectUri`. Group the production service with **OneHook**. Register the final browser
origin after redirects. If the site stays at `www.onehook.club`, use `https://www.onehook.club`.
Align the production Identity and Cognito audiences and Apple code-exchange redirect before switching
the build's backend stage. The local overrides are `VITE_APPLE_SERVICES_ID` and `VITE_APPLE_REDIRECT_URI`.

## After sign-in

Every successful sign-in sets `isAuthenticated` in the store and navigates to `/auth/setup`:

1. **Email** (`AuthSetupWizard`): Identity `POST /identity/user/email/link/request-otp`, then
   `POST /identity/user/email/link` with the emailed code, the same calls as Account settings. The app
   client never writes Cognito attributes itself. Skippable.
2. **Passkey**: `associateWebAuthnCredential`. Skippable. Then `/app`.

Route guards then decide where the member lands:

- `OnboardedRoute` on `/app` sends the member to `/onboarding` only when State says `ONBOARDING` or
  has no record (404). Any other failed State read (5xx, timeout, offline) shows a "Try Again" screen
  (`AccountLoadError`, `src/lib/onboarding-route.ts`); it used to send existing members into the
  wizard, which sent them straight back, in a loop. A failed profile read in the app shell shows the
  same screen.
- `OnboardingGuard` on `/onboarding` sends a member who is past onboarding to `/app`, and shows the
  same retry screen when the State read failed. Otherwise it
  checks `useRegistrationPrerequisites` against `GET /chat/history`: the active history-key epoch
  must have a platform-escrow (`ESCROW`) wrap. If it does not, it shows `FinishSetupInAppNotice`
  ("Finish in the App") instead of the wizard. A passkey PRF wrap is recommended but not required.
- The onboarding "Skip for now" action signs out; see [ONBOARDING_SKIP_LOGOUT.md](./ONBOARDING_SKIP_LOGOUT.md).
- The wizard also offers Delete account on every step (the Settings flow, `src/lib/delete-account.ts`),
  ends the session on `ACCOUNT_CLOSED` like the app shell, and shows State's complete-onboarding gate
  (`BIRTH_DATE_REQUIRED`, `PROFILE_REQUIRED`, `PROFILE_CHECK_UNAVAILABLE`, read from the start of the
  error text because the body `code` is `CONFLICT`). The date-of-birth `max` is today in UTC minus 18
  years. A confirmed under-18 date is sent at once; Profile answers 400 `AGE_REQUIREMENT_NOT_MET` and
  the backend deletes the account, so the wizard forgets the account on this browser, signs out and
  `/login` says "OneHook is for adults (18+) only. Your sign-up was cancelled and nothing was kept."
  (`src/lib/under-age.ts`). Nothing about the refusal is stored.

## Sign-up and invite redemption

Accounts are created only in the native apps (OneHookPlatform). `WEB_SIGNUP_ENABLED` is `false`
because the first device must put the account history key into platform escrow, which a browser
cannot do (rationale in `src/config/signup.config.ts` and OneHookBackend
`docs/account-key-recovery.md`). `/redeem` therefore renders `SignupInAppNotice`: app-store links
(or "coming soon" while a listing is unpublished) and a link back to sign-in. The login page's
"Redeem Invite Code" button leads there. Covered by `src/tests/signup-surface.test.ts`.

`RedeemInvite.tsx` still contains the invite flow the native clients use, unreachable on the web
while the flag is off:

1. `GET /identity/invite/validate/{inviteCode}`
2. `POST /identity/auth/register/phone/request-otp`
3. `POST /identity/auth/register/phone` with phone, code and invite code, then navigate to `/login`.
   A 403 `ACCOUNT_BANNED` / `ACCOUNT_SUSPENDED` with `appealTicket` opens the restricted screen
   (below). A 409 `REGISTRATION_IN_PROGRESS` (a simultaneous registration of the number won) says
   "This number is already being registered. Sign in instead." with a "Sign in" action, instead of
   another try with the same code.

## Suspended or banned accounts

`AccountRestricted` (shown on `/login`) has banned, suspended (with the end date) and ban-ledger
variants. It loads `GetAppealStatus` and offers an appeal (10 to 1000 characters, with a counter),
shows an open appeal or when the member can appeal again (with the last `UPHELD` decision), and
offers "Delete my data" with a confirmation (`RequestDeletionWhileRestricted`). An expired ticket
(401 `APPEAL_TICKET_INVALID`) sends the member back through the code; 409 `NOT_RESTRICTED` says the
restriction was lifted.

| Entry | Ticket |
|---|---|
| Sign-in refusal: Cognito `ACCOUNT_BANNED;ticket=<t>` or `ACCOUNT_SUSPENDED:<untilMs>;ticket=<t>` (`signInRestriction` in `src/lib/existing-account.ts`) | yes, unless the backend could not sign one |
| RegisterPhone 403 (flow behind `WEB_SIGNUP_ENABLED`) | `appealTicket` |
| Mid-session: a member REST route's 403 `signOut: true` (SDK middleware), AppSync `errorInfo.reason`, or the `ACCOUNT_RESTRICTED` notification | no |

Mid-session refusals sign out keeping the message keys (as for `SIGNED_OUT`) and show the screen
without a ticket; "Verify your number" runs a code sign-in, whose refusal carries one. Whether the
screen is about an account (`subjectKind` `USER`: appeal and "Delete my data") or a ban-ledger number
with no account (`LEDGER`: appeal only) comes from `subjectKind` on the RegisterPhone 403 and on
`GetAppealStatus`. Without it the refusal is treated as an account, and a 409 `NO_ACCOUNT` from
"Delete my data" switches to the ledger texts. The ticket is opaque: the app passes it back unchanged
and `src/tests/appeal-ticket-opaque.test.tsx` fails if any source decodes it.

## Sessions and tokens

The app does not store tokens itself. Amplify keeps the Cognito session in its default browser
storage (`localStorage`, keys prefixed `CognitoIdentityServiceProvider.<clientId>`), and
`fetchAuthSession()` refreshes expired tokens with the refresh token. Each API helper reads the
current ID token (falling back to the access token) from `fetchAuthSession()` per request and sends
it as a Bearer header (see [FRONTEND_PRODUCTION.md](./FRONTEND_PRODUCTION.md#backend-integration)).

At startup `App.tsx` calls `CognitoAuthService.hasSession()`: signed in when Amplify has tokens,
unless Cognito definitively refuses them. A failed network call keeps the session. So does a skewed
local clock: when GetUser refuses an access token the browser still thinks is valid ("Access Token
has expired"), `checkSession()` refreshes once (the refresh does not depend on the local clock and
re-measures Amplify's clock drift) and asks again; only a refused refresh is a revoked session. There
is no global 401 handler: if the session cannot be refreshed, requests go out without a token and
fail, and the member is sent to `/login` only when `isAuthenticated` is false on a protected route.

## Sign-out

`CognitoAuthService.logout()` secures and removes this browser's history key, resets the shared
encryption state, then calls Amplify `signOut` (details under
[Authentication and Sessions](../README.md#authentication-and-sessions)). Callers then run the store's
`logout()` to clear profile, state and view passes. The main sign-out (`performLogout` in
`src/app/AppContent.tsx`) asks for confirmation first and then navigates to `/`. Other sign-out
points: the landing page, `SetPasswordCard`, the profile-load error screen and Delete account
(Account settings and onboarding).

Every sign-out announces itself to the browser's other tabs (`src/lib/sign-out-sync.ts`: a
BroadcastChannel, with a localStorage `storage` event as the fallback). Each other tab drops its
in-memory keys and signed-in state (`useSignOutSync`), and the protected routes send it to `/login`,
which says "You've been signed out."

A browser signed out from another device (Sign out, Sign out of all other devices: the `SIGNED_OUT`
notification naming this browser's device, a Chat 401 `SIGNED_OUT`, or AppSync `errorInfo.reason`
`SIGNED_OUT`) runs the same sign-out, keeps its device key, and `/login` says "You were signed out
from another device. Your messages are still on this device; sign in to continue." A removed device
(`DEVICE_REMOVED` naming it, or `DEVICE_REVOKED`) deletes its keys instead and says so. The device
actions themselves are described in the README ("End-to-End Encrypted Chat").

After an account is deleted (on the deleting browser, and on every browser told `ACCOUNT_CLOSED`) the
browser signs out without securing the history key and then removes everything it keeps for the
account (`clearDeletedAccountLocalData` in `src/lib/deleted-account-cleanup.ts`): the device key and
history key in IndexedDB, the "Continue as" entry, every localStorage / sessionStorage key named with
the account's `sub`, Amplify's remembered-device keys and the last known location. The per-browser
storage key and other accounts' data stay. The web app uses no Cache Storage.

## Account settings related to sign-in

- `AccountSettingsCard`: link an email (`/identity/user/email/link/request-otp`, then
  `/identity/user/email/link`), link or unlink Google and Apple, add a passkey (also added as a history-unlock method when
  the browser supports passkey PRF).
- Onboarding: choose a username (`PUT /identity/user/username`) and an optional first password
  (`PUT /identity/user/password`).
- `SetPasswordCard` (Settings): signs the member out so they can use "Forgot your password" on
  `/login`.

## Testing locally

```bash
npm run dev
```

Open `http://localhost:3000/login`. Sign-in uses the Gamma user pool from the checked-in
configuration, so you need a Gamma account created through the native app's invite-gated
registration. Use synthetic test identities only. Creating users directly in the Cognito pool
bypasses Identity registration and the native key setup, and is not covered here.

## Troubleshooting

| Symptom | Cause |
|---|---|
| "Cognito auth service not initialized" | The user pool ID or client ID is empty, so `App.tsx` skipped `initializeCognitoAuth`. Check `deployment.config.ts` and any `.env` overrides. |
| "No OneHook account is linked to this Google account" | The Google identity is not linked. Sign in another way and link Google from account settings. |
| Google sign-in rejected by the backend | `VITE_GOOGLE_CLIENT_ID` does not match the backend `GOOGLE_CLIENT_ID`. |
| Apple sign-in fails immediately | Check the popup, registered return URL and stage-specific Services ID in Apple, Identity and Cognito. |
| New password rejected after reset | The pool requires 12+ characters with a symbol; the form only checks for 8. |
| Username mode has no "Send Code" | Expected: usernames sign in with a password only. |
| Signed in but sent to `/onboarding` | State says `ONBOARDING`, or has no record for the member (404). |
| "We Couldn't Load Your Account" with Try Again | The State read failed for another reason (5xx, timeout, offline). |
| `/onboarding` shows "Finish in the App" | The account's active history-key epoch has no platform-escrow wrap (or no epoch exists); finish sign-up in the native app. |
| `/login` shows "Your account is suspended" / "is banned" | Identity refused the account; see "Suspended or banned accounts". |
| `/login` says the sign-up was cancelled (18+) | The date of birth was under 18 in UTC; the account was deleted. |

## See also

- [README: Authentication and Sessions](../README.md#authentication-and-sessions)
- [README: End-to-End Encrypted Chat](../README.md#end-to-end-encrypted-chat-web) (history key and sign-out hygiene)
- [FRONTEND_PRODUCTION.md](./FRONTEND_PRODUCTION.md)
- OneHookBackend `packages/identity/README.md` and `docs/account-key-recovery.md`
