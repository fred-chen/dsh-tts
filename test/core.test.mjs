// dsh-tts core 层单测：node test/core.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  ANCHOR_NAME_RE,
  FORMATS,
  GEN_PARAMS,
  PROFILE_REF_TEXT,
  VOICE_PRESETS,
  VOICE_PROFILES,
  buildSpeechPayload,
  coerceGenValue,
  deriveModelsUrl,
  deriveSpeechUrl,
  deriveVoicesUrl,
  formatApiError,
  isBaseModel,
  isVoiceDesignModel,
  normalizeEndpoint,
  normalizeFormat,
  normalizeSampleRate,
  normalizeVoice,
  normalizeVoiceEntries,
  outputFileName,
  parseExtraParams,
  pickAudioModels,
  profileRenderRequest,
  resolveGenParams,
  sanitizeGenConfig,
  textSlug,
} from "../lib/core.js";

let n = 0;
const t = (name, fn) => {
  n++;
  try {
    fn();
    console.log(`  ok ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}: ${e.message}`);
    process.exitCode = 1;
  }
};

// ---- endpoint 归一化
t("endpoint: v1/audio base kept", () =>
  assert.equal(normalizeEndpoint("http://ai4090:8080/v1/audio"), "http://ai4090:8080/v1/audio"));
t("endpoint: full speech url folds back", () =>
  assert.equal(normalizeEndpoint("http://ai4090:8080/v1/audio/speech"), "http://ai4090:8080/v1/audio"));
t("endpoint: origin expands", () =>
  assert.equal(normalizeEndpoint("http://host:1234"), "http://host:1234/v1/audio"));
t("endpoint: /v1 expands", () =>
  assert.equal(normalizeEndpoint("http://host:1234/v1"), "http://host:1234/v1/audio"));
t("endpoint: trailing slash trimmed", () =>
  assert.equal(normalizeEndpoint("http://h:1/v1/audio///"), "http://h:1/v1/audio"));
t("endpoint: custom path passthrough", () =>
  assert.equal(normalizeEndpoint("http://h:1/relay/tts"), "http://h:1/relay/tts"));
t("endpoint: rejects non-http", () => assert.throws(() => normalizeEndpoint("ftp://x")));
t("endpoint: rejects empty", () => assert.throws(() => normalizeEndpoint("  ")));

t("derived urls", () => {
  const base = "http://ai4090:8080/v1/audio";
  assert.equal(deriveSpeechUrl(base), "http://ai4090:8080/v1/audio/speech");
  assert.equal(deriveVoicesUrl(base), "http://ai4090:8080/v1/audio/voices");
  assert.equal(deriveModelsUrl(base), "http://ai4090:8080/v1/models");
});

// ---- 音色
t("voice: lowercase preset", () => {
  const r = normalizeVoice("uncle_fu");
  assert.equal(r.voice, "uncle_fu");
  assert.equal(r.preset, true);
  assert.equal(r.inferredLanguage, "Chinese");
});
t("voice: official display casing Uncle_Fu folds", () => {
  assert.equal(normalizeVoice("Uncle_Fu").voice, "uncle_fu");
});
t("voice: space/dash variants fold", () => {
  assert.equal(normalizeVoice("Ono Anna").voice, "ono_anna");
  assert.equal(normalizeVoice("ono-anna").voice, "ono_anna");
});
t("voice: freeform description passes through", () => {
  const r = normalizeVoice("一位低沉沙哑的中年男声");
  assert.equal(r.voice, "一位低沉沙哑的中年男声");
  assert.equal(r.preset, false);
  assert.equal(r.inferredLanguage, "");
});
t("voice: all 9 presets present", () => assert.equal(Object.keys(VOICE_PRESETS).length, 9));
t("voicedesign detection", () => {
  assert.ok(isVoiceDesignModel("Qwen3-TTS-12Hz-1.7B-VoiceDesign"));
  assert.ok(!isVoiceDesignModel("Qwen3-TTS-12Hz-1.7B-CustomVoice"));
});

// ---- payload
t("payload: omits empty optional fields", () => {
  const p = buildSpeechPayload({ model: "m", input: "hi", voice: "aiden", language: "", instruct: "", format: "wav", sampleRate: 0 });
  assert.deepEqual(p, { model: "m", input: "hi", voice: "aiden", response_format: "wav" });
});
t("payload: style instruction goes out as `instruct` (server wire name)", () => {
  const p = buildSpeechPayload({ model: "m", input: "你好", voice: "uncle_fu", language: "Chinese", instruct: "慢一点", format: "mp3", sampleRate: 0 });
  assert.equal(p.instruct, "慢一点");
  assert.ok(!("instructions" in p), "must not send the old `instructions` field");
});
t("payload: gen wire merged, extra wins last", () => {
  const p = buildSpeechPayload({ model: "m", input: "你好", voice: "uncle_fu", language: "Chinese", instruct: "慢一点", format: "mp3", sampleRate: 24000, gen: { temperature: 0.3, seed: 7 }, extra: { temperature: 0.9 } });
  assert.deepEqual(p, { model: "m", input: "你好", voice: "uncle_fu", response_format: "mp3", language: "Chinese", instruct: "慢一点", sample_rate: 24000, temperature: 0.9, seed: 7 });
});
t("extraParams: parse json string", () => assert.deepEqual(parseExtraParams('{"seed":7}'), { seed: 7 }));
t("extraParams: rejects array", () => assert.throws(() => parseExtraParams("[1,2]")));
t("extraParams: rejects bad json", () => assert.throws(() => parseExtraParams("{oops")));

// ---- format / sample rate
t("format: defaults and validation (pcm/aac/opus no longer accepted)", () => {
  assert.deepEqual(FORMATS, ["wav", "mp3", "flac", "ogg"]);
  assert.equal(normalizeFormat(""), "wav");
  assert.equal(normalizeFormat("MP3"), "mp3");
  assert.equal(normalizeFormat("ogg"), "ogg");
  assert.throws(() => normalizeFormat("pcm"));
  assert.throws(() => normalizeFormat("opus"));
  assert.throws(() => normalizeFormat("ogg-vorbis"));
});
t("sampleRate: 0/8000/24000 only", () => {
  assert.equal(normalizeSampleRate(""), 0);
  assert.equal(normalizeSampleRate(24000), 24000);
  assert.throws(() => normalizeSampleRate(48000));
});

// ---- 生成旋钮：wire 名对齐服务端（错一个大小写就被 pydantic 静默吞掉）
t("gen: wire names match qwen3-tts-server.py exactly", () => {
  const wire = Object.fromEntries(GEN_PARAMS.map((d) => [d.key, d.wire]));
  assert.deepEqual(wire, {
    seed: "seed", temperature: "temperature", topP: "top_p", topK: "top_k",
    doSample: "do_sample", repetitionPenalty: "repetition_penalty",
    subtalkerTemperature: "subtalker_temperature", subtalkerTopP: "subtalker_top_p",
    subtalkerTopK: "subtalker_top_k", subtalkerDoSample: "subtalker_dosample",
    maxNewTokens: "max_new_tokens", targetDbfs: "target_dbfs",
    truePeakDbfs: "true_peak_dbfs", speed: "speed",
  });
});
t("gen: coerce seeds", () => {
  const seed = GEN_PARAMS.find((d) => d.key === "seed");
  assert.equal(coerceGenValue(seed, 7), 7);
  assert.equal(coerceGenValue(seed, "42"), 42);
  assert.equal(coerceGenValue(seed, "random"), "random");
  assert.equal(coerceGenValue(seed, -1), -1);
  assert.throws(() => coerceGenValue(seed, -2));
  assert.throws(() => coerceGenValue(seed, 1.5));
});
t("gen: coerce typed ranges", () => {
  const byKey = Object.fromEntries(GEN_PARAMS.map((d) => [d.key, d]));
  assert.equal(coerceGenValue(byKey.temperature, 0), 0);
  assert.throws(() => coerceGenValue(byKey.temperature, -0.1));
  assert.throws(() => coerceGenValue(byKey.topP, 0));     // (0,1]
  assert.equal(coerceGenValue(byKey.topP, 1), 1);
  assert.throws(() => coerceGenValue(byKey.topP, 1.2));
  assert.throws(() => coerceGenValue(byKey.topK, 0));     // int>=1
  assert.throws(() => coerceGenValue(byKey.topK, 2.5));
  assert.equal(coerceGenValue(byKey.doSample, "true"), true);
  assert.equal(coerceGenValue(byKey.doSample, false), false);
  assert.throws(() => coerceGenValue(byKey.doSample, "maybe"));
  assert.throws(() => coerceGenValue(byKey.repetitionPenalty, 0)); // >0
  assert.equal(coerceGenValue(byKey.targetDbfs, -19), -19);
  assert.equal(coerceGenValue(byKey.targetDbfs, 0), 0);   // <=0
  assert.throws(() => coerceGenValue(byKey.targetDbfs, 1));
  assert.throws(() => coerceGenValue(byKey.speed, 0));     // (0,4]
  assert.equal(coerceGenValue(byKey.speed, 2), 2);
});
t("gen: resolve priority args > cfg > omit", () => {
  const cfg = { temperature: "0.5", seed: "42", topP: "0.9" };
  const args = { temperature: 0.8 }; // args wins
  const { wire, applied } = resolveGenParams({ args, cfg, notes: [], rollSeed: () => 1 });
  assert.equal(wire.temperature, 0.8);   // from args
  assert.equal(wire.seed, 42);           // from cfg
  assert.equal(wire.top_p, 0.9);         // from cfg
  assert.deepEqual(applied.sort(), ["seed=42", "temperature=0.8", "top_p=0.9"]);
  // neither source => absent
  const { wire: w2 } = resolveGenParams({ args: {}, cfg: {}, notes: [] });
  assert.ok(!("temperature" in w2));
});
t("gen: seed random sentinel rolls via rollSeed", () => {
  const args = { seed: -1 };
  const { wire } = resolveGenParams({ args, cfg: {}, notes: [], rollSeed: () => 12345 });
  assert.equal(wire.seed, 12345);
  const cfgRandom = { seed: "random" };
  const r2 = resolveGenParams({ args: {}, cfg: cfgRandom, notes: [], rollSeed: () => 777 });
  assert.equal(r2.wire.seed, 777);
});
t("gen: bad arg throws, bad cfg demoted to note", () => {
  assert.throws(() => resolveGenParams({ args: { topK: 0 }, cfg: {}, notes: [] }));
  const notes = [];
  const { wire } = resolveGenParams({ args: {}, cfg: { topK: "abc" }, notes });
  assert.ok(!("top_k" in wire));
  assert.equal(notes.length, 1);
});
t("gen: sanitize stores canonical strings", () => {
  const { values, errors } = sanitizeGenConfig({ seed: "42", temperature: 0.5, doSample: true, topP: "", topK: "40" });
  assert.deepEqual(errors, []);
  assert.equal(values.seed, "42");
  assert.equal(values.temperature, "0.5");
  assert.equal(values.doSample, "true");
  assert.equal(values.topP, "");
  assert.equal(values.topK, "40");
});
t("gen: sanitize reports invalid", () => {
  const { errors } = sanitizeGenConfig({ topP: "2" });
  assert.equal(errors.length, 1);
});

// ---- Base voice-clone / 风格锚点（v0.1.6）
t("base model detection", () => {
  assert.ok(isBaseModel("Qwen3-TTS-12Hz-1.7B-Base"));
  assert.ok(isBaseModel("qwen3-tts-clone"));
  assert.ok(!isBaseModel("Qwen3-TTS-12Hz-1.7B-CustomVoice"));
  assert.ok(!isBaseModel("qwen3-tts-presets"));
  assert.ok(!isBaseModel("Qwen3-TTS-12Hz-1.7B-VoiceDesign"));
});
t("profiles: 12 entries, anchor-safe names, valid source presets", () => {
  const ids = Object.keys(VOICE_PROFILES);
  assert.equal(ids.length, 12);
  for (const id of ids) {
    assert.ok(ANCHOR_NAME_RE.test(id), `${id} must match server ANCHOR_NAME_RE`);
    const p = VOICE_PROFILES[id];
    assert.ok(VOICE_PRESETS[p.preset], `${id}.preset must be a CustomVoice preset`);
    assert.ok(p.instruct && p.desc && p.language);
  }
});
t("profiles: normalizeVoice folds style anchor ids", () => {
  const r = normalizeVoice("Announcer_M");
  assert.equal(r.voice, "announcer_m");
  assert.equal(r.preset, true);
  assert.equal(r.inferredLanguage, "Chinese");
});
t("profiles: render request is a valid CustomVoice speech payload", () => {
  const req = profileRenderRequest("elder_f");
  assert.equal(req.model, "qwen3-tts-presets");
  assert.equal(req.voice, "serena");
  assert.equal(req.input, PROFILE_REF_TEXT);
  assert.ok(req.instruct.includes("七十岁"));
  assert.equal(req.seed, 42);
  assert.throws(() => profileRenderRequest("nope"));
});
t("profiles: shared ref text fits the 1-30s window", () => {
  // ~3.5 codec tokens/char, 12.5 frames/s -> seconds ~= chars*3.5/12.5
  const sec = (PROFILE_REF_TEXT.length * 3.5) / 12.5;
  assert.ok(sec > 4 && sec < 28, `est ${sec.toFixed(1)}s out of range`);
});
t("payload: inline clone fields wire names", () => {
  const p = buildSpeechPayload({ model: "m", input: "x", voice: "vivian", format: "wav", refAudio: "Zm9v", refText: "文本", xVectorOnly: false });
  assert.equal(p.ref_audio, "Zm9v");
  assert.equal(p.ref_text, "文本");
  assert.equal(p.x_vector_only, false, "false must survive (xvec opt-out)");
  const p2 = buildSpeechPayload({ model: "m", input: "x", voice: "vivian", format: "wav" });
  assert.ok(!("ref_audio" in p2) && !("ref_text" in p2) && !("x_vector_only" in p2));
});
t("payload: empty voice key is JSON-omitted (server default_voice takes over)", () => {
  const json = JSON.parse(JSON.stringify(buildSpeechPayload({ model: "m", input: "x", voice: "", format: "wav" })));
  assert.ok(!("voice" in json));
});
t("normalizeVoiceEntries: base structured + custom string lists", () => {
  const base = normalizeVoiceEntries({ kind: "base", voices: [{ name: "vivian", icl: true, seconds: 12.3, language: "Chinese", source: "x" }] });
  assert.deepEqual(base[0], { name: "vivian", icl: true, x_vector_only: false, seconds: 12.3, language: "Chinese", source: "x" });
  const custom = normalizeVoiceEntries({ kind: "custom_voice", voices: ["vivian", "ryan"] });
  assert.deepEqual(custom.map((v) => v.name), ["vivian", "ryan"]);
  assert.deepEqual(normalizeVoiceEntries({}), []);
});

// ---- 文件名
t("filename: explicit name gets extension", () =>
  assert.equal(outputFileName({ text: "x", voice: "v", format: "mp3", fileName: "hello" }), "hello.mp3"));
t("filename: explicit name keeps own extension", () =>
  assert.equal(outputFileName({ text: "x", voice: "v", format: "mp3", fileName: "a.wav" }), "a.wav"));
t("filename: auto name is safe", () => {
  const name = outputFileName({ text: "你好，世界！/ path:test", voice: "uncle_fu", format: "wav", fileName: "" });
  assert.match(name, /^tts_\d{14}_uncle_fu_.*\.wav$/);
  assert.ok(!name.includes("/"), "no path separators");
});
t("slug keeps CJK", () => assert.equal(textSlug("你好，世界", 10), "你好-世界"));

// ---- 错误格式化 / 模型筛选
t("formatApiError: llama-swap style", () => {
  const s = formatApiError(404, { error: "no router for requested model", src: "llama-swap" });
  assert.match(s, /HTTP 404/);
  assert.match(s, /no router/);
  assert.match(s, /src=llama-swap/);
});
t("pickAudioModels: filters tts by capability and name", () => {
  const out = pickAudioModels({
    data: [
      { id: "Qwen3-TTS-12Hz-1.7B-CustomVoice", capabilities: { audio_speech: true }, status: { value: "loaded" } },
      { id: "DeepSeek-V4.1-Flash", status: { value: "loaded" } },
      { id: "some-tts-extra", status: { value: "unloaded" } },
    ],
  });
  assert.deepEqual(out.map((m) => m.id), ["Qwen3-TTS-12Hz-1.7B-CustomVoice", "some-tts-extra"]);
});

// 版本一致性：package.json 与 lib/index.js 的 PLUGIN_VERSION 必须同步
// （0.1.2 就因忘改常量让设置页徽章显示成了 v0.1.1）
t("version parity package.json <-> PLUGIN_VERSION", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const src = fs.readFileSync(new URL("../lib/index.js", import.meta.url), "utf8");
  const m = src.match(/const PLUGIN_VERSION = "([^"]+)"/);
  assert.ok(m, "PLUGIN_VERSION constant found");
  assert.equal(m[1], pkg.version, `PLUGIN_VERSION ${m[1]} != package.json ${pkg.version}`);
});

console.log(`\n${n} tests, exit=${process.exitCode || 0}`);
