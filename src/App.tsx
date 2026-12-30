import { resumeRecommendations } from './lib/recommendation-outbox';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BrowserRouter as Router, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAppStore } from './store/app-store';
import { useUserState } from './hooks/use-api';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { LoadingSpinner } from './components/common/LoadingSpinner';
import { ToastProvider } from './components/common/Toast';
import { Login } from './components/auth/Login';
import { AuthSetupWizard } from './components/auth/AuthSetupWizard';
import { RedeemInvite } from './components/auth/RedeemInvite';
import { OnboardingWizard } from './components/onboarding/OnboardingWizard';
import { Landing } from './components/Landing';
import { Privacy } from './components/legal/Privacy';
import { Terms } from './components/legal/Terms';
import { Pricing } from './components/legal/Pricing';
import { Contact } from './components/legal/Contact';
import { Careers } from './components/careers/Careers';
import { Science } from './components/science/Science';
import { Messenger } from './components/messenger/Messenger';
import { NotFound } from './components/common/NotFound';
import { MrOneHookDock } from './components/Chatbot/MrOneHookDock';
import { getCognitoAuth, initializeCognitoAuth } from './lib/cognito-auth';
import { config } from './utils/env.config';
import { AppContent } from './app/AppContent';
import { FinishSetupInAppNotice } from './components/auth/FinishSetupInAppNotice';
import { useRegistrationPrerequisites } from './hooks/use-registration-prerequisites';
import { useRememberedAccountSync } from './hooks/use-remembered-account-sync';
import { useSignOutSync } from './hooks/use-sign-out-sync';
import { memberDestination } from './lib/onboarding-route';
import { ACCOUNT_LOAD_ERROR_COPY, AccountLoadError } from './components/common/AccountLoadError';

if (config.cognitoUserPoolId && config.cognitoClientId) {
  initializeCognitoAuth({
    userPoolId: config.cognitoUserPoolId,
    clientId: config.cognitoClientId,
    identityPoolId: config.cognitoIdentityPoolId,
    region: config.cognitoRegion,
    endpoint: config.cognitoEndpoint,
    cognitoDomain: config.cognitoDomain,
    cognitoRedirectSignIn: config.cognitoRedirectSignIn,
    cognitoRedirectSignOut: config.cognitoRedirectSignOut,
    graphqlEndpoint: config.graphqlUrl,
  });
}

function ProtectedRoute({ children }: { children: ReactNode }) {
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  return isAuthenticated ? <>{children}</> : <Navigate to="/login" replace />;
}

/**
 * Routes that only make sense for signed-out visitors (sign in, redeem invite). If a session
 * already exists, send the user straight into the app — the nested onboarding guard on `/app`
 * still redirects to `/onboarding` when the profile isn't complete.
 */
function GuestOnlyRoute({ children }: { children: ReactNode }) {
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  return isAuthenticated ? <Navigate to="/app" replace /> : <>{children}</>;
}

/**
 * Guards `/app` on the authoritative onboarding state from the State service.
 *
 * <p>Fail-CLOSED by design. This previously read
 * {@code userState?.state === ONBOARDING ? redirect : children}, which let a user straight into the
 * app whenever {@code userState} was null — i.e. while the state was still loading AND, critically,
 * when the user had no state record at all (State never received {@code UserRegistered}, or
 * {@code complete-onboarding} 404'd). A half-onboarded user could therefore browse discovery while
 * the backend still considered them ONBOARDING, which also silently blocks matching: the hook
 * transaction requires {@code current_state IN (AVAILABLE, HOOKED)}.
 *
 * <p>Now the app renders only when the state is KNOWN and explicitly past onboarding. Only an
 * ONBOARDING state or a 404 (no state record) sends the user to the wizard; any other failed read
 * shows a retry screen, because sending an existing member to the wizard bounced them straight back
 * here (lib/onboarding-route.ts).
 */
export function OnboardedRoute({ children }: { children: ReactNode }) {
  const userState = useAppStore((state) => state.userState);
  const { loading, error, refetch } = useUserState();

  switch (memberDestination({ userState, loading, error })) {
    // Don't decide (or flash the app) until the authoritative state has been fetched.
    case 'loading':
      return <LoadingSpinner fullScreen />;
    case 'onboarding':
      return <Navigate to="/onboarding" replace />;
    case 'retry':
      return (
        <AccountLoadError
          title={ACCOUNT_LOAD_ERROR_COPY.stateTitle}
          error={error}
          onRetry={() => void refetch()}
          retrying={loading}
        />
      );
    default:
      return <>{children}</>;
  }
}

/**
 * Guards the onboarding flow. A user who has already completed onboarding (their authoritative
 * connection state from the State service is no longer ONBOARDING) is redirected into the app, so
 * they can't re-open — and accidentally re-submit — the wizard. The authoritative state is fetched
 * if it isn't already in the store, and we wait for it before deciding to avoid flashing the wizard.
 *
 * <p>It ALSO verifies the guarantees that made sign-up app-only. Sign-up is native so that every
 * account starts with a copy of its history key in platform escrow plus this device — two
 * independent holders — and the web app can't create the escrow copy. Letting a half-registered user finish
 * onboarding here would leave that account with one holder on a platform with no escrow: silent until
 * the device is lost, then unrecoverable. So the wizard renders only once those holders exist, and
 * otherwise the user is pointed back to the app. Fail-CLOSED, matching {@link OnboardedRoute}.
 */
export function OnboardingGuard({ children }: { children: ReactNode }) {
  const userState = useAppStore((state) => state.userState);
  const { loading, error, refetch } = useUserState();
  const prerequisites = useRegistrationPrerequisites();
  const destination = memberDestination({ userState, loading, error });

  if (destination === 'loading') {
    return <LoadingSpinner fullScreen />;
  }
  if (destination === 'app') {
    return <Navigate to="/app" replace />;
  }
  // The state could not be read: the wizard would be guessing (and /app would send the member back).
  if (destination === 'retry') {
    return (
      <AccountLoadError
        title={ACCOUNT_LOAD_ERROR_COPY.stateTitle}
        error={error}
        onRetry={() => void refetch()}
        retrying={loading}
      />
    );
  }
  // Don't flash either the wizard or the notice before the account's key state is known.
  if (prerequisites.loading) {
    return <LoadingSpinner fullScreen />;
  }
  if (!prerequisites.satisfied) {
    return (
      <FinishSetupInAppNotice
        missing={prerequisites.missing}
        onRetry={prerequisites.recheck}
        retrying={prerequisites.loading}
        checkFailed={prerequisites.checkFailed}
      />
    );
  }
  return <>{children}</>;
}

function ScrollToTop() {
  const { pathname, hash } = useLocation();
  const previousPath = useRef(pathname);

  useEffect(() => {
    const pageChanged = previousPath.current !== pathname;
    previousPath.current = pathname;
    // A new page always starts at its top. `instant` (not `auto`): the site sets
    // `scroll-behavior: smooth` on <html>, which turns `auto` into a slow animated scroll — from the
    // bottom of a long page that looked as if the link had not navigated at all. When a hash is
    // present the destination page then scrolls itself to that section (e.g. Landing's #get-app).
    if (pageChanged || !hash) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [pathname, hash]);

  return null;
}

export default function App() {
  const owner = useAppStore((state) => state.isAuthenticated ? state.currentUser?.id : undefined);
  useEffect(() => resumeRecommendations(owner), [owner]);
  const setAuthenticated = useAppStore((state) => state.setAuthenticated);
  const [isInitializing, setIsInitializing] = useState(true);
  useRememberedAccountSync();
  useSignOutSync();

  useEffect(() => {
    async function checkAuth() {
      try {
        if (config.cognitoUserPoolId) {
          // Signed out only when there are no tokens or Cognito refuses them; an offline start or a
          // skewed clock keeps the session (CognitoAuthService.hasSession).
          setAuthenticated(await getCognitoAuth().hasSession());
        }
      } catch {
        setAuthenticated(false);
      } finally {
        setIsInitializing(false);
      }
    }

    void checkAuth();
  }, [setAuthenticated]);

  if (isInitializing) {
    return <LoadingSpinner fullScreen />;
  }

  return (
    <ErrorBoundary>
      <ToastProvider>
        <Router>
          <ScrollToTop />
          <MrOneHookDock />
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route
              path="/login"
              element={
                <GuestOnlyRoute>
                  <Login />
                </GuestOnlyRoute>
              }
            />
            <Route
              path="/redeem"
              element={
                <GuestOnlyRoute>
                  <RedeemInvite />
                </GuestOnlyRoute>
              }
            />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/terms" element={<Terms />} />
            <Route path="/pricing" element={<Pricing />} />
            <Route path="/contact" element={<Contact />} />
            <Route path="/careers" element={<Careers />} />
            <Route path="/science" element={<Science />} />
            <Route path="/messenger" element={<Messenger />} />
            <Route
              path="/auth/setup"
              element={
                <ProtectedRoute>
                  <AuthSetupWizard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/onboarding"
              element={
                <ProtectedRoute>
                  <OnboardingGuard>
                    <OnboardingWizard />
                  </OnboardingGuard>
                </ProtectedRoute>
              }
            />
            <Route
              path="/app"
              element={
                <ProtectedRoute>
                  <OnboardedRoute>
                    <AppContent />
                  </OnboardedRoute>
                </ProtectedRoute>
              }
            />
            {/* Unknown URL: a real not-found page (CloudFront serves it with HTTP 404). */}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Router>
      </ToastProvider>
    </ErrorBoundary>
  );
}
