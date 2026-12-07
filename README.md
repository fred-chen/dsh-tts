# dsh-tts

> DeepSeek Harness TTS plugin — connect any OpenAI-compatible `/v1/audio/speech` server (default `http://ai395:8080/v1/audio`, Qwen3-TTS family) to your DSH conversations.

Ask the agent "speak this in the standard-announcer male voice" and get an audio file in your session workspace plus an in-browser playback link.

- **`tts_generate` tool**: text → speech in one call (synthesize, save, playback URL), with an inline `<audio>` card in the conversation (v0.1.2+)
- **Configurable endpoint URL** for any OpenAI-compatible TTS server — visual settings card in the plugin manager (v0.1.2+); saving takes effect without restart
- **Base voice-clone by default (v0.1.6)**: `Qwen3-TTS-12Hz-1.7B-Base` has no built-in timbres — `voice` names an anchor (server anchors `vivian…sohee` plus 12 plugin **style anchors**: announcer_m/f, young_m/f, middle_m/f, elder_m/f, bright_m/f, lively_m/f, provisioned idempotently via `scripts/provision-profiles.mjs`); or clone on the fly with `refAudio`/`refText`/`xVectorOnly` without touching server state
- **9 preset voices** (CustomVoice, ai395 alias `qwen3-tts-presets`): case-insensitive ids, language auto-inferred; `instructions` (wire `instruct`) style control works **only** there — Base rejects instruct with 400 and the plugin drops it with a note
- **VoiceDesign support**: with a `…-VoiceDesign` checkpoint, `voice` is a free-form voice description
- **Generation knobs (v0.1.5)**: `seed` for byte-reproducible takes (`-1` re-rolls), talker + sub-talker sampling, `maxNewTokens`, level matching (`targetDbfs`/`truePeakDbfs`, never clips), `speed`. Resolved as tool arg > plugin setting > server default
- **Clone-state echo (v0.1.6)**: results carry the resolved anchor (`voiceUsed`), mode (`icl`/`xvec`/`preset`), `promptCache`, the server token budget and a loud truncation warning (`X-Tts-Truncated`) when the clip got cut
- **Tunable parameters**: model, output format (wav/mp3/flac/ogg, verified against the server), timeout, output dir, and `extraParams` raw JSON passthrough

## Install (from GitHub)

```bash
cd ~/.dsh/profiles/desktop
pnpm add github:fred-chen/dsh-tts
```

Then add `dsh-tts` to `dsh.profile.bundles` in the profile `package.json` and restart DSH.

See [README.zh.md](./README.zh.md) for the full (Chinese) docs: settings table, preset voice roster, usage examples, troubleshooting.

## Tests

```bash
node test/core.test.mjs
node test/execute.test.mjs   # skips itself when host packages are unavailable
```

MIT licensed.
