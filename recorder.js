import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import {
  AudioPlayerStatus,
  EndBehaviorType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';

const opusPkg = (await import('@discordjs/opus')).default;
const OpusEncoder = opusPkg.OpusEncoder ?? opusPkg.default?.OpusEncoder ?? opusPkg;

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const BITS_PER_SAMPLE = 16;
const PCM_FRAME_BYTES = (SAMPLE_RATE / 50) * CHANNELS * (BITS_PER_SAMPLE / 8); // 3840 per 20ms frame

let announcementPathPromise = null;

async function ensureAnnouncement() {
  if (announcementPathPromise) return announcementPathPromise;
  const dir = path.join(process.cwd(), 'assets');
  await fsPromises.mkdir(dir, { recursive: true });
  const out = path.join(dir, 'announce.wav');

  if (fs.existsSync(out)) return out;

  const espeak = ['espeak-ng', 'espeak'].find((bin) => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0);
  if (espeak) {
    const r = spawnSync(espeak, ['-w', out, '-s', '160', '-a', '200', '-p', '60', '-v', 'en-us', 'Now recording.']);
    if (r.status === 0 && fs.existsSync(out)) return out;
  }

  const beep = spawnSync('ffmpeg', ['-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=0.2',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=0.08',
    '-f', 'lavfi', '-i', 'sine=frequency=1174:duration=0.35',
    '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1,volume=2.0',
    out]);
  if (beep.status === 0 && fs.existsSync(out)) return out;
  return null;
}

export function sanitize(name) {
  return String(name)
    .replace(/[^\p{L}\p{N}._ -]+/gu, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80) || 'unknown';
}

export function buildWavHeader(dataBytes) {
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(CHANNELS, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * CHANNELS * (BITS_PER_SAMPLE / 8), 28);
  buf.writeUInt16LE(CHANNELS * (BITS_PER_SAMPLE / 8), 32);
  buf.writeUInt16LE(BITS_PER_SAMPLE, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

function runFfmpeg(args) {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d; });
    proc.on('error', (err) => resolve({ code: -1, stderr: err.message }));
    proc.on('close', (code) => resolve({ code, stderr: stderr.trim() }));
  });
}

export class RecordingSession {
  constructor({ guild, channel, client }) {
    this.guild = guild;
    this.channel = channel;
    this.client = client;
    this.connection = null;
    this.recorders = new Map();
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
    this.dir = path.join(process.cwd(), 'recordings', `${stamp}-${sanitize(channel.name)}`);
    this.daveInterval = null;
    this.announcePlayer = null;
    this.files = [];
    this.sessionStart = Date.now();
    this.metaPath = path.join(this.dir, '.meta.json');
    this.metaSpeakers = {};
    this.pending = new Set();
  }

  writeMeta() {
    try {
      const speakers = { ...this.metaSpeakers };
      for (const rec of this.recorders.values()) {
        if (!rec.firstAudioWall) continue;
        speakers[rec.name] = {
          file: path.basename(rec.path),
          ogg: path.basename(rec.path).replace(/\.wav$/, '.ogg'),
          anchorSeconds: (rec.firstAudioWall - this.sessionStart) / 1000,
        };
      }
      fs.writeFileSync(this.metaPath, JSON.stringify({ sessionStart: this.sessionStart, dir: this.dir, speakers }, null, 2));
    } catch {
      /* best effort */
    }
  }

  async start() {
    fs.mkdirSync(this.dir, { recursive: true });

    this.connection = joinVoiceChannel({
      channelId: this.channel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });

    await entersState(this.connection, VoiceConnectionStatus.Ready, 20_000);

    this.enableDavePassthrough();
    this.daveInterval = setInterval(() => this.enableDavePassthrough(), 3000);

    const ns = this.connection.state?.networking?.state;
    const dave = ns?.dave;
    console.log(
      `[recorder] voice: encryptionMode=${ns?.connectionData?.encryptionMode} ` +
        `daveProtocolV=${dave?.protocolVersion} daveReady=${dave?.session?.ready}`,
    );
    dave?.on?.('debug', (m) => console.log(`[dave] ${m}`));

    const receiver = this.connection.receiver;
    receiver.speaking.on('start', (userId, ssrc) => {
      const r = this.recorders.get(userId);
      console.log(`[recorder] SPEAKING START ${r?.name ?? userId} ssrc=${ssrc}`);
    });
    receiver.speaking.on('end', (userId) => {
      const r = this.recorders.get(userId);
      console.log(`[recorder] SPEAKING END ${r?.name ?? userId}`);
    });

    for (const member of this.channel.members.values()) {
      this.subscribe(member);
    }

    this.announce();

    console.log(`[recorder] Recording ${this.channel.name} (${this.channel.guild.name}) -> ${this.dir}`);
  }

  enableDavePassthrough() {
    try {
      const dave = this.connection?.state?.networking?.state?.dave;
      const session = dave?.session;
      if (session && typeof session.setPassthroughMode === 'function') {
        session.setPassthroughMode(true);
      }
    } catch {
      /* internals may not expose the session yet */
    }
  }

  async announce() {
    try {
      const file = await ensureAnnouncement();
      if (file && this.connection) {
        const resource = createAudioResource(file);
        const player = createAudioPlayer();
        player.on('error', (err) => console.warn(`[recorder] announcement error: ${err.message}`));
        player.on(AudioPlayerStatus.Idle, () => player.stop());
        this.announcePlayer = player;
        this.connection.subscribe(player);
        player.play(resource);
        console.log(`[recorder] Played recording announcement (${path.basename(file)})`);
      }
    } catch (err) {
      console.warn(`[recorder] could not play announcement: ${err.message}`);
    }
  }

  subscribe(member) {
    if (!member || !this.connection) return null;
    if (member.id === this.client.user.id) return null;
    if (this.recorders.has(member.id)) return null;

    const displayName = member.displayName ?? member.user?.username ?? member.id;
    const safe = sanitize(displayName);
    let filePath = path.join(this.dir, `${safe}.wav`);
    if (fs.existsSync(filePath)) {
      filePath = path.join(this.dir, `${safe}-${member.id.slice(0, 6)}.wav`);
    }

    const stream = this.connection.receiver.subscribe(member.id, {
      end: { behavior: EndBehaviorType.Manual },
    });
    const decoder = new OpusEncoder(SAMPLE_RATE, CHANNELS);
    const writer = fs.createWriteStream(filePath, { flags: 'w', start: 44 });

    const rec = {
      id: member.id,
      member,
      name: displayName,
      path: filePath,
      stream,
      writer,
      bytes: 0,
      packets: 0,
      decodeErrors: 0,
      finalized: false,
      firstAudioWall: null,
      lastWriteAt: null,
    };

    let firstPacketLogged = false;

    stream.on('data', (opus) => {
      rec.packets += 1;
      if (!Buffer.isBuffer(opus) || opus.length === 0) return;
      if (!firstPacketLogged) {
        firstPacketLogged = true;
        console.log(`[recorder] ${displayName}: first opus packet (${opus.length}B)`);
      }
      try {
        const pcm = decoder.decode(opus, PCM_FRAME_BYTES);
        if (pcm && pcm.length > 0) {
          const now = Date.now();
          if (!rec.firstAudioWall) rec.firstAudioWall = now;
          if (rec.lastWriteAt != null) {
            const gapMs = now - rec.lastWriteAt;
            if (gapMs > 200) {
              const padFrames = Math.min(Math.floor((gapMs - 200) / 20), 300);
              if (padFrames > 0) {
                const silence = Buffer.alloc(padFrames * PCM_FRAME_BYTES);
                rec.bytes += silence.length;
                writer.write(silence);
              }
            }
          }
          rec.lastWriteAt = now;
          rec.bytes += pcm.length;
          writer.write(pcm);
        }
      } catch (err) {
        if (rec.decodeErrors < 5) {
          rec.decodeErrors += 1;
          console.warn(`[recorder] ${displayName}: decode error (${opus.length}B): ${err.message}`);
        }
      }
    });

    stream.on('error', (err) => {
      console.warn(`[recorder] dispose ${rec.name}: ${err.message}`);
      this.finalize(rec.id);
    });

    stream.on('close', () => {
      this.finalize(rec.id);
    });

    this.recorders.set(member.id, rec);
    console.log(`[recorder] + subscribed ${displayName} (${member.id})`);
    return rec;
  }

  finalize(id) {
    const rec = this.recorders.get(id);
    if (!rec || rec.finalized) return Promise.resolve(rec);
    rec.finalized = true;
    this.recorders.delete(id);

    const job = this.finishFile(rec);
    this.pending.add(job);
    job.finally(() => this.pending.delete(job));
    return job;
  }

  // Async on purpose: a sync ffmpeg run on a multi-hour WAV blocks the event loop for
  // tens of seconds, and Discord drops any slash command (e.g. /stop) not acked within 3s.
  async finishFile(rec) {
    try {
      await new Promise((resolve) => rec.writer.end(resolve));
      const fh = await fsPromises.open(rec.path, 'r+');
      try {
        await fh.write(buildWavHeader(rec.bytes), 0, 44, 0);
        await fh.sync();
      } finally {
        await fh.close();
      }
      const ogg = rec.path.replace(/\.wav$/, '.ogg');
      const s = await runFfmpeg(['-y', '-loglevel', 'error', '-i', rec.path, '-c:a', 'libopus', '-b:a', '96k', '-ar', '48000', '-ac', '2', ogg]);
      if (s.code === 0 && fs.existsSync(ogg)) {
        try { await fsPromises.unlink(rec.path); } catch { /* keep wav if unlink fails */ }
        rec.path = ogg;
        if (rec.firstAudioWall) {
          this.metaSpeakers[rec.name] = {
            file: path.basename(rec.path),
            ogg: path.basename(rec.path),
            anchorSeconds: (rec.firstAudioWall - this.sessionStart) / 1000,
          };
        }
        this.writeMeta();
      } else {
        console.warn(`[recorder] ogg conversion failed for ${rec.path}: ${s.stderr || s.code}`);
      }
      this.files.push(path.basename(rec.path));
      console.log(
        `[recorder] - saved ${rec.name}: ${rec.path} (${(rec.bytes / 1024 / 1024).toFixed(2)} MB, ` +
          `${rec.packets} packets, ${rec.decodeErrors} decode errors)`,
      );
    } catch (err) {
      console.warn(`[recorder] failed to finalize ${rec.path}: ${err.message}`);
    }
    return rec;
  }

  handleVoiceState(oldState, newState) {
    if (!this.connection || this.connection.state.status !== VoiceConnectionStatus.Ready) return;
    if (newState.id === this.client.user.id) return;

    const joined = newState.channelId === this.channel.id;
    const left = oldState.channelId === this.channel.id && !joined;

    if (joined && !this.recorders.has(newState.id)) {
      this.subscribe(newState.member);
    } else if (left && this.recorders.has(newState.id)) {
      this.recorders.get(newState.id).stream.destroy();
      console.log(`[recorder] ${newState.member?.displayName ?? newState.id} left; finalizing`);
    }
  }

  async stop() {
    if (this.daveInterval) {
      clearInterval(this.daveInterval);
      this.daveInterval = null;
    }
    this.announcePlayer?.stop();
    this.announcePlayer = null;

    for (const rec of this.recorders.values()) {
      try {
        rec.stream.destroy();
      } catch {
        /* already closed */
      }
    }

    // Finalize anyone whose stream didn't emit 'close', then wait for every
    // pending ogg conversion so transcription only sees finished files.
    for (const id of [...this.recorders.keys()]) this.finalize(id);
    await Promise.all([...this.pending]);

    if (this.connection) {
      this.connection.destroy();
      this.connection = null;
    }

    this.writeMeta();

    const transcribePy = path.join(process.cwd(), 'transcribe.py');
    if (fs.existsSync(transcribePy)) {
      const py = [path.join(process.env.HOME ?? '', 'whisper-env', 'bin', 'python3')].find((p) => fs.existsSync(p)) ?? 'python3';
      const proc = spawn(py, ['transcribe.py', this.dir], { cwd: process.cwd(), detached: true, stdio: 'ignore' });
      proc.unref();
      console.log(`[recorder] transcription started for ${path.basename(this.dir)}`);
    }

    this.files.sort();
    return this.files;
  }
}