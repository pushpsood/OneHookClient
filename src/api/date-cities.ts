import { sdkClient } from './sdk-client';

/** The date planner needs a city label only. Never resolve a street address or
 * attach a member id, precise location or private planning details to this search. */
export async function searchDateCities(query: string): Promise<string[]> {
  const { places } = await sdkClient.searchPlaces({ q: query, lang: navigator.language?.slice(0, 2) });
  const labels = (places ?? []).flatMap(({ label }) => {
    const parts = label?.split(',').map(part => part.trim()) ?? [];
    // A region and country occasionally share the provider's localized name.
    if (parts.length >= 3 && parts.at(-1) === parts.at(-2)) parts.pop();
    const city = parts.join(', ');
    return city && city.length <= 150 && !/[\r\n<>]/.test(city) ? [city] : [];
  });
  return [...new Set(labels)].slice(0, 5);
}
