import { useEffect, useState } from 'react';
import { PreferencesApi } from '../../api/preferences';
import { isPaidTier, useAppStore } from '../../store/app-store';
import type { UserPreferences } from '../../types';

const choices = [
  ['preferredLanguages', 'Languages'],
  ['interests', 'Interests'],
  ['relationshipType', 'Relationship type'],
  ['wantsKids', 'Children'],
  ['familyPlans', 'Family plans'],
  ['smoking', 'Smoking'],
  ['drinking', 'Drinking'],
  ['exercise', 'Exercise'],
  ['religion', 'Religion'],
  ['educationLevel', 'Education'],
  ['politicalView', 'Politics'],
  ['cannabis', 'Cannabis'],
  ['drugs', 'Drugs'],
] as const;

export function BestFitControls({
  readyUntil,
  refresh,
}: {
  readyUntil?: string;
  refresh: () => void;
}) {
  const member = useAppStore((s) => s.userState);
  const paid = useAppStore(isPaidTier);
  const [goal, setGoal] = useState('');
  const [prefs, setPrefs] = useState<UserPreferences>();
  const [priorities, setPriorities] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const userId = member?.userId;
  const until = readyUntil ? Date.parse(readyUntil) : 0;
  const ready = until > Date.now();
  const blocked =
    !member ||
    member.discoveryPaused ||
    member.activeConnections > 0 ||
    member.unarchiveReserved ||
    member.effectiveCapacity !== 1;
  useEffect(() => {
    if (!userId || ready || !paid || blocked) return;
    let active = true;
    void PreferencesApi.get(userId)
      .then((p) => {
        if (active) setPrefs(p);
      })
      .catch(() => {
        if (active) setError('Could not load optional priorities. You can still set a goal.');
      });
    return () => {
      active = false;
    };
  }, [userId, ready, paid, blocked]);
  const selectable = choices.filter(([key]) => {
    const value = prefs?.[key];
    return (
      paid &&
      !(key === 'wantsKids' && value === 'OPEN') &&
      !prefs?.dealbreakers?.includes(key) &&
      (Array.isArray(value) ? value.length > 0 : Boolean(value))
    );
  });
  async function toggle() {
    if (!userId || saving) return;
    setError('');
    setSaving(true);
    try {
      await PreferencesApi.setIntroductions(
        userId,
        !ready,
        goal || undefined,
        priorities.filter((key) => selectable.some(([field]) => field === key))
      );
      setPriorities([]);
      setGoal('');
      refresh();
    } catch {
      setError(
        'Could not update introductions. Check that your profile is visible and you have a free slot.'
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      className="mx-4 mt-3 rounded-2xl border border-border bg-surface p-4 text-sm"
      aria-label="Best fit introductions"
    >
      <h3 className="font-semibold">{ready ? 'Ready for one conversation' : 'Ready to talk?'}</h3>
      <p className="mt-1 text-text-secondary">
        {ready
          ? 'Ready until ' +
            new Date(until).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) +
            '. Only recent likes from people who also opted in and meet your requirements appear here.'
          : blocked
            ? 'Best fit is available with one free conversation slot and no active or reserved conversation.'
            : 'Opt in for 72 hours. We check both sets of requirements and rank recent likes by your shared preferences. You decide whether to like someone back.'}
      </p>
      {!ready && !blocked && (
        <>
          <label className="mt-3 block text-xs font-medium">
            What are you looking for? (optional)
            <select
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              data-track-exempt="disabled: no web telemetry event for this control, private dating goals stay out of interaction analytics"
              className="mt-1 block w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm"
            >
              <option value="">Leave open</option>
              <option value="PARTNERSHIP">Long-term partnership</option>
              <option value="MARRIAGE">Marriage</option>
              <option value="CASUAL">Casual dating</option>
              <option value="EXPLORING">Still exploring</option>
            </select>
          </label>
          {selectable.length > 0 && (
            <fieldset className="mt-3">
              <legend className="text-xs">Give up to three saved preferences extra weight</legend>
              <div className="flex flex-wrap gap-2 mt-2">
                {selectable.map(([key, label]) => {
                  const active = priorities.includes(key);
                  return (
                    <button
                      type="button"
                      key={key}
                      aria-pressed={active}
                      disabled={!active && priorities.length >= 3}
                      data-track-exempt="disabled: no web telemetry event for this control, personal matching priorities are private"
                      onClick={() =>
                        setPriorities((prev) =>
                          active ? prev.filter((k) => k !== key) : [...prev, key]
                        )
                      }
                      className="rounded-full px-3 py-1 text-xs border border-border aria-pressed:bg-accent aria-pressed:text-bg disabled:opacity-50"
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}
          <p className="mt-3 text-xs text-text-muted">
            Only likes sent during the sender’s current window qualify. People you like can see that
            you both opted in. Your goal and priority choices stay private. You can stop at any
            time. Your other likes stay under the usual sorts.
          </p>
        </>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs">
          {error}
        </p>
      )}
      {(ready || !blocked) && (
        <button
          type="button"
          onClick={toggle}
          disabled={saving}
          data-track-exempt="disabled: no web telemetry event for this control, opt-in status is kept out of interaction analytics"
          className="mt-3 rounded-full bg-accent text-bg font-semibold px-4 py-2 disabled:opacity-50"
        >
          {saving ? 'Saving…' : ready ? 'Stop introductions' : 'I’m ready for 72 hours'}
        </button>
      )}
    </section>
  );
}
