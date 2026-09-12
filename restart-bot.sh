#!/usr/bin/env bash
cd "$(dirname "$0")"
./bot.sh restart
echo
read -r -p "Press Enter to close..." _