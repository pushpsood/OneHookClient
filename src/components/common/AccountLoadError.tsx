import { useNavigate } from 'react-router-dom';
import { getCognitoAuth } from '../../lib/cognito-auth';
import { errorMessage } from '../../lib/api-errors';
import { useAppStore } from '../../store/app-store';
import { UiElement, trackProps } from '../../lib/analytics/analytics';

export const ACCOUNT_LOAD_ERROR_COPY = {
  stateTitle: 'We Couldn\u2019t Load Your Account',
  profileTitle: 'We Couldn\u2019t Load Your Profile',
  fallback: 'Something went wrong. Please try again.',
} as const;

interface Props {
  title: string;
  /** The failed read; its text is shown when it has one (never the SDK's "UnknownError"). */
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
}

/**
 * A signed-in member's state or profile could not be read (5xx, timeout, offline). Nothing about the
 * failure says they need onboarding, so they get Try again and Back to Sign In instead of the wizard
 * (lib/onboarding-route.ts).
 */
export function AccountLoadError({ title, error, onRetry, retrying = false }: Props) {
  const navigate = useNavigate();
  const logout = useAppStore((s) => s.logout);

  const signOut = async () => {
    try {
      await getCognitoAuth().logout();
    } catch (e) {
      console.error(e);
    }
    logout();
    navigate('/login');
  };

  return (
    <div className="min-h-dvh bg-bg text-text flex items-center justify-center p-4 sm:p-6">
      <div className="max-w-sm w-full text-center space-y-6" role="alert">
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="text-sm text-text-secondary">{errorMessage(error, ACCOUNT_LOAD_ERROR_COPY.fallback)}</p>
        <button
          type="button"
          onClick={() => void signOut()}
          {...trackProps(UiElement.SETTINGS_SIGN_OUT)}
          className="w-full py-3 bg-accent text-bg text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity cursor-pointer"
        >
          Back to Sign In
        </button>
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          {...trackProps(UiElement.PROFILE_RETRY)}
          className="w-full py-3 border border-border text-sm font-semibold rounded-lg hover:bg-surface-hover transition-colors cursor-pointer disabled:opacity-50"
        >
          Try Again
        </button>
      </div>
    </div>
  );
}
