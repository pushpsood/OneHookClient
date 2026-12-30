import { useState } from 'react';
import { useToast } from '../../components/common/Toast';
import { timing, pending } from './commitment-guide';
import { useMatching } from './controls';

export function MatchingOptions({ onChanged }: { onChanged: () => Promise<void> | void }) {
  const { controls, failed, save, refresh } = useMatching();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { showToast } = useToast();

  async function change(patch: { paused?: boolean; unmatchAtExpiry?: boolean }) {
    setBusy(true);
    try {
      await save(patch);
      setConfirm(false);
      if (patch.paused !== undefined) await onChanged();
      showToast(
        patch.paused === undefined
          ? 'Commitment preference saved.'
          : patch.paused
            ? 'Matching paused.'
            : 'Matching resumed.',
        'success'
      );
    } catch {
      showToast('Could not update matching. Check your connection and try again.', 'error');
      void refresh();
    } finally {
      setBusy(false);
    }
  }
  if (!controls && !failed) return null;
  return (
    <section
      aria-label="Matching controls"
      className="border-t border-border pt-4 space-y-4 text-sm"
    >
      {failed && (
        <p role="alert">
          Couldn’t refresh matching settings.{' '}
          <button
            type="button"
            onClick={() => void refresh()}
            className="underline"
            data-track-exempt="disabled: retry matching controls"
          >
            Try again
          </button>
        </p>
      )}
      {controls && (
        <>
          <div className="flex flex-wrap gap-3 items-center justify-between">
            <div className="flex-1 min-w-[11rem]">
              <h4 className="font-semibold">
                {controls.paused ? 'Matching is paused' : 'Take a break'}
              </h4>
              <p className="mt-1 text-xs text-text-secondary leading-relaxed">
                Pause to hide your profile and stop new connections. Your likes, requests and
                conversations stay saved. Existing timers keep running.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void change({ paused: !controls.paused })}
              data-track-exempt="disabled: personal pause setting"
              className="rounded-xl border border-border px-3.5 py-2.5 font-semibold hover:bg-surface-hover disabled:opacity-50"
            >
              {controls.paused ? 'Resume matching' : 'Pause matching'}
            </button>
          </div>
          <div className="space-y-2">
            <label className="block font-semibold" htmlFor="commitment-outcome">
              When the 48 hours end
            </label>
            <select
              id="commitment-outcome"
              className="field-input"
              disabled={busy}
              value={controls.unmatchAtExpiry ? 'unmatch' : 'auto'}
              onChange={() => setConfirm(true)}
              data-track-exempt="disabled: private commitment preference"
            >
              <option value="auto">Automatically commit</option>
              <option value="unmatch">Unmatch</option>
            </select>
            <p className="text-xs text-text-secondary leading-relaxed">
              {timing} Your latest choice is private and applies to this timer and future timers.
            </p>
            <p className="text-xs text-text-secondary leading-relaxed">{pending}</p>
            {confirm && (
              <div
                className="rounded-xl p-3 bg-surface space-y-2"
                role="group"
                aria-label="Confirm commitment preference"
              >
                <p className="text-xs">
                  {controls.unmatchAtExpiry ? 'Allow automatic commitment' : 'Unmatch at expiry'}{' '}
                  for your current uncommitted match and future matches?
                </p>
                <div className="flex justify-end gap-4">
                  <button
                    type="button"
                    disabled={busy}
                    className="text-xs p-2"
                    onClick={() => setConfirm(false)}
                    data-track-exempt="disabled: cancel private setting"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="px-3 py-2 bg-accent text-bg rounded-lg text-xs font-semibold"
                    onClick={() => void change({ unmatchAtExpiry: !controls.unmatchAtExpiry })}
                    data-track-exempt="disabled: save private preference"
                  >
                    Save choice
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
