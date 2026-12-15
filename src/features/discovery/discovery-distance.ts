/** The distance shown to a viewer in the Discovery deck. */
export const discoveryDistanceLabel = (km: number | null | undefined) =>
  km == null ? 'Nearby' : km.toFixed(1) + ' km away';
