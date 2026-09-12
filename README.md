# Discord Voice Recorder

> **Linux branch.** For the Windows version (`.bat` scripts, no transcription), check out the `windows` branch.

Self-hosted alternative to **Craig Bot**: joins a Discord voice channel and saves **one audio file per speaker** (48 kHz stereo WAV), so you can transcribe each person separately.

Runs locally on your machine (`npm start`). It only records while the bot process is running — leave it on for the duration of a session.

## Quick start / stop

Run the bot as a background server with `./bot.sh` (from the project folder):

```
./bot.sh start      # start the bot in the background (writes bot.log)
./bot.sh status     # is it running?
./bot.sh stop       # stop it (finalizes any active recordings first)
./bot.sh restart    # stop, then start again
```

Lifecycle: `start` to launch, `/record` in Discord when your session begins, `/stop` when it ends, `stop` (or `restart`) when you're done running the bot.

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
- `/stop` → ends the session and lists the saved files.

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