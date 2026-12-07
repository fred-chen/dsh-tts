# dsh-tts

> DeepSeek Harness TTS plugin — connect any OpenAI-compatible `/v1/audio/speech` server (default `http://ai4090:8080/v1/audio`, Qwen3-TTS family) to your DSH conversations.

Ask the agent "speak this in Uncle Fu's voice" and get an audio file in your session workspace plus an in-browser playback link.

- **`tts_generate` tool**: text → speech in one call (synthesize, save, playback URL), with an inline `<audio>` card in the conversation (v0.1.2+)
- **Configurable endpoint URL** for any OpenAI-compatible TTS server — visual settings card in the plugin manager (v0.1.2+); saving takes effect without restart
- **9 preset voices** (CustomVoice): case-insensitive ids (`Uncle_Fu` → `uncle_fu`), language auto-inferred from the preset's native language
- **VoiceDesign support**: with a `…-VoiceDesign` checkpoint, `voice` is a free-form voice description
- **Style control**: `instructions` for emotion / tone / speaking pace (v0.1.5: sent as the server's real `instruct` field — the old `instructions` name was silently dropped by pydantic, so style prompts never actually took effect)
- **Generation knobs (v0.1.5, for qwen3-tts-server.py 2026-12)**: `seed` for byte-reproducible takes (`-1` re-rolls per call), talker sampling (`temperature` / `topP` / `topK` / `doSample` / `repetitionPenalty`), acoustic sub-talker sampling (`subtalker*` — the direct source of loudness/timbre jitter), `maxNewTokens`, level matching (`targetDbfs` + `truePeakDbfs`, gated RMS, never clips) and `speed` (0–4×, pitch preserved). Resolved as tool arg > plugin setting > server deployment default; the result echoes the actually-used `seed`, matched `rmsDbfs` and effective `sampling` JSON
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
