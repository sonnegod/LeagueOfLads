export const GLOBAL_META_MAX_AGE_MS = 72 * 3600000;
export const GLOBAL_META_SCOPE = 'Recent OpenDota public aggregate; exact patch, mode and rank mix are not supplied';

export function globalMetaAt(snapshot, asOf, currentPatch = null) {
  const age = Date.parse(asOf) - Date.parse(snapshot?.observedAt);
  const usable = Number.isFinite(age) && age >= 0 && age <= GLOBAL_META_MAX_AGE_MS
    && !(currentPatch?.startsAt && Date.parse(currentPatch.startsAt) > Date.parse(snapshot.observedAt));
  return { ...snapshot, usable, scope: GLOBAL_META_SCOPE,
    status: !snapshot ? 'unavailable' : age < 0 ? 'future' : usable ? 'available' : 'stale_or_patch_changed',
    heroes: usable ? snapshot.heroes : {} };
}
