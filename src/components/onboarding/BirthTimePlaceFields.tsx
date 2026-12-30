import { useEffect, useMemo, useRef } from 'react';
import { Clock, X } from 'lucide-react';
import type { BirthTimePlace as ApiBirthTimePlace } from 'onehook-api-client';
import { ProfileApi } from '../../api/profile';
import { CitySearch } from '../profile/CitySearch';
import { UiElement, trackProps } from '../../lib/analytics/analytics';

/**
 * The matching profile's optional birth time and birthplace (`MatchingProfile.birthTimePlace`). They
 * only refine traditional compatibility, are never shown to other members, and are erased with the
 * matching profile. The chat profile carries only the birth date.
 */
export interface BirthTimePlace {
  time?: string;
  timeZone?: string;
  latitude?: number;
  longitude?: number;
  placeName?: string;
}

interface Props {
  value: BirthTimePlace;
  onChange: (next: BirthTimePlace) => void;
  /**
   * Where the fields are shown (telemetry id; never a value). `profile` is the matching profile
   * builder/editor, which records `profile_edit.choice_select`.
   */
  onResolving?: (pending: boolean) => void;
  surface?: 'onboarding' | 'profile';
}

const defaultZone = 'Asia/Kolkata';

const allZones: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf(
      'timeZone'
    );
  } catch {
    return [defaultZone, 'UTC'];
  }
})();

/**
 * Optional birth time and birthplace. Picking a place fills its coordinates and time zone (from Amazon
 * Location via GET /profile/places/{id}); without a place the member can still choose a time zone so a
 * birth time is meaningful. Everything here only refines traditional compatibility, never age.
 */
export function BirthTimePlaceFields({ value, onChange, onResolving, surface = 'onboarding' }: Props) {
  // Birth details are personal data: telemetry records only that a choice was made, never what.
  const element =
    surface === 'profile'
      ? UiElement.PROFILE_EDIT_CHOICE_SELECT
      : UiElement.ONBOARDING_CHOICE_SELECT;
  const selectedZone = useRef(value.timeZone);
  const latest = useRef(value);
  latest.current = value;

  // Discard results from an editor that was replaced while its lookup was in flight.
  const lookup = useRef(0);
  useEffect(() => () => { ++lookup.current; }, []);

  const choose = async ({ placeId }: { placeId: string }) => {
    const request = ++lookup.current;
    onResolving?.(true);
    try {
      const p = await ProfileApi.getPlace(placeId);
      if (request !== lookup.current) return;
      if (!p.label || p.latitude == null || p.longitude == null) throw new Error('Missing birthplace');
      const current = latest.current;
      onChange({
        ...current,
        placeName: p.label,
        latitude: p.latitude,
        longitude: p.longitude,
        timeZone: selectedZone.current ?? p.timeZone ?? defaultZone,
      });
    } finally {
      if (request === lookup.current) onResolving?.(false);
    }
  };

  const zone = value.timeZone ?? defaultZone;
  // The engine's list can use legacy ids (Asia/Calcutta) where the place lookup returns current ones
  // (Asia/Kolkata); always offer the zone that is set so the select shows it.
  const zones = useMemo(() => [...new Set([defaultZone, zone, ...allZones])], [zone]);

  return (
    <div className="space-y-4">
      <p className="text-xs opacity-70">
        Optional. Your birth time and place only refine traditional compatibility (for example
        Kundali). They&apos;re never shown to anyone, and they&apos;re erased if you turn matching off.
      </p>

      <div className="space-y-2">
        <label
          className="text-xs font-semibold text-text-secondary block"
          htmlFor="birth-zone"
        >
          Time zone at birth
        </label>
        <select
          id="birth-zone"
          value={zone ?? ''}
          onChange={(e) => {
            selectedZone.current = e.target.value;
            onChange({ ...value, timeZone: selectedZone.current });
          }}
          className="field-input rounded-xl w-full min-w-0"
        >
          {zones.map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </select>
        <p className="text-xs opacity-60">
          Choose the time zone where you were born.
        </p>
      </div>

      <div className="grid gap-4 grid-cols-1 sm:grid-cols-[minmax(9rem,2fr)_minmax(0,3fr)] items-start">
        <div className="min-w-0 space-y-1.5">
          <div className="flex min-h-11 items-center justify-between gap-1.5">
            <label className="flex items-center gap-2 text-xs font-semibold text-text-secondary" htmlFor="birth-time">
              <Clock className="size-3" aria-hidden /> Birth time
            </label>
            {value.time && (
              <button
                type="button"
                aria-label="Clear birth time"
                className="grid size-11 shrink-0 place-items-center rounded-xl text-text-secondary hover:bg-surface-hover"
                {...trackProps(element)}
                onClick={() => onChange({ ...value, time: undefined })}
              >
                <X className="size-4" aria-hidden />
              </button>
            )}
          </div>
          <input
            id="birth-time"
            type="time"
            value={value.time ?? ''}
            onChange={(e) =>
              onChange({
                ...value,
                time: e.target.value || undefined,
                timeZone: value.timeZone ?? defaultZone,
              })
            }
            className="field-input rounded-xl block w-full min-w-0"
          />
        </div>

        <div className="space-y-2">
          <CitySearch
            id="birth-place"
            label="Birthplace"
            value={value.placeName ?? ''}
            element={element}
            onSelect={choose}
            onClear={() => onChange(value.time ? { time: value.time, timeZone: value.timeZone } : {})}
          />
          {value.latitude !== undefined && value.longitude !== undefined && (
            <p className="text-xs opacity-60">
              {value.latitude.toFixed(2)}, {value.longitude.toFixed(2)}
            </p>
          )}
        </div>

      </div>
    </div>
  );
}

/** The stored value as the fields edit it (the API may send nulls). */
export function fromApiBirthTimePlace(api: ApiBirthTimePlace | null | undefined): BirthTimePlace {
  return {
    time: api?.time ?? undefined,
    timeZone: api?.timeZone ?? undefined,
    latitude: api?.latitude ?? undefined,
    longitude: api?.longitude ?? undefined,
    placeName: api?.placeName ?? undefined,
  };
}

/**
 * The `birthTimePlace` of `PUT /profile/matching`. It replaces the stored value whole, so it carries
 * every part that is set: a time always with a time zone (a selection, the place's zone, or Asia/Kolkata), and the
 * coordinates only as a pair, with the place label. `{}` when nothing is set, which clears it.
 */
export function birthTimePlacePayload(value: BirthTimePlace): ApiBirthTimePlace {
  const hasPlace = value.latitude !== undefined && value.longitude !== undefined;
  const timeZone = value.time || hasPlace ? value.timeZone ?? defaultZone : undefined;
  return {
    ...(value.time ? { time: value.time } : {}),
    ...(timeZone ? { timeZone } : {}),
    ...(hasPlace ? { latitude: value.latitude, longitude: value.longitude } : {}),
    ...(hasPlace && value.placeName ? { placeName: value.placeName } : {}),
  };
}

export function sameTimePlace(a: BirthTimePlace, b: BirthTimePlace): boolean {
  return (
    a.time === b.time &&
    a.timeZone === b.timeZone &&
    a.latitude === b.latitude &&
    a.longitude === b.longitude &&
    a.placeName === b.placeName
  );
}

/**
 * The `birthTimePlace` part of a `PUT /profile/matching` request: nothing when the edit leaves the
 * stored value as it was (omitted keeps it), else the whole new value (`{}` when cleared).
 */
export function birthTimePlaceUpdate(
  edited: BirthTimePlace,
  stored: ApiBirthTimePlace | null | undefined
): { birthTimePlace?: ApiBirthTimePlace } {
  const next = birthTimePlacePayload(edited);
  return sameTimePlace(next, birthTimePlacePayload(fromApiBirthTimePlace(stored)))
    ? {}
    : { birthTimePlace: next };
}
