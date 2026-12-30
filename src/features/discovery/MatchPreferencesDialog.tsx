import { useMatching } from '../matching/controls';
import { MatchingFilters } from '../matching/MatchingFilters';
import { errorStatus } from '../../lib/api-errors';
import type { UserPreferences } from '../../types';
import React, { useEffect, useState } from 'react';
import * as Slider from '@radix-ui/react-slider';
import { MIN_AGE, MAX_AGE } from '../../utils/dob';
import { SlidersHorizontal, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { isPaidSubscriptionTier, subscriptionTierDisplayName as tierName } from 'onehook-api-client/membership';
import { SubscriptionTier } from '../../types';
import { usePreferences } from '../../hooks/use-api';
import { useAppStore } from '../../store/app-store';
import { useToast } from '../../components/common/Toast';
import { LockIcon, UpgradeDialog } from '../../components/common/LockedFeature';
import { SuggestionsSection } from '../profile/CurrentSuggestionCard';
import { TraditionsSection } from '../profile/TraditionsSection';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { trackProps, trackUi, UiElement } from '../../lib/analytics/analytics';

const showMeOptions = [
  ['MALE', 'Men'],
  ['FEMALE', 'Women'],
  ['NON_BINARY', 'Non-binary'],
] as const;

interface MatchPreferencesDialogProps {
  open: boolean;
  onClose: () => void;
  userId?: string;
  onSaved?: () => void;
}

/**
 * Centered Discovery Preferences sheet (replaces embedding match filters inside ProfileView).
 */
export function MatchPreferencesDialog({
  open,
  onClose,
  userId,
  onSaved,
}: MatchPreferencesDialogProps) {
  const userState = useAppStore((s) => s.userState);
  const { showToast } = useToast();
  const { controls } = useMatching();
  const [draft, setDraft] = useState<UserPreferences>();
  const { prefs, loading, saving, error, save: savePreferences, refetch } = usePreferences(userId, open);
  const paid = isPaidSubscriptionTier(userState?.subscriptionTier);
  const cap = paid ? 500 : 100;
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [maxDistanceKm, setMaxDistanceKm] = useState<number | null>(null);
  const [minAge, setMinAge] = useState('');
  const [maxAge, setMaxAge] = useState('');
  const [genders, setGenders] = useState<string[]>([]);
  useEffect(() => setDraft(prefs ?? undefined), [prefs]);
  const complete = (!controls || prefs?.preferenceVersion !== undefined) && prefs?.minAge != null && prefs.maxAge != null && prefs.maxDistanceKm != null;
  const ready = (!controls || draft?.preferenceVersion !== undefined) && complete && !error && !loading && maxDistanceKm != null;

  useEffect(() => {
    setShowUpgrade(false);
    setMaxDistanceKm(prefs?.maxDistanceKm == null ? null : Math.min(cap, Math.max(1, prefs.maxDistanceKm)));
    setMinAge(prefs?.minAge?.toString() ?? '');
    setMaxAge(prefs?.maxAge?.toString() ?? '');
  }, [cap, prefs?.minAge, prefs?.maxAge, prefs?.maxDistanceKm]);

  useEffect(() => {
    setGenders(prefs?.interestedInGenders ?? []);
  }, [prefs?.interestedInGenders]);

  // PreferenceEntitlementPolicy allows equal endpoints. Preserve incomplete typed edits
  // for validation, without passing an invalid range to the slider.
  const nextMinAge = Number(minAge);
  const nextMaxAge = Number(maxAge);
  const validAges = Number.isInteger(nextMinAge) && Number.isInteger(nextMaxAge) &&
    nextMinAge >= MIN_AGE && nextMaxAge <= MAX_AGE && nextMinAge <= nextMaxAge;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || saving) return;
    if (!validAges) {
      showToast(`Enter ages from ${MIN_AGE} to ${MAX_AGE} in ascending order.`, 'error');
      return;
    }
    if (!prefs || (controls && draft?.preferenceVersion === undefined)) return;
    if (controls && draft?.minHeight && draft?.maxHeight && draft.minHeight > draft.maxHeight) {
      showToast('Minimum height cannot exceed maximum height.', 'error');
      return;
    }
    try {
      await savePreferences({
        ...(controls ? draft : {}),
        maxDistanceKm,
        minAge: nextMinAge,
        maxAge: nextMaxAge,
        interestedInGenders: genders.length ? genders : undefined,
      });
      showToast('Match preferences saved.', 'success');
      onSaved?.();
      onClose();
    } catch (err) {
      showToast(errorStatus(err) === 409 ? 'Preferences changed on another device. Review the refreshed choices before saving.' : "Couldn’t save match preferences. Please try again.", 'error');
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[70] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 md:p-6"
          onClick={onClose}
          data-track-exempt="backdrop: click-away that closes the discovery match preferences modal; explicit close button is tracked below."
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="match-preferences-title"
            className="w-full max-w-lg bg-surface-card text-text border border-border shadow-2xl max-h-[90dvh] flex flex-col rounded-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            data-track-exempt="backdrop: modal container; stops backdrop dismissal, not an interactive control."
          >
            <div className="p-4 sm:p-6 border-b border-border flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <SlidersHorizontal className={`${ICON_SECTION.section.headingIcon} text-accent shrink-0`} aria-hidden="true" />
                <div className="min-w-0">
                  <h3 id="match-preferences-title" className="text-lg font-bold tracking-tight truncate">
                    Match Preferences
                  </h3>
                  <p className="text-xs text-text-secondary">Tune who appears in your Discovery deck.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close match preferences"
                data-track-exempt="disabled: pending telemetry web parity enablement for discover.preferences_open"
                className={ICON_SECTION.modalHeader.button}
              >
                <X className={ICON_SECTION.modalHeader.icon} />
              </button>
            </div>

            <form onSubmit={handleSave} className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-5">
              {loading ? (
                <p className="text-xs text-text-secondary py-6 text-center">Loading preferences…</p>
              ) : error || !complete ? (
                <div role="alert" className="text-sm space-y-3">
                  <p>Couldn’t load your preferences. Your saved settings are unchanged.</p>
                  <button type="button" className="font-semibold text-accent" {...trackProps(UiElement.PROFILE_RETRY)}
                    onClick={() => void refetch()}>Retry</button>
                </div>
              ) : ready && (
                <>
                  <fieldset className="space-y-3">
                    <legend className="text-sm font-semibold">Distance</legend>
                    <label className="block text-xs text-text-secondary">
                      Max distance: {maxDistanceKm} km
                      <input type="range" min={1} max={cap} step={1} value={maxDistanceKm}
                        aria-label="Max distance" aria-valuetext={`${maxDistanceKm} km`}
                        onChange={(e) => setMaxDistanceKm(e.target.valueAsNumber)}
                        className="block w-full h-8 accent-accent cursor-pointer" />
                    </label>
                    {!paid && (
                      <button type="button" {...trackProps(UiElement.PREFERENCES_LOCKED_FILTER_TAP)}
                        className="w-full text-left border border-dashed border-border rounded-xl p-3 space-y-1"
                        onClick={() => setShowUpgrade(true)}>
                        <span className="flex items-center gap-2 text-xs font-semibold"><LockIcon /> Go farther with Super</span>
                        <span className="block text-xs text-text-secondary">Search up to 500 km.</span>
                      </button>
                    )}
                  </fieldset>
                  <fieldset className="grid min-w-0 grid-cols-2 gap-x-3">
                    <legend className="text-sm font-semibold">Age range</legend>
                    <Slider.Root
                      className="relative col-span-2 flex h-11 w-full touch-none select-none items-center cursor-pointer"
                      min={MIN_AGE} max={MAX_AGE} step={1} minStepsBetweenThumbs={0}
                      value={validAges ? [nextMinAge, nextMaxAge] : [prefs.minAge!, prefs.maxAge!]}
                      onValueChange={([min, max]) => { setMinAge(String(min)); setMaxAge(String(max)); }}
                    >
                      <Slider.Track className="relative h-1.5 grow rounded-full bg-border">
                        <Slider.Range className="absolute h-full rounded-full bg-accent" />
                      </Slider.Track>
                      {['Minimum age', 'Maximum age'].map(label => (
                        <Slider.Thumb key={label} aria-label={label}
                          className="block size-5 rounded-full border-[3px] border-accent bg-surface-card shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" />
                      ))}
                    </Slider.Root>
                    <label className="block space-y-1.5">
                      <span className="text-[11px] font-semibold text-text-secondary block">Min age</span>
                      <input type="number" required min={MIN_AGE} max={MAX_AGE} value={minAge}
                        onChange={(e) => setMinAge(e.target.value)} className="field-input rounded-xl tabular-nums" />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-[11px] font-semibold text-text-secondary block">Max age</span>
                      <input type="number" required min={MIN_AGE} max={MAX_AGE} value={maxAge}
                        onChange={(e) => setMaxAge(e.target.value)} className="field-input rounded-xl tabular-nums" />
                    </label>
                  </fieldset>

                  <fieldset className="space-y-2">
                    <legend className="text-sm font-semibold">Show me</legend>
                    <div className="flex flex-wrap gap-2">
                      {showMeOptions.map(([value, label]) => {
                        const selected = genders.includes(value);
                        return (
                          <label key={value} className={`flex-1 cursor-pointer rounded-xl border px-2 py-3 text-center text-xs font-semibold whitespace-nowrap focus-within:ring-2 focus-within:ring-accent ${selected ? 'border-accent text-accent bg-accent/10' : 'border-border text-text-secondary'}`}>
                            <input type="checkbox" className="sr-only" checked={selected}
                              onChange={() => setGenders(selected ? genders.filter(g => g !== value) : [...genders, value])} />
                            {label}
                          </label>
                        );
                      })}
                    </div>
                    {genders.length === 0 && <p className="text-xs text-text-secondary">No gender filter applied.</p>}
                    {controls && <p className="text-xs text-text-secondary">
                      Age, selected genders and distance always apply. Both people must meet each other’s requirements.
                    </p>}
                  </fieldset>

                  {controls && draft && <MatchingFilters prefs={draft} paid={paid} onChange={setDraft} />}
                  <HidePastHooksPreference
                    tier={userState?.subscriptionTier}
                    value={Boolean((controls ? draft : prefs)?.hidePastHooks)}
                    onChange={async (next) => {
                      try {
                        if (controls && draft) setDraft({...draft, hidePastHooks: next});
                        else await savePreferences({ hidePastHooks: next });
                      } catch {
                        showToast('Could not save that preference. Please try again.', 'error');
                      }
                    }}
                  />

                  <SuggestionsSection paid={paid} />

                  <TraditionsSection />
                </>
              )}

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-border">
                <button
                  type="button"
                  onClick={onClose}
                  data-track-exempt="disabled: pending telemetry web parity enablement for discover.preferences_open"
                  className="px-4 py-2.5 text-xs font-semibold border border-border rounded-xl text-text hover:bg-surface-hover transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || !ready}
                  data-track-exempt="disabled: pending telemetry web parity enablement for preferences.save"
                  className="px-5 py-2.5 text-xs font-semibold bg-accent text-bg rounded-xl hover:opacity-90 transition-opacity disabled:opacity-40 cursor-pointer"
                >
                  {saving ? 'Saving…' : 'Save preferences'}
                </button>
              </div>
            </form>
            {showUpgrade && !paid && (
              <UpgradeDialog feature="Go farther with Super" detail="Search up to 500 km."
                tierName={tierName(SubscriptionTier.SUPER)} element={UiElement.PREFERENCES_UPGRADE_OPEN}
                onClose={() => setShowUpgrade(false)} />
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * INFINITY-only history filter (R26, E39): "Hide people I've hooked with before".
 */
function HidePastHooksPreference({
  tier,
  value,
  onChange,
}: {
  tier?: SubscriptionTier;
  value: boolean;
  onChange: (next: boolean) => Promise<void>;
}) {
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const label = 'Hide people I’ve hooked with before';
  const detail = 'Discover never shows you anyone you have been hooked with, even after the 30-day pause ends.';
  if (tier !== SubscriptionTier.INFINITY) {
    return (
      <div className="space-y-2" data-testid="hide-past-hooks-locked">
        <button
          type="button"
          onClick={() => setUpgradeOpen(true)}
          {...trackProps(UiElement.PREFERENCES_LOCKED_FILTER_TAP)}
          className="w-full text-left border border-dashed border-border rounded-xl p-3 space-y-1 cursor-pointer opacity-80"
          aria-label={`${label}, locked`}
        >
          <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.2em] font-black opacity-60">
            <LockIcon /> {label}
          </span>
          <span className="block text-xs text-text-secondary">{detail}</span>
        </button>
        {upgradeOpen && (
          <UpgradeDialog
            feature={label}
            detail={detail}
            tierName={tierName(SubscriptionTier.INFINITY)}
            element={UiElement.PREFERENCES_UPGRADE_OPEN}
            onClose={() => setUpgradeOpen(false)}
          />
        )}
      </div>
    );
  }
  return (
    <label className="flex items-start justify-between gap-4 border border-border rounded-xl p-3.5 cursor-pointer" data-testid="hide-past-hooks">
      <span className="space-y-1">
        <span className="block text-[10px] uppercase tracking-[0.2em] font-black opacity-60">{label}</span>
        <span className="block text-xs text-text-secondary">{detail}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        className="mt-1 w-5 h-5 accent-current shrink-0"
        checked={value}
        disabled={saving}
        aria-checked={value}
        onChange={async (e) => {
          const next = e.target.checked;
          trackUi(UiElement.PREFERENCES_HIDE_PAST_HOOKS_TOGGLE, { value: next ? 'on' : 'off' });
          setSaving(true);
          try {
            await onChange(next);
          } finally {
            setSaving(false);
          }
        }}
      />
    </label>
  );
}
