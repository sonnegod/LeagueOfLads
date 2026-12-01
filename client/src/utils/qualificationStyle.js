export function qualificationStyle(destination,pool) {
  if(destination==='tiebreaker'||destination?.startsWith('tie:')) {
    if(Number(pool?.upper)>0)return 'tiebreaker-upper';
    if(Number(pool?.lower)>0)return 'tiebreaker-lower';
    return 'tiebreaker';
  }
  return destination;
}
