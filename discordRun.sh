#!/bin/bash
set -e

cd /root/LeagueOfLads

# Ensure log directory exists
LOG_DIR="/root/LeagueOfLads/Logs/Discord"
mkdir -p "$LOG_DIR"

# Filename in format log_YYYY-MM-DD.txt
LOG_FILE="$LOG_DIR/log_$(date +%F).txt"

# Cron starts this every minute. Skip while a previous run (which may be waiting
# on a betting refresh) is still going, so copies never pile up.
exec 9>"$LOG_DIR/.discordRun.lock"
flock -n 9 || exit 0

# Run job, redirecting stdout+stderr into log file
/usr/bin/node /root/LeagueOfLads/discordbot/discordbot.js >> "$LOG_FILE" 2>&1
