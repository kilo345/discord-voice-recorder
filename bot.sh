#!/usr/bin/env bash
# Easy start/stop/status for the Discord voice recorder.
# Usage: ./bot.sh {start|stop|restart|status}   (default: start)
set -euo pipefail
cd "$(dirname "$0")"

PROC="node index.js"
LOG="$PWD/bot.log"

start() {
  if pgrep -f "$PROC" > /dev/null; then
    echo "Bot is already running (PID $(pgrep -f "$PROC"))."
    return 0
  fi
  nohup $PROC >> "$LOG" 2>&1 &
  echo "Bot started (PID $!). Log: $LOG"
}

stop() {
  if pkill -f "$PROC"; then
    echo "Bot stopped (recording sessions finalized)."
  else
    echo "Bot was not running."
  fi
}

status() {
  if pgrep -f "$PROC" > /dev/null; then
    echo "Running (PID $(pgrep -f "$PROC")). Log: $LOG"
  else
    echo "Not running."
  fi
}

case "${1:-start}" in
  start)   start ;;
  stop)    stop ;;
  restart) stop; sleep 1; start ;;
  status)  status ;;
  *) echo "Usage: $0 {start|stop|restart|status}"; exit 1 ;;
esac