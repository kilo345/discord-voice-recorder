# Discord Voice Recorder (Windows)

> **This is the Windows branch.** It records and converts to OGG but has **no transcription**. For the Linux version with Whisper transcription, use the `main` branch.

Self-hosted alternative to **Craig Bot**: joins a Discord voice channel and saves **one audio file per speaker** as compact Opus (`.ogg`), so you can transcribe each person separately.

Runs locally on your machine. It only records while the bot process is running — leave it on for the duration of a session.

## Quick start / stop

Run the bot as a background server with `bot.bat` (from the project folder):

```
bot.bat start      start the bot in the background (writes bot.log)
bot.bat status     is it running?
bot.bat stop       stop it (finalizes any active recordings first)
bot.bat restart    stop, then start again
```

Clickable wrappers you can double-click:

- `start-bot.bat` — starts the bot
- `stop-bot.bat` — stops the bot
- `restart-bot.bat` — restarts it

Lifecycle: `start` to launch, `/record` in Discord when your session begins, `/stop` when it ends, `stop` (or `restart`) when you're done running the bot.

## Prerequisites

- **Windows 10/11** (64-bit)
- **Node.js LTS (20 or 22)** — <https://nodejs.org>
- **Git** — <https://git-scm.com>
- **ffmpeg** — `winget install ffmpeg` (needed to convert recordings to compact `.ogg`; without it the bot keeps the raw `.wav` and warns)
- **PowerShell 5.1+** — built into Windows, used by `bot.bat`
- A **Discord bot application** with its token (steps below)
- **Optional:** Visual Studio Build Tools (C++ workload) — only if `npm install` can't fetch a prebuilt `@discordjs/opus` and tries to compile it

## Setup

1. **Install Node.js 18+** from <https://nodejs.org> on the Windows machine.

2. **Create a bot application**
   - Go to <https://discord.com/developers/applications> → **New Application** → name it (e.g. `voice-recorder`).
   - Left menu → **Bot** → **Reset Token** → **Copy** the token. Keep it secret.

3. **Invite the bot to your server**
   - Replace `YOUR_CLIENT_ID` below (the Application ID shown on the General Information page):

   ```
   https://discord.com/api/oauth2/authorize?client_id=YOUR_CLIENT_ID&permissions=3146752&scope=bot%20applications.commands
   ```

   Permission integer `3146752` = View Channels + Connect + Speak. No privileged intents are required for voice.

4. **Configure**
   ```
   copy .env.example .env
   ```
   - Put your token in `.env` as `DISCORD_TOKEN=...`
   - Optional: set `GUILD_ID` to your server's ID so `/record` and `/stop` register instantly (comma-separated for multiple servers). Leave it empty for global registration (takes up to an hour).

5. **Install & run**
   ```
   npm install
   bot.bat start
   ```

## Usage

- `/record` → starts recording the voice channel you are in.
- `/record channel:#name` → records a specific channel.
- `/stop` → ends the session and lists the saved files.

Recordings are saved to `recordings/<timestamp>-<channel-name>/`, one **`.ogg` (Opus)** per speaker — the temporary WAV is removed after conversion. Anyone who joins mid-session is picked up automatically; anyone who leaves has their file closed up and saved.

## Windows notes

- `bot.bat` launches the bot hidden (`bot.log` captures output). `stop` finds the `node` process that is running `index.js` and stops only that one.
- If `npm install` fails to get a prebuilt `@discordjs/opus`, you need **Visual Studio Build Tools** (C++ workload) so it can compile — this only happens on very fresh Node versions.
- No FFmpeg install is needed on Windows: the "Now recording" voice (`assets/announce.wav`) ships with the repo, and `.ogg` conversion uses ffmpeg if you have it, otherwise you can install it via `winget install ffmpeg`. (The bot falls back to keeping the WAV if ffmpeg is missing.)
- Verified against `discord.js` 14.27 / `@discordjs/voice` 0.19 on Node 22+ / Windows.

## Known issue: DAVE (Discord E2EE voice) — re-patch after every `npm install`

Discord's end-to-end encryption rollout makes `@discordjs/voice@0.19` throw on voice packets during encryption transitions, producing silent 0-byte recordings. `node_modules/@discordjs/voice/dist/index.mjs` carries two small patches to fix this.

> ⚠️ `npm install` **erases these patches**. Any fresh checkout/server must re-apply them before the first `/record`.

After a fresh `npm install`, edit `node_modules/@discordjs/voice/dist/index.mjs` (it is inside the project's `node_modules`, not the Windows system folder):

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