/**
 * Public deployment configuration bundled into the browser application.
 *
 * Nothing in this file is a secret: Vite emits these values into static JavaScript. Cognito pool,
 * app-client and identity-pool IDs are public routing identifiers; authorization remains enforced
 * by Cognito, JWT validation and IAM policies.
 *
 * Local development and the production site (onehook.club) both intentionally use the `gamma`
 * backend entry until the backend production rollout is complete. Add a `prod` entry and change the
 * production build selector only after that backend has been deployed and validated.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface BackendDeploymentConfig {
  readonly apiBaseUrl: string;
  readonly graphqlUrl: string;
  readonly chatbotUrl: string;
  readonly cognitoRegion: string;
  readonly cognitoUserPoolId: string;
  readonly cognitoClientId: string;
  readonly cognitoIdentityPoolId: string;
  readonly cognitoDomain: string;
  /**
   * Google OAuth 2.0 web client ID used to obtain an identity token for social sign-in. Public by
   * design, and it MUST match the backend's `GOOGLE_CLIENT_ID`: the Cognito custom-auth trigger
   * pins the token's `aud` to that value, so a mismatch is rejected.
   */
  readonly googleClientId: string;
  /**
   * Google web client used instead of `googleClientId` by the PRODUCTION build (the onehook.club site)
   * while that site still signs in to this stage. Needed because a stage's own web client only allows
   * that stage's origins (gamma: localhost). Optional; must also be in the backend's allowlist.
   */
  readonly hostedSiteGoogleClientId?: string;
  /**
   * Sign in with Apple JS Services ID for the web (lib/apple-identity.ts). Public by design, and it
   * MUST be one of the backend's `APPLE_CLIENT_ID` audiences, or the trigger rejects the token.
   * Optional: while no Services ID is registered for the site, Sign in with Apple on the web says it
   * is not set up yet.
   */
  readonly appleServicesId?: string;
  /** Exact registered HTTPS return URL for this stage's Apple popup. */
  readonly appleRedirectUri?: string;
  /**
   * Base URL of the admin portal's PUBLIC member-facing moderation surfaces (evidence presign /
   * complete). Member-JWT authenticated via the portal gateway; see OneHookAdminPortal
   * features/moderation README. The `{stage}` segment is baked per-stage here (same convention as
   * `apiBaseUrl`) so it is never hardcoded in the report feature.
   */
  readonly portalModerationBaseUrl: string;
  readonly enableAnalytics: boolean;
  readonly enableDebug: boolean;
  readonly requestTimeoutMs: number;
  readonly logLevel: LogLevel;
}

export const BACKEND_DEPLOYMENTS = {
  gamma: {
    // Custom domains active after DNS delegation - 2026-09-14
    apiBaseUrl: 'https://api.gamma.onehook.club',
    graphqlUrl: 'https://graphql.api.gamma.onehook.club/graphql',
    // Mr OneHook AI chatbot (Azure) behind its custom domain; prod is https://chatbot.onehook.club.
    chatbotUrl: 'https://chatbot.gamma.onehook.club',
    cognitoRegion: 'ap-south-1',
    // Fresh deployment 2026-09-14 - new Cognito user pool after backend rebuild
    cognitoUserPoolId: 'ap-south-1_7cHT1Kxr6',
    cognitoClientId: '4h10ahqrnoqt7755cofj2dq9eo',
    // OneHook-Shared-gamma output `LivenessIdentityPoolId` (recreated by the 2026-09-14 rebuild).
    cognitoIdentityPoolId: 'ap-south-1:96055816-0ada-487f-86a1-58577bdebb25',
    // No Cognito Hosted UI domain is provisioned yet; direct password/OTP/WebAuthn auth still works.
    cognitoDomain: '',
    // "OneHook Gamma Web" (project 755336933530): authorized origins http://localhost:3000 and
    // http://localhost only. Mirrors OneHookBackend infra/config/auth.ts (gamma).
    googleClientId: '755336933530-3rbbfpj6ud1rb53s5qdm8jcepk66i58l.apps.googleusercontent.com',
    // The onehook.club production build still signs in to gamma until prod launches, with the old
    // project's web client (the only one that allows the onehook.club origin).
    // TODO(prod-launch): remove when onehook.club moves to the prod entry.
    hostedSiteGoogleClientId: '187849624492-jmmc973assosfgv3aaevh8fts2h0mtlr.apps.googleusercontent.com',
    // Match the Gamma Services ID in OneHookBackend. A future prod entry owns its own pair.
    appleServicesId: 'club.onehook.services.gamma',
    appleRedirectUri: 'https://onehook.club',
    // Admin portal public moderation gateway for this stage (member-JWT): evidence presign/complete
    // route under /api/p/{service}/{stage}/{feature}. {service}=onehook, {feature}=moderation.
    portalModerationBaseUrl: 'https://admin.onehook.club/api/p/onehook/gamma/moderation',
    enableAnalytics: false,
    enableDebug: false,
    requestTimeoutMs: 30_000,
    logLevel: 'error',
  },
} as const satisfies Record<string, BackendDeploymentConfig>;

export type BackendStage = keyof typeof BACKEND_DEPLOYMENTS;
export const DEFAULT_BACKEND_STAGE: BackendStage = 'gamma';

export function getBackendDeploymentConfig(stage?: string): BackendDeploymentConfig {
  const requested = (stage?.trim() || DEFAULT_BACKEND_STAGE) as BackendStage;
  const config = BACKEND_DEPLOYMENTS[requested];
  if (!config) {
    throw new Error(
      `Unknown frontend backend stage "${stage}". Available stages: ${Object.keys(
        BACKEND_DEPLOYMENTS
      ).join(', ')}.`
    );
  }
  return config;
}
