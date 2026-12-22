import { useState } from 'react';
import type { UserPreferences } from '../../types';
import {
  GENDER_OPTIONS,
  RELATIONSHIP_OPTIONS,
  WANTS_KIDS_OPTIONS,
  FAMILY_PLANS_OPTIONS,
  SMOKING_OPTIONS,
  DRINKING_OPTIONS,
  RELIGION_OPTIONS,
  STAR_SIGNS,
  INTEREST_ENUM_MAP,
  LANGUAGE_PRESETS,
} from '../profile/choice-options';

const choices = (entries: Record<string, string>) =>
  Object.entries(entries).map(([value, label]) => ({ value, label }));
const substances = choices({ NEVER: 'Never', SOCIALLY: 'Socially', REGULARLY: 'Regularly' });
const fields = [
  [
    'datingGoal',
    'Dating intention',
    choices({
      MARRIAGE: 'Marriage',
      PARTNERSHIP: 'Long-term partnership',
      CASUAL: 'Casual dating',
      EXPLORING: 'Still exploring',
    }),
  ],
  ['relationshipType', 'Relationship structure', RELATIONSHIP_OPTIONS],
  ['wantsKids', 'Children', WANTS_KIDS_OPTIONS.filter((o) => o.value !== 'OPEN')],
  ['familyPlans', 'Family plans', FAMILY_PLANS_OPTIONS],
  ['smoking', 'Smoking', SMOKING_OPTIONS],
  ['drinking', 'Drinking', DRINKING_OPTIONS],
  ['exercise', 'Exercise', choices({ ACTIVE: 'Active', SOMETIMES: 'Sometimes', NEVER: 'Never' })],
  ['religion', 'Religion', RELIGION_OPTIONS],
  [
    'educationLevel',
    'Education',
    choices({
      HIGH_SCHOOL: 'High school',
      IN_COLLEGE: 'In college',
      BACHELORS: 'Bachelor’s',
      MASTERS: 'Master’s',
      PHD: 'PhD',
      OTHER: 'Other',
    }),
  ],
  [
    'politicalView',
    'Politics',
    choices({
      LIBERAL: 'Liberal',
      MODERATE: 'Moderate',
      CONSERVATIVE: 'Conservative',
      APOLITICAL: 'Apolitical',
      OTHER: 'Other',
    }),
  ],
  ['cannabis', 'Cannabis', substances],
  ['drugs', 'Drugs', substances],
  ['starSigns', 'Star signs', STAR_SIGNS],
  ['preferredLanguages', 'Languages', LANGUAGE_PRESETS],
  [
    'interests',
    'Interests',
    choices(
      Object.fromEntries(
        [...new Set(Object.values(INTEREST_ENUM_MAP))].map((i) => [
          i,
          i[0] + i.slice(1).toLowerCase(),
        ])
      )
    ),
  ],
  ['minHeight', 'Minimum height (cm)', []],
  ['maxHeight', 'Maximum height (cm)', []],
] as const;
type Key = (typeof fields)[number][0];
const explicit = [
  ['verifiedOnly', 'Verified profiles only'],
  ['requirePhoto', 'Profiles with photos only'],
  ['requireBio', 'Profiles with a bio only'],
  ['requireRecentlyActive', 'Recently active only'],
] as const;
const remove = (items: string[] | undefined, key: string) => (items ?? []).filter((v) => v !== key);
const toggle = (items: string[] | undefined, key: string) =>
  items?.includes(key) ? remove(items, key) : [...(items ?? []), key];
function selected(p: UserPreferences, key: Key) {
  if (key === 'minHeight' || key === 'maxHeight') return p[key] != null;
  if (
    (key === 'wantsKids' && p.wantsKids === 'OPEN') ||
    (key === 'datingGoal' && p.datingGoal === 'EXPLORING')
  )
    return false;
  return Boolean(p[key]?.length);
}
function strict(p: UserPreferences, key: Key) {
  if (key === 'datingGoal') return p.datingGoalMode === 'REQUIRED';
  return Boolean(
    p.dealbreakers?.some(
      (v) => v === key || (v === 'height' && ['minHeight', 'maxHeight'].includes(key))
    )
  );
}

/** A soft edit stays soft. Clearing also drops any priority. Untouched fields are never normalized. */
export function changeFilter(
  p: UserPreferences,
  key: Key,
  patch: Partial<UserPreferences>,
  required?: boolean
): UserPreferences {
  const next = { ...p, ...patch };
  const answered = selected(next, key);
  const hard = answered && (required ?? (!selected(p, key) || strict(p, key)));
  if (key === 'datingGoal') {
    next.datingGoalMode = !answered ? 'OPEN' : hard ? 'REQUIRED' : 'PREFERRED';
  } else {
    let keys = remove(p.dealbreakers, key);
    if ((key === 'minHeight' || key === 'maxHeight') && keys.includes('height')) {
      keys = remove(keys, 'height');
      const other = key === 'minHeight' ? 'maxHeight' : 'minHeight';
      if (selected(next, other) && !keys.includes(other)) keys.push(other);
    }
    next.dealbreakers = hard ? [...keys, key] : keys;
  }
  if (hard || !answered) next.importantPreferences = remove(p.importantPreferences, key);
  return next;
}

export function MatchingFilters({
  prefs: p,
  paid,
  onChange,
}: {
  prefs: UserPreferences;
  paid: boolean;
  onChange: (value: UserPreferences) => void;
}) {
  const [review, setReview] = useState(false);
  const answered = fields.filter(([key]) => (paid || key === 'datingGoal') && selected(p, key));
  const count = answered.filter(([key]) => strict(p, key)).length;
  const hard = count + (paid ? explicit.filter(([key]) => p[key]).length : 0);
  const total = hard + answered.length - count;
  const renderMulti = (
    key: 'interestedInGenders' | 'starSigns' | 'preferredLanguages' | 'interests',
    options: readonly { value: string; label: string }[]
  ) => {
    const values = p[key] ?? [];
    const extras = values
      .filter((v) => !options.some((o) => o.value === v))
      .map((v) => ({ value: v, label: v }));
    return (
      <div className="flex flex-wrap gap-1.5">
        {[...options, ...extras]
          .filter((o) => o.value)
          .map(({ value, label }) => (
            <button
              type="button"
              key={value}
              aria-pressed={values.includes(value)}
              className="rounded-full border border-border px-3 py-2 text-xs aria-pressed:bg-accent aria-pressed:text-bg"
              onClick={() => {
                const next = toggle(values, value);
                if (key === 'interestedInGenders') onChange({ ...p, interestedInGenders: next });
                else onChange(changeFilter(p, key, { [key]: next.length ? next : undefined }));
              }}
              data-track-exempt="disabled: private preference"
            >
              {label}
            </button>
          ))}
      </div>
    );
  };
  return (
    <section aria-label="Matching filters" className="space-y-4 text-sm">
      <fieldset className="space-y-2">
        <legend className="font-semibold">Interested in</legend>
        {renderMulti('interestedInGenders', GENDER_OPTIONS)}
        <p className="text-xs text-text-secondary">
          Age, selected genders and distance always apply. Both people must meet each other’s
          requirements.
        </p>
      </fieldset>
      <div className="space-y-1">
        <div className="flex flex-wrap gap-2 justify-between">
          <h4 className="font-semibold">
            {hard} optional requirements · {answered.length - count} preferences
          </h4>
          {Boolean(total || review) && (
            <button
              type="button"
              onClick={() => setReview(!review)}
              data-track-exempt="disabled: review preferences"
              className="text-ig-blue"
            >
              {review ? 'Show all' : 'Review choices'}
            </button>
          )}
        </div>
        <p className="text-xs text-text-secondary">
          New choices start as dealbreakers.{' '}
          {paid && 'Give up to three preferences extra priority.'}
        </p>
      </div>
      {fields.map(([key, label, options]) => {
        if ((!paid && key !== 'datingGoal') || (review && !selected(p, key))) return null;
        const hard = strict(p, key);
        const priority = Boolean(p.importantPreferences?.includes(key));
        const value = typeof p[key] === 'string' ? (p[key] as string) : '';
        return (
          <fieldset key={key} className="space-y-2 border-t border-border pt-2">
            <legend className="font-semibold pt-2">{label}</legend>
            {key === 'minHeight' || key === 'maxHeight' ? (
              <input
                type="number"
                min={1}
                max={300}
                aria-label={label}
                placeholder="No preference"
                className="field-input"
                value={p[key] ?? ''}
                onChange={(e) =>
                  onChange(
                    changeFilter(p, key, {
                      [key]: e.target.value ? Number(e.target.value) : undefined,
                    })
                  )
                }
              />
            ) : key === 'interests' || key === 'preferredLanguages' || key === 'starSigns' ? (
              <>
                {renderMulti(key, options)}
                <p className="text-xs text-text-secondary">
                  At least one shared selection qualifies.
                </p>
              </>
            ) : (
              <select
                aria-label={label}
                className="field-input"
                value={value}
                onChange={(e) =>
                  onChange(changeFilter(p, key, { [key]: e.target.value || undefined }))
                }
              >
                <option value="">No preference</option>
                {value && !options.some((o) => o.value === value) && (
                  <option value={value}>{value}</option>
                )}
                {options
                  .filter((o) => o.value)
                  .map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
              </select>
            )}
            {selected(p, key) && (
              <>
                <label className="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    aria-label={label + ' dealbreaker'}
                    checked={hard}
                    onChange={(e) => onChange(changeFilter(p, key, {}, e.target.checked))}
                  />
                  <span>
                    Dealbreaker ·{' '}
                    {hard
                      ? 'Only show people who match this choice'
                      : 'Prefer this choice, but include others'}
                  </span>
                </label>
                {paid && !hard && key !== 'datingGoal' && (
                  <label className="flex gap-2 items-center text-xs">
                    <input
                      type="checkbox"
                      aria-label={label + ' priority'}
                      checked={priority}
                      disabled={!priority && (p.importantPreferences?.length ?? 0) >= 3}
                      onChange={() =>
                        onChange({
                          ...p,
                          importantPreferences: toggle(p.importantPreferences, key),
                        })
                      }
                    />
                    Give extra priority
                  </label>
                )}
              </>
            )}
          </fieldset>
        );
      })}
      {paid ? (
        explicit.map(
          ([key, label]) =>
            (!review || p[key]) && (
              <label key={key} className="flex gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(p[key])}
                  onChange={(e) => onChange({ ...p, [key]: e.target.checked })}
                />
                {label}
              </label>
            )
        )
      ) : (
        <p className="text-xs text-text-secondary">
          Super and Infinity include additional filters and priorities.
        </p>
      )}
    </section>
  );
}
