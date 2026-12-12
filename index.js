import 'dotenv/config';
import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  PermissionsBitField,
  REST,
  Routes,
  SlashCommandBuilder,
} from 'discord.js';
import { RecordingSession } from './recorder.js';

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error('Missing DISCORD_TOKEN. Copy .env.example to .env and add your bot token.');
  process.exit(1);
}

const REQUIRED_PERMS = new PermissionsBitField([
  PermissionsBitField.Flags.ViewChannel,
  PermissionsBitField.Flags.Connect,
  PermissionsBitField.Flags.Speak,
]);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

const sessions = new Map();

async function registerCommands(applicationId) {
  const commands = [
    new SlashCommandBuilder()
      .setName('record')
      .setDescription('Start recording this voice channel, one file per speaker')
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('Voice channel to record (defaults to your current one)')
          .addChannelTypes(ChannelType.GuildVoice),
      ),
    new SlashCommandBuilder().setName('stop').setDescription('Stop recording and list the saved files'),
  ].map((command) => command.toJSON());

  const rest = new REST().setToken(token);

  try {
    if (process.env.GUILD_ID) {
      const guilds = process.env.GUILD_ID.split(',').map((id) => id.trim()).filter(Boolean);
      for (const guildId of guilds) {
        await rest.put(Routes.applicationGuildCommands(applicationId, guildId), { body: commands });
        console.log(`[commands] Registered for guild ${guildId}`);
      }
    } else {
      await rest.put(Routes.applicationCommands(applicationId), { body: commands });
      console.log('[commands] Registered globally (may take up to an hour to appear)');
    }
  } catch (err) {
    console.warn(`[commands] Registration failed: ${err.message}`);
  }
}

async function handleRecord(interaction) {
  await interaction.deferReply({ ephemeral: true });

  if (sessions.has(interaction.guild.id)) {
    return interaction.editReply('Already recording in this server. Use /stop first.');
  }

  let channel = interaction.options.getChannel('channel');
  if (!channel || !channel.isVoiceBased()) {
    channel = interaction.member?.voice?.channel ?? null;
  }
  if (!channel) {
    return interaction.editReply('Join a voice channel first, or pass one with /record channel:.');
  }

  const botPerms = channel.permissionsFor(interaction.guild.members.me);
  if (!botPerms?.has(REQUIRED_PERMS)) {
    return interaction.editReply(`I need **View Channel + Connect + Speak** permissions in ${channel.name}.`);
  }

  try {
    const session = new RecordingSession({ guild: interaction.guild, channel, client });
    await session.start();
    sessions.set(interaction.guild.id, session);
    return interaction.editReply(
      `Recording **${channel.name}** — one file per speaker into \`${session.dir}\`.\nUse /stop when done.`,
    );
  } catch (err) {
    return interaction.editReply(`Couldn't start recording: ${err.message}`);
  }
}

async function handleStop(interaction) {
  // Never let a failed ack (e.g. "Unknown interaction" when the 3s window is missed)
  // skip the stop itself, or the session stays open and its WAVs never get converted.
  const deferred = await interaction.deferReply({ ephemeral: true }).then(
    () => true,
    (err) => {
      console.warn(`[bot] /stop: could not acknowledge (${err.message}); stopping anyway`);
      return false;
    },
  );
  const reply = (msg) => (deferred ? interaction.editReply(msg).catch(() => {}) : undefined);

  const session = sessions.get(interaction.guild.id);
  if (!session) {
    return reply('Nothing is being recorded in this server.');
  }

  sessions.delete(interaction.guild.id);
  try {
    const files = await session.stop();
    console.log(`[bot] Stopped ${session.dir}: ${files.join(', ') || 'no audio'}`);
    if (files.length === 0) {
      return reply('Stopped — no audio was captured.');
    }
    return reply(
      `Stopped. Saved **${files.length}** file(s) to:\n\`${session.dir}\`\n${files.map((file) => `• ${file}`).join('\n')}\n\nWhisper transcription is running in the background — watch for \`transcript.txt\` (merged timeline) in that folder.`,
    );
  } catch (err) {
    console.warn(`[bot] /stop failed: ${err.message}`);
    return reply(`Failed to finalize recording: ${err.message}`);
  }
}

client.once(Events.ClientReady, async (client) => {
  console.log(`[bot] Logged in as ${client.user.tag}`);
  await registerCommands(client.application.id);
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const session = sessions.get(newState.guild.id);
  if (session) session.handleVoiceState(oldState, newState);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  try {
    if (interaction.commandName === 'record') await handleRecord(interaction);
    if (interaction.commandName === 'stop') await handleStop(interaction);
  } catch (err) {
    console.error(err);
    if (interaction.deferred && !interaction.replied) {
      await interaction.editReply(`Something went wrong: ${err.message}`).catch(() => {});
    }
  }
});

async function shutdown() {
  console.log('\n[bot] Shutting down, finalizing recordings...');
  for (const session of sessions.values()) {
    await session.stop().catch((err) => console.warn(err.message));
  }
  sessions.clear();
  client.destroy();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.login(token).catch((err) => {
  console.error('Login failed:', err.message);
  process.exit(1);
});