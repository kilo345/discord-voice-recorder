# Discord Voice Recorder

> **Linux branch.** For the Windows version (`.bat` scripts, no transcription), check out the `windows` branch.

A Discord bot I run on my own PC. It joins a voice channel and records **each person to their own audio file**. When the session ends, it transcribes everyone locally with Whisper and merges it into one timeline, so I get a readable record of who said what without sending any audio to an outside service.

## Why I built it

I wanted clean recordings of voice sessions with friends, with each person on a separate track so the transcription doesn't mix voices together. Craig Bot does something similar, but it's a hosted service. I wanted it on my own hardware, free, and private. I worked with an AI coding assistant to build it: I set the goals, tested it on real sessions, and decided what to change. Along the way we had to work around Discord's new end-to-end voice encryption, which was breaking the audio library (see Known issue at the bottom).

## What you get

After `/stop`, the session folder looks like this:

```
recordings/2026-09-12_20-05-11-game-night/
  Alex.ogg
  Sam.ogg
  Jordan.ogg
  transcript.txt          <- everyone merged into one timeline
  transcript-Alex.txt
  transcript-Sam.txt
  transcript-Jordan.txt
```

Sample of `transcript.txt` (made-up example):

```
[00:00:04] Alex: Okay, is everyone here?
[00:00:06] Sam: Yeah, Jordan just joined.
[00:00:09] Jordan: Sorry, had to restart Discord.
[00:00:15] Alex: No problem. Let's pick up where we left off last week.
```

## How it works

- `index.js` handles the Discord side: slash commands (`/record`, `/stop`) and permission checks.
- `recorder.js` subscribes to each speaker's audio stream, writes one file per person, pads silence so everyone's timestamps line up, and picks up people who join late. When the session ends it converts each file to `.ogg` with ffmpeg and starts transcription in the background.
- `transcribe.py` runs [faster-whisper](https://github.com/SYSTRAN/faster-whisper) on each person's file and merges the results by timestamp.
- `bot.sh` starts, stops and checks the bot as a background process.

## Quick start / stop

Run the bot as a background server with `./bot.sh` (from the project folder):

```
./bot.sh start      # start the bot in the background (writes bot.log)
./bot.sh status     # is it running?
./bot.sh stop       # stop it (finalizes any active recordings first)
./bot.sh restart    # stop, then start again
```

Lifecycle: `start` to launch, `/record` in Discord when your session begins, `/stop` when it ends, `stop` (or `restart`) when you're done running the bot.

`stop-bot.sh` and `restart-bot.sh` wrap `./bot.sh stop` and `./bot.sh restart` and pop up a desktop notification when they finish (needs `notify-send`). They're handy to bind to a hotkey or a launcher entry.

## Prerequisites

- **Linux** (tested on Arch/omarchy; Debian/Ubuntu/Fedora fine)
- **Node.js 18+** (Node 26 tested)
- **git**
- **ffmpeg** — needed to convert recordings to compact `.ogg` (without it the bot keeps the raw `.wav` and warns)
- **`@discordjs/opus` build toolchain (optional):** a C++ compiler (`base-devel`/`build-essential`) + `python3`. Only if `npm install` can't fetch a prebuilt binary for your Node version.
- A **Discord bot application** with its token (steps below)
- **Optional (transcription):** `python3`, a `~/whisper-env` virtualenv with `faster-whisper`, and ~1.5 GB for the medium model download

## Setup

1. **Create a bot application**
   - Go to <https://discord.com/developers/applications> → **New Application** → name it (e.g. `voice-recorder`).
   - Left menu → **Bot** → **Reset Token** → **Copy** the token. Keep it secret.

2. **Invite the bot to your server**
   - Combination of scopes + permissions
   - Replace `YOUR_CLIENT_ID` below (the Application ID shown on the General Information page):

   ```
   https://discord.com/api/oauth2/authorize?client_id=YOUR_CLIENT_ID&permissions=3146752&scope=bot%20applications.commands
   ```

   Permission integer `3146752` = View Channels + Connect + Speak. No privileged intents are required for voice.

3. **Configure**
   ```
   cp .env.example .env
   ```
   - Put your token in `.env` as `DISCORD_TOKEN=...`
   - Optional: set `GUILD_ID` to your server's ID so `/record` and `/stop` register instantly. Leave it empty for global registration (takes up to an hour).

4. **Run**
   ```
   npm install
   npm start
   ```

## Usage

- `/record` → starts recording the voice channel you are in.
- `/record channel:#name` → records a specific channel.
- `/stop` → ends the session, waits for every file to finish converting, then lists the saved files.

Recordings are saved to `recordings/<timestamp>-<channel-name>/`, one **`.ogg` (Opus)** per speaker — the temporary WAV is removed after conversion. Anyone who joins mid-session is picked up automatically; anyone who leaves has their file closed up and saved.

## Transcription (optional, local)

After `/stop`, the bot runs Whisper in the background on your PC and writes:

- `transcript.txt` — every speaker merged into one **timeline** (`[HH:MM:SS] Name: text`, time = seconds since the session started)
- `transcript-<speaker>.txt` — each speaker individually

Setup (once):

```
python3 -m venv ~/whisper-env
~/whisper-env/bin/pip install faster-whisper
```

The first session downloads the `medium` model (~1.5 GB) automatically. No audio ever leaves your machine. Silence gaps are padded with silence while recording so per-speaker timestamps line up with the real session timeline.

## Notes

- The bot must stay connected for the whole session you want captured.
- Files are kept on the local disk (`recordings/`); they are not uploaded to Discord.
- Verified against `discord.js` 14.27 / `@discordjs/voice` 0.19 on Node 26.
- `npm audit` flags vulnerabilities only inside the native opus build toolchain (`@discordjs/node-pre-gyp` → `tar`), which is not exercised at runtime.

## Known issue: DAVE (Discord E2EE voice) — re-patch after every `npm install`

Discord's end-to-end encryption rollout makes `@discordjs/voice@0.19` throw on voice packets during encryption transitions, producing silent 0-byte recordings. `node_modules/@discordjs/voice/dist/index.mjs` carries two small patches to fix this.

> ⚠️ `npm install` **erases these patches**. Any fresh checkout/server must re-apply them before the first `/record`.

After a fresh `npm install`, edit `node_modules/@discordjs/voice/dist/index.mjs`:

1. In the `decrypt(packet, userId)` catch block, make it pass unencrypted packets through during the transition, instead of throwing:

```js
} catch (error) {
  if (error?.message?.includes("UnencryptedWhenPassthroughDisabled")) {
    this.emit("debug", "Passing through unencrypted packet during DAVE transition");
    return packet;
  }
```

2. Treat transition id `0` as valid (line ~900) — replace `if (this.lastTransitionId)` with:

```js
if (this.lastTransitionId !== null && this.lastTransitionId !== undefined)
```

`recorder.js` also calls `session.setPassthroughMode(true)` after joining and every 3s during the session; with the patches above that keeps audio flowing through encryption transitions.

---

Built with help from an AI coding assistant.
