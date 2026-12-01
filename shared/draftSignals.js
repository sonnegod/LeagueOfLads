const clamp = value => Math.max(0, Math.min(1, value));
const games = row => Math.max(0, row?.effectiveGames ?? row?.games ?? 0);
const wins = row => Math.max(0, Math.min(games(row), row?.effectiveWins ?? row?.wins ?? 0));
const smooth = (won, count, baseline = .5, prior = 20) => (won + baseline * prior) / (count + prior);

// Separate the player's general results from evidence about this particular hero.
// Population hero results exclude this player's own observations, so they cannot
// be counted once as personal evidence and again as independent support.
export function pooledHeroSignal(data, playerId, heroId) {
  const player = data.players[playerId];
  const hero = player?.heroes?.find(row => row.id === heroId);
  const population = data.heroRates?.[heroId];
  const ownGames = games(hero), ownWins = wins(hero);
  const otherHeroGames = Math.max(0, games(population) - ownGames);
  const otherHeroWins = Math.max(0, Math.min(otherHeroGames, wins(population) - ownWins));
  const otherPlayerGames = Math.max(0, games(player) - ownGames);
  const otherPlayerWins = Math.max(0, Math.min(otherPlayerGames, wins(player) - ownWins));
  const heroBaseline = smooth(otherHeroWins, otherHeroGames);
  const playerBaseline = smooth(otherPlayerWins, otherPlayerGames);
  const prior = Math.max(.2, Math.min(.8, heroBaseline + playerBaseline - .5));
  const estimate = smooth(ownWins, ownGames, prior, 10);
  return { estimate, prior, heroBaseline, playerBaseline, ownGames,
    otherHeroGames, otherPlayerGames, personalWeight: ownGames / (ownGames + 10),
    specialization: estimate - prior };
}

export function lineupResultSignal(data, lineup) {
  if (!lineup.length) return { value: .5, supported: 0 };
  return { value: lineup.reduce((sum, player) => {
    const row = data.players[player.id];
    return sum + smooth(wins(row), games(row));
  }, 0) / lineup.length, supported: lineup.filter(p => games(data.players[p.id]) > 0).length };
}

export function playerHeroFit(data, playerId, heroId) {
  const player = data.players[playerId];
  const hero = player?.heroes?.find(row => row.id === heroId);
  const pub = player?.publicHeroes?.find(row => row.id === heroId);
  const pooled = pooledHeroSignal(data, playerId, heroId);
  const practice = hero?.practiceGames ?? hero?.games ?? 0;
  const publicWeight = player?.publicFresh ? .25 * clamp((pub?.games || 0) / 15) : 0;
  const publicPractice = pub?.practiceGames ?? (publicWeight ? pub.games : 0);
  const publicValue = publicWeight ? smooth(pub.weightedWins, pub.weightedGames, pub.baseline, 12) - pub.baseline : 0;
  const fit = clamp(.5 + .8 * pooled.specialization + .16 * clamp(practice / 15)
    + .08 * clamp(publicPractice / 15) + publicWeight * publicValue);
  return { fit, pooled, publicWeight, publicPractice };
}
