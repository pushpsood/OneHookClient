import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { KeyRound, Loader } from 'lucide-react';
import { RECOVERY_COPY, type PasskeyStoreStep } from '../../lib/account-recovery';
import { UiElement, trackProps } from '../../lib/analytics/analytics';

type StepState = { kind: 'notice'; message: string } | { kind: 'ask'; message: string } | null;

/**
 * The inline step of the second passkey prompt (storing the key in the passkey), rendered on the
 * screen that started the flow, never as a popup:
 *  - `notice`: the reason, shown while the browser's prompt is up;
 *  - `confirm`: the reason with one "Save messages to this passkey" button, for when the browser needs
 *    a new tap first (Safari, or after the sheet was closed). The tap is the activation WebAuthn needs.
 * A pending `confirm` resolves false on "Not now" or when the screen goes away.
 */
export function usePasskeyStorePrompt(): PasskeyStoreStep & { element: ReactNode } {
  const [state, setState] = useState<StepState>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback(
    (message: string) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false);
        resolver.current = resolve;
        setState({ kind: 'ask', message });
      }),
    []
  );

  const notice = useCallback((message: string | null) => {
    setState(message === null ? null : { kind: 'notice', message });
  }, []);

  useEffect(
    () => () => {
      resolver.current?.(false);
      resolver.current = null;
    },
    []
  );

  const finish = (ok: boolean) => {
    const resolve = resolver.current;
    resolver.current = null;
    setState(null);
    resolve?.(ok);
  };

  const element = state && (
    <div
      className="flex items-start gap-3 border border-border rounded-lg p-3 text-left"
      role={state.kind === 'notice' ? 'status' : undefined}
      data-testid="passkey-store-step"
    >
      {state.kind === 'notice' ? (
        <Loader className="w-4 h-4 mt-0.5 text-accent shrink-0 animate-spin" aria-hidden="true" />
      ) : (
        <KeyRound className="w-4 h-4 mt-0.5 text-accent shrink-0" aria-hidden="true" />
      )}
      <div className="space-y-2 min-w-0">
        <p className="text-xs leading-relaxed" data-testid="passkey-store-message">
          {state.message}
        </p>
        {state.kind === 'ask' && (
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => finish(true)}
              {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { value: 'store_key' })}
              className="py-2 px-4 bg-accent text-bg rounded-lg text-xs font-semibold hover:opacity-90"
            >
              {RECOVERY_COPY.saveButton}
            </button>
            <button
              type="button"
              onClick={() => finish(false)}
              {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { action: 'dismiss', value: 'store_key' })}
              className="text-xs underline opacity-70 hover:opacity-100"
            >
              Not now
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return { confirm, notice, element };
}
