import { useCallback, useRef, useState, type ReactNode } from 'react';
import { KeyRound } from 'lucide-react';
import { ModalDialog } from '../common/ModalDialog';
import { UiElement, trackProps } from '../../lib/analytics/analytics';

/**
 * The short explanation shown before the second passkey prompt (storing the key in the passkey), or
 * before reusing a passkey the provider already has. "Continue" is the user gesture that starts the
 * prompt, which Safari requires.
 */
export function usePasskeyStorePrompt(): { confirm: (message: string) => Promise<boolean>; element: ReactNode } {
  const [message, setMessage] = useState<string | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback(
    (text: string) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false);
        resolver.current = resolve;
        setMessage(text);
      }),
    []
  );

  const finish = (ok: boolean) => {
    const resolve = resolver.current;
    resolver.current = null;
    setMessage(null);
    resolve?.(ok);
  };

  const element = (
    <ModalDialog
      open={message !== null}
      onClose={() => finish(false)}
      labelledBy="passkey-store-title"
      className="w-full max-w-sm rounded-2xl bg-surface-card border border-border p-6 space-y-4 shadow-2xl"
    >
      <div className="flex items-start gap-3">
        <KeyRound className="w-5 h-5 mt-0.5 text-accent shrink-0" aria-hidden="true" />
        <div className="space-y-2">
          <h3 id="passkey-store-title" className="text-sm font-semibold text-text">
            Save your messages to your passkey
          </h3>
          <p className="text-xs text-text-secondary leading-relaxed" data-testid="passkey-store-message">
            {message}
          </p>
        </div>
      </div>
      <div className="flex justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={() => finish(false)}
          {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { action: 'dismiss', value: 'store_key' })}
          className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover"
        >
          Not now
        </button>
        <button
          type="button"
          onClick={() => finish(true)}
          {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { value: 'store_key' })}
          className="px-4 py-2 bg-accent text-bg rounded-lg text-xs font-semibold hover:opacity-90"
        >
          Continue
        </button>
      </div>
    </ModalDialog>
  );

  return { confirm, element };
}
