const BOT_HEARTBEAT_MS = 45_000;
const inactiveStatuses = new Set(['unconfigured', 'error', 'offline']);

export function inhouseBotStatus(bot, now) {
  return !inactiveStatuses.has(bot.status) && bot.lastSeen && now - bot.lastSeen >= BOT_HEARTBEAT_MS
    ? 'offline' : bot.status;
}

export function allInhouseBotsInactive(bots, now) {
  return bots.length > 0 && bots.every(bot => inactiveStatuses.has(inhouseBotStatus(bot, now)));
}
