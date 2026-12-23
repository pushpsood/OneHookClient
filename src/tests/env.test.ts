import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEnvConfig, detectEnvironment } from '../utils/env.config';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/**
 * Blank every supported local override so a developer's ignored `.env` cannot influence these
 * committed tests. Blank overrides intentionally fall back to the checked-in deployment config.
 */
function stubBlankOverrides(): void {
  for (const key of [
    'VITE_BACKEND_STAGE',
    'VITE_API_BASE_URL',
    'VITE_GRAPHQL_URL',
    'VITE_CHATBOT_URL',
    'VITE_COGNITO_REGION',
    'VITE_COGNITO_USER_POOL_ID',
    'VITE_COGNITO_CLIENT_ID',
    'VITE_COGNITO_IDENTITY_POOL_ID',
    'VITE_COGNITO_ENDPOINT',
    'VITE_COGNITO_DOMAIN',
    'VITE_COGNITO_REDIRECT_SIGN_IN',
    'VITE_COGNITO_REDIRECT_SIGN_OUT',
    'VITE_GOOGLE_CLIENT_ID',
    'VITE_APPLE_SERVICES_ID',
    'VITE_APPLE_REDIRECT_URI',
    'VITE_ENABLE_ANALYTICS',
    'VITE_ENABLE_DEBUG',
    'VITE_API_TIMEOUT_MS',
    'VITE_LOG_LEVEL',
  ]) {
    vi.stubEnv(key, '');
  }
}

describe('env config', () => {
  it('selects only the registered Apple origin for this backend and preserves exact URL overrides', () => {
    stubBlankOverrides();
    for (const origin of ['http://localhost:3000', 'https://www.onehook.club', 'https://preview.onehook.club']) {
      vi.stubGlobal('window', { location: { origin } });
      expect(createEnvConfig('production').appleServicesId).toBe('');
    }
    vi.stubGlobal('window', { location: { origin: 'https://onehook.club' } });
    expect(createEnvConfig('production')).toMatchObject({
      appleServicesId: 'club.onehook.services.gamma', appleRedirectUri: 'https://onehook.club',
    });
    vi.stubGlobal('window', { location: { origin: 'https://www.onehook.club' } });
    vi.stubEnv('VITE_APPLE_SERVICES_ID', 'test.production');
    vi.stubEnv('VITE_APPLE_REDIRECT_URI', 'https://www.onehook.club/');
    expect(createEnvConfig('production')).toMatchObject({
      appleServicesId: 'test.production', appleRedirectUri: 'https://www.onehook.club/',
    });
  });

  it('uses the checked-in Gamma backend config when no local overrides are present', () => {
    stubBlankOverrides();

    const config = createEnvConfig('production');

    expect(config.backendStage).toBe('gamma');
    expect(config.apiBaseUrl).toBe('https://api.gamma.onehook.club');
    expect(config.graphqlUrl).toBe('https://graphql.api.gamma.onehook.club/graphql');
    expect(config.cognitoRegion).toBe('ap-south-1');
    expect(config.cognitoUserPoolId).toBe('ap-south-1_7cHT1Kxr6');
    expect(config.cognitoClientId).toBe('4h10ahqrnoqt7755cofj2dq9eo');
    expect(config.cognitoIdentityPoolId).toBe(
      'ap-south-1:96055816-0ada-487f-86a1-58577bdebb25'
    );
    expect(config.cognitoEndpoint).toBe('https://cognito-idp.ap-south-1.amazonaws.com');
    // The production build (onehook.club) keeps the old web client until prod launches: the new gamma
    // web client only allows localhost. Both are in the backend's gamma allowlist.
    expect(config.googleClientId).toBe(
      '187849624492-jmmc973assosfgv3aaevh8fts2h0mtlr.apps.googleusercontent.com'
    );
    // The backend holds no secret for that old client, so linking cannot use the revocable code flow.
    expect(config.googleLinkUsesCodeFlow).toBe(false);
    expect(config.enableAnalytics).toBe(false);
    expect(config.enableDebug).toBe(false);
    expect(config.requestTimeoutMs).toBe(30_000);
    expect(config.logLevel).toBe('error');
    expect(config.isProduction).toBe(true);
    expect(config).not.toHaveProperty('wsUrl');
  });

  it('uses the gamma Google web client on localhost (development builds)', () => {
    stubBlankOverrides();

    const config = createEnvConfig('development');

    expect(config.backendStage).toBe('gamma');
    expect(config.googleClientId).toBe(
      '755336933530-3rbbfpj6ud1rb53s5qdm8jcepk66i58l.apps.googleusercontent.com'
    );
    expect(config.googleLinkUsesCodeFlow).toBe(true);
  });

  it('accepts explicit local overrides and strips trailing URL slashes', () => {
    stubBlankOverrides();
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.local.example/');
    vi.stubEnv('VITE_GRAPHQL_URL', 'https://graphql.local.example/graphql/');
    vi.stubEnv('VITE_ENABLE_ANALYTICS', 'true');
    vi.stubEnv('VITE_ENABLE_DEBUG', 'true');
    vi.stubEnv('VITE_API_TIMEOUT_MS', '45000');
    vi.stubEnv('VITE_LOG_LEVEL', 'warn');

    const config = createEnvConfig('development');

    expect(config.apiBaseUrl).toBe('https://api.local.example');
    expect(config.graphqlUrl).toBe('https://graphql.local.example/graphql');
    expect(config.enableAnalytics).toBe(true);
    expect(config.enableDebug).toBe(true);
    expect(config.requestTimeoutMs).toBe(45_000);
    expect(config.logLevel).toBe('warn');
    expect(config.isDevelopment).toBe(true);
  });

  it('fails loudly for an unknown checked-in backend stage', () => {
    stubBlankOverrides();
    vi.stubEnv('VITE_BACKEND_STAGE', 'production');

    expect(() => createEnvConfig('production')).toThrow(
      'Unknown frontend backend stage "production". Available stages: gamma.'
    );
  });

  it('fails loudly for an invalid explicit local override', () => {
    stubBlankOverrides();
    vi.stubEnv('VITE_ENABLE_DEBUG', 'sometimes');

    expect(() => createEnvConfig('development')).toThrow(
      'Invalid boolean value for VITE_ENABLE_DEBUG: sometimes'
    );
  });

  it('detects development from localhost hostnames', () => {
    vi.stubEnv('VITE_APP_ENV', '');
    vi.stubEnv('MODE', 'test');
    vi.stubGlobal('window', {
      location: { hostname: 'localhost' },
    } as unknown as Window & typeof globalThis);

    expect(detectEnvironment()).toBe('development');
  });

  it('falls back to production for unknown public hosts', () => {
    vi.stubEnv('VITE_APP_ENV', '');
    vi.stubEnv('MODE', 'test');
    vi.stubGlobal('window', {
      location: { hostname: 'app.onehook.club' },
    } as unknown as Window & typeof globalThis);

    expect(detectEnvironment()).toBe('production');
  });
});
