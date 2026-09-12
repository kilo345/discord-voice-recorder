#!/usr/bin/env bash
cd "$(dirname "$0")"
./bot.sh stop 2>/dev/null
notify-send -i audio-card -u normal "Voice Recorder" "Bot stopped and recordings finalized."