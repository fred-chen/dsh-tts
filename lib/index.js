// dsh-tts — DeepSeek Harness 宿主插件
//
// 文本 → 语音：调用 OpenAI 兼容 /v1/audio/speech 端点（Qwen3-TTS 家族实测可用），
// 把生成的音频落盘到会话工作目录，并注册浏览器内联播放路由。
//
// 默认端点：http://ai395:8080/v1/audio（ai4090 同款 shim 也可用）
// 默认模型：Qwen3-TTS-12Hz-1.7B-Base（voice-clone：voice=锚点名，或 ref_audio 内联克隆；
//           ai395 的锚点库在 /home/fred/tts-anchors，default_voice=vivian）
// 也支持：  …-CustomVoice（9 预置 + instruct，ai395 上 unlisted，仅别名
//           qwen3-tts-presets 可路由）与 …-VoiceDesign（voice = 自由音色描述）
//
// 实测的响应头：X-Audio-Duration-Seconds、X-Audio-Sample-Rate（llama-swap / vLLM-Omni 代理）。
// v0.1.5 起额外透传服务端"生成旋钮"（qwen3-tts-server.py 2026-12 版）：
//   请求：seed / temperature / top_p / top_k / do_sample / repetition_penalty /
//         subtalker_* / max_new_tokens / target_dbfs / true_peak_dbfs / speed / instruct
//   响应：X-Tts-Seed（实际使用的种子回显）、X-Tts-Sampling（最终生效采样参数 JSON）、
//         X-Audio-Rms-Dbfs（电平对齐后的门控 RMS）
// v0.1.6 起适配 Base voice-clone：响应头 X-Tts-Model-Kind / X-Tts-Voice /
//   X-Tts-Voice-Mode(icl|xvec|preset) / X-Tts-Prompt-Cache(hit|miss) /
//   X-Tts-Max-New-Tokens / X-Tts-Truncated；请求侧 ref_audio/ref_text/x_vector_only。
//   instruct 只在 CustomVoice 上有效（Base 直接 400）——Base 下插件丢弃风格
//   指令并出 note，风格改用风格锚点（VOICE_PROFILES + scripts/provision-profiles.mjs）。
// 采样参数全部三级解析：工具参数 > 插件设置（字符串，"" = 不发送）> 服务端 env 默认。

import { SettingsConflictError } from "@deepseek-ai/dsh-settings";
import { defineTool } from "@deepseek-ai/dsh-tools";
import z from "@deepseek-ai/schemastery";

import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";

import {
  FORMATS,
  MIME_BY_FORMAT,
  VOICE_PRESETS,
  VOICE_PROFILES,
  buildSpeechPayload,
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
  resolveGenParams,
  sanitizeGenConfig,
} from "./core.js";

const PLUGIN_VERSION = "0.1.6";
const NS = "dsh-tts";
const BRIDGE_PREFIX = "/api/dsh-tts";
const ARTIFACT_PREFIX = "/api/dsh-tts/artifacts";
const DEFAULT_ENDPOINT = "http://ai395:8080/v1/audio";
const DEFAULT_MODEL = "Qwen3-TTS-12Hz-1.7B-Base";
const DEFAULT_OUTPUT_DIR = ".dsh-tts";
const MAX_TEXT_CHARS = 16000;

//#region 配置

function resolveConfig(config) {
  if (config === null || typeof config !== "object") return {};
  const out = {};
  for (const [key, value] of Object.entries(config)) {
    out[key] = value !== null && typeof value === "object" && typeof value.get === "function" ? value.get() : value;
  }
  return out;
}

// 生成参数默认值：一律字符串存储，"" = 不发送该字段（跟随服务端 env 默认）。
// 键名与 core.js GEN_PARAMS 的 camel key 一致；wire 名见 core.js。
const GEN_CONFIG_DEFAULTS = {
  seed: "",
  temperature: "",
  topP: "",
  topK: "",
  doSample: "",
  repetitionPenalty: "",
  subtalkerTemperature: "",
  subtalkerTopP: "",
  subtalkerTopK: "",
  subtalkerDoSample: "",
  maxNewTokens: "",
  targetDbfs: "",
  truePeakDbfs: "",
  speed: "",
};

function normalizeConfig(raw) {
  const cfg = raw && typeof raw === "object" ? raw : {};
  const gen = {};
  for (const key of Object.keys(GEN_CONFIG_DEFAULTS)) {
    gen[key] = String(cfg[key] ?? "").trim();
  }
  return {
    enabled: cfg.enabled !== false,
    endpoint: String(cfg.endpoint || DEFAULT_ENDPOINT).trim() || DEFAULT_ENDPOINT,
    apiKey: typeof cfg.apiKey === "string" ? cfg.apiKey : "",
    model: String(cfg.model ?? DEFAULT_MODEL).trim() || DEFAULT_MODEL,
    voice: String(cfg.voice ?? "").trim(),
    language: String(cfg.language ?? "").trim(),
    instructions: String(cfg.instructions ?? "").trim(),
    format: String(cfg.format || "wav").trim(),
    sampleRate: Number(cfg.sampleRate ?? 0) || 0,
    outputDir: String(cfg.outputDir || DEFAULT_OUTPUT_DIR).trim() || DEFAULT_OUTPUT_DIR,
    timeoutSec: Number(cfg.timeoutSec ?? 300),
    ...gen,
  };
}

function publicConfig(cfg) {
  const { apiKey, ...rest } = cfg;
  return rest;
}

const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  endpoint: z.string().default(DEFAULT_ENDPOINT).volatile(),
  apiKey: z.string().role("secret").volatile(),
  model: z.string().default(DEFAULT_MODEL).volatile(),
  voice: z.string().default("").volatile(),
  language: z.string().default("").volatile(),
  instructions: z.string().default("").volatile(),
  format: z.string().default("wav").volatile(),
  sampleRate: z.number().default(0).volatile(), // 0 = 服务端原生
  outputDir: z.string().default(DEFAULT_OUTPUT_DIR).volatile(),
  timeoutSec: z.number().default(300).volatile(),
  // ---- 生成旋钮默认值（字符串；"" = 不发送，跟随服务端部署默认）----
  seed: z.string().default("").volatile(), // "42" | "random" | ""
  temperature: z.string().default("").volatile(),
  topP: z.string().default("").volatile(),
  topK: z.string().default("").volatile(),
  doSample: z.string().default("").volatile(), // "" | "true" | "false"
  repetitionPenalty: z.string().default("").volatile(),
  subtalkerTemperature: z.string().default("").volatile(),
  subtalkerTopP: z.string().default("").volatile(),
  subtalkerTopK: z.string().default("").volatile(),
  subtalkerDoSample: z.string().default("").volatile(),
  maxNewTokens: z.string().default("").volatile(),
  targetDbfs: z.string().default("").volatile(),
  truePeakDbfs: z.string().default("").volatile(),
  speed: z.string().default("").volatile(),
});

//#endregion
//#region HTTP helpers

function writeJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  res.end(text);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    return undefined;
  }
}

function requestHeaders(apiKey, json) {
  const headers = {};
  if (json) headers["content-type"] = "application/json";
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return headers;
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 30_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readMaybeJson(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

//#endregion
//#region 音频流路由

const AUDIO_MIME_FALLBACK = "application/octet-stream";

function handleArtifactRequest(req, res, artifacts) {
  const token = decodeURIComponent(req.url.slice(ARTIFACT_PREFIX.length + 1).split("?")[0]);
  if (!token || token.includes("..")) {
    writeJson(res, 404, { ok: false, code: "not-found", message: "artifact not found" });
    return;
  }
  const entry = artifacts.get(token);
  if (!entry || !existsSync(entry.path)) {
    writeJson(res, 404, { ok: false, code: "not-found", message: "artifact file not found" });
    return;
  }
  const size = statSync(entry.path).size;
  res.writeHead(200, {
    "content-type": entry.mime || AUDIO_MIME_FALLBACK,
    "content-length": size,
    "cache-control": "no-store",
  });
  createReadStream(entry.path).pipe(res);
}

//#endregion
//#region tts_generate 工具

function buildMeta(value) {
  return {
    url: value.url,
    filePath: value.filePath,
    model: value.model,
    voice: value.voice,
    language: value.language || "",
    format: value.format,
    durationSeconds: value.durationSeconds ?? null,
    bytes: value.bytes,
    ...(typeof value.seed === "number" ? { seed: value.seed } : {}),
    ...(typeof value.rmsDbfs === "number" ? { rmsDbfs: value.rmsDbfs } : {}),
    ...(typeof value.sampling === "string" ? { sampling: value.sampling } : {}),
    ...(typeof value.voiceUsed === "string" ? { voiceUsed: value.voiceUsed } : {}),
    ...(typeof value.voiceMode === "string" ? { voiceMode: value.voiceMode } : {}),
    ...(typeof value.promptCache === "string" ? { promptCache: value.promptCache } : {}),
    ...(typeof value.tokenBudget === "string" ? { tokenBudget: value.tokenBudget } : {}),
    ...(value.truncated === true ? { truncated: true } : {}),
  };
}

// 生成旋钮参数说明（与 core.js GEN_PARAMS 一一对应）。当前部署（ai395/ai4090
// llama-swap env）默认：seed=42, temperature=0.5, top_p=0.9, top_k=40,
// subtalker_temperature=0.4, target_dbfs=-19, true_peak_dbfs=-1.5；env 改动后
// 以响应头 X-Tts-Sampling / X-Tts-Seed 回显为准。
function buildTtsTool({ current, publicBase, registerArtifact, logger }) {
  return defineTool({
    name: "tts_generate",
    description:
      "Generate speech audio via the configured OpenAI-compatible /v1/audio/speech endpoint (default http://ai395:8080/v1/audio, Qwen3-TTS). Saves the audio into the session workspace and returns the local file path plus a browser-playable URL. Default model is Qwen3-TTS-12Hz-1.7B-Base (voice-clone): `voice` names an anchor — the server anchors (vivian/serena/uncle_fu/dylan/eric/ryan/aiden/ono_anna/sohee, rendered from the original presets) or the plugin style anchors announcer_m/f, young_m/f, middle_m/f, elder_m/f, bright_m/f, lively_m/f; GET /v1/audio/voices on the endpoint lists what is currently registered, and unknown names fail with the server listing available ones. For one-off cloning pass refAudio (+refText for ICL; xVectorOnly for timbre-only) — this overrides voice and does NOT register anything. Style/emotion `instructions` (wire: instruct) only work on the CustomVoice model (ai395 alias qwen3-tts-presets; it also takes the 9 original preset ids) — Base rejects instruct and the plugin will drop it with a note; choose a style anchor instead. Free-form voice descriptions need the VoiceDesign checkpoint. Generation knobs (all optional, resolved as tool arg > plugin setting > server default): the server pins sampling by deployment (ai395 seed=42 => the SAME request yields byte-identical audio). Pass `seed` >=0 to pin or -1 to re-roll a fresh random seed per call. temperature/topP/topK/doSample/repetitionPenalty steer the talker; subtalker* steer the acoustic sub-talker (the direct source of loudness/timbre jitter). targetDbfs+truePeakDbfs level-match clips (deployment default -19 dBFS, ceiling -1.5, never clips — achieved level comes back as rmsDbfs). maxNewTokens bounds generation (server auto-budgets 128+6/char capped at 2048; if X-Tts-Truncated comes back true the clip was cut — raise maxNewTokens or split text). speed (0,4] time-stretches. The result echoes the actually-used seed, resolved voice/mode (icl/xvec/preset), prompt-cache state, token budget and truncation flag from server headers.",
    parameters: {
      text: {
        type: "string",
        required: true,
        description: "Text to speak. Up to 16000 characters.",
      },
      voice: {
        type: "string",
        description:
          "Voice. On the Base (voice-clone) model: an anchor name — server anchors (vivian / serena / uncle_fu / dylan / eric / ryan / aiden / ono_anna / sohee) plus the plugin style anchors (announcer_m / announcer_f 标准播音, young_m / young_f 青年, middle_m / middle_f 中年, elder_m / elder_f 老年, bright_m / bright_f 明快, lively_m / lively_f 活泼). On CustomVoice (ai395 alias qwen3-tts-presets): one of the 9 built-in presets. On VoiceDesign: a free-form voice description. Defaults to the plugin setting (empty -> server default_voice).",
      },
      language: {
        type: "string",
        description: "Language: Chinese / English / Japanese / Korean / ... . Empty = auto (preset native language; on Base the anchor's own language, then server Auto).",
      },
      instructions: {
        type: "string",
        description: "Style/emotion/pace instruction, e.g. 用温和从容的语气说 / speak cheerfully. Empty = plugin setting. NOTE: only CustomVoice honors this — the server rejects instruct on Base with 400, so on Base the plugin drops it and emits a note; pick a style anchor instead.",
      },
      model: {
        type: "string",
        description: "Model id served by the endpoint (…-CustomVoice or …-VoiceDesign). Defaults to the plugin setting.",
      },
      format: {
        type: "string",
        enum: FORMATS,
        description: "Audio output format (server-verified set). Default wav.",
      },
      sampleRate: {
        type: "integer",
        description: "Output sample rate Hz: 0 = server native (default), 8000 or 24000. NOTE: the Qwen3-TTS server ignores this and always emits 24000 Hz.",
      },
      // ---- 内联 voice-clone（仅 Base 模型；ref_audio 优先于 voice 锚点）----
      refAudio: {
        type: "string",
        description: "Inline clone reference (Base model only): a local audio file path in the session/workspace (the plugin reads it and sends base64), an http(s) URL, or raw base64/data-URI audio. Overrides `voice`. Must be non-silent, 1-30 s.",
      },
      refText: {
        type: "string",
        description: "Exact transcript of refAudio, required for ICL cloning (anchors prosody/rate, not just timbre). Omit only with xVectorOnly=true (timbre-only clone).",
      },
      xVectorOnly: {
        type: "boolean",
        description: "Clone speaker embedding only — timbre without prosody anchor. true skips ref_text requirements; weaker for multi-segment consistency.",
      },
      // ---- 生成旋钮（工具参数 > 插件设置 > 服务端默认）----
      seed: {
        type: "integer",
        description: "Reproducibility seed: >=0 pins generation (same request => byte-identical audio); -1 = re-roll a fresh random seed for this call (varied takes). Omit = plugin setting, whose empty value follows the server deployment seed.",
      },
      temperature: {
        type: "number",
        description: "Talker sampling temperature (>= 0). Higher = wilder/expressive, lower = steadier/announcer-like. Server deployment default ~0.5.",
      },
      topP: {
        type: "number",
        description: "Talker nucleus sampling top_p, (0, 1]. Server default ~0.9.",
      },
      topK: {
        type: "integer",
        description: "Talker top_k sampling, >= 1. Server default ~40.",
      },
      doSample: {
        type: "boolean",
        description: "Talker sampling on/off. false = greedy decoding (most stable, monotone). Omit = server default (true).",
      },
      repetitionPenalty: {
        type: "number",
        description: "Repetition penalty for the talker, > 0 (1 = off). Raises with runaway repeats. Server default: unset (1).",
      },
      subtalkerTemperature: {
        type: "number",
        description: "Acoustic sub-talker temperature (>= 0) — direct source of loudness/timbre jitter. Server default ~0.4.",
      },
      subtalkerTopP: {
        type: "number",
        description: "Sub-talker top_p, (0, 1].",
      },
      subtalkerTopK: {
        type: "integer",
        description: "Sub-talker top_k, >= 1.",
      },
      subtalkerDoSample: {
        type: "boolean",
        description: "Sub-talker sampling on/off. false = deterministic acoustic decode.",
      },
      maxNewTokens: {
        type: "integer",
        description: "Max generated tokens (> 0). Long text needs more; small values truncate audio.",
      },
      targetDbfs: {
        type: "number",
        description: "Level-match target, gated-RMS dBFS (<= 0; -19 ≈ -16 LUFS for speech). Clips that would exceed truePeakDbfs come out quieter instead of clipping. Omit = server default (-19); there is no per-request 'off' switch.",
      },
      truePeakDbfs: {
        type: "number",
        description: "True-peak ceiling dBFS (<= 0) for level matching. Server default -1.5.",
      },
      speed: {
        type: "number",
        description: "Playback speed, (0, 4]: 2.0 = twice as fast (time-stretch, pitch preserved). 1.0 = natural.",
      },
      fileName: {
        type: "string",
        description: "Output file name (extension optional). Auto-named when omitted.",
      },
      extraParams: {
        type: "string",
        description: 'Extra server params as a JSON object string, merged into the request body last (can override the knobs above), e.g. {"temperature":0.3,"max_new_tokens":2048}.',
      },
    },
    // 宿主 dsh-tools 的真实契约：defineTool 要 output:{render,presentationMeta?}，
    // tools.register 进一步强制 output.schema（object 根 + 显式 additionalProperties）。
    // 历史教训：0.1.0/0.1.1 键名写成 presentation.presentResult → defineTool 抛
    // TypeError；0.1.2 缺 schema → register 报 "must be a value schema object"。
    output: {
      schema: {
        type: "object",
        properties: {
          filePath: { type: "string" },
          url: { type: "string" },
          fileName: { type: "string" },
          bytes: { type: "number" },
          format: { type: "string" },
          model: { type: "string" },
          voice: { type: "string" },
          language: { type: "string" },
          instructions: { type: "string" },
          durationSeconds: { type: "number" },
          sampleRate: { type: "number" },
          elapsedSeconds: { type: "number" },
          seed: { type: "number" },
          rmsDbfs: { type: "number" },
          sampling: { type: "string" },
          voiceUsed: { type: "string" },
          voiceMode: { type: "string" },
          promptCache: { type: "string" },
          tokenBudget: { type: "string" },
          truncated: { type: "boolean" },
          notes: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
      render(args, value) {
        const lines = [
          `语音已生成：${value.filePath}`,
          `时长 ${value.durationSeconds ?? "?"}s · ${value.sampleRate ?? "?"} Hz · ${value.bytes} 字节 · ${value.format}`,
          `模型 ${value.model} · 音色 ${value.voice}${value.language ? ` · 语言 ${value.language}` : ""}`,
        ];
        const genBits = [];
        if (typeof value.seed === "number") genBits.push(`seed ${value.seed}`);
        if (typeof value.rmsDbfs === "number") genBits.push(`RMS ${value.rmsDbfs} dBFS`);
        if (genBits.length) lines.push(`生成：${genBits.join(" · ")}`);
        const anchorBits = [];
        if (value.voiceUsed) anchorBits.push(`锚点 ${value.voiceUsed}`);
        if (value.voiceMode && value.voiceMode !== "preset") anchorBits.push(value.voiceMode);
        if (value.promptCache && value.promptCache !== "n/a") anchorBits.push(`cache:${value.promptCache}`);
        if (value.tokenBudget) anchorBits.push(`budget ${value.tokenBudget}`);
        if (value.truncated) anchorBits.push("⚠ 已截断");
        if (anchorBits.length) lines.push(`音色：${anchorBits.join(" · ")}`);
        if (typeof value.sampling === "string" && value.sampling) lines.push(`生效采样：${value.sampling}`);
        lines.push(`浏览器播放：${value.url}`);
        for (const note of value.notes || []) lines.push(`注意：${note}`);
        lines.push(`结果 JSON：${JSON.stringify(buildMeta(value))}`);
        return [{ type: "text", text: lines.join("\n") }];
      },
      presentationMeta(args, value) {
        return buildMeta(value);
      },
    },
    presentCall(args) {
      return {
        card: "generic",
        kind: "other",
        title: "生成语音",
        rawInput: {
          text: args.text,
          ...(args.voice ? { voice: String(args.voice) } : {}),
          ...(args.model ? { model: String(args.model) } : {}),
        },
      };
    },
    async execute(args, exec) {
      const cfg = current();
      if (!cfg.enabled) throw new Error("tts_generate 已在插件设置中禁用");

      const text = String(args.text ?? "").trim();
      if (!text) throw new Error("text 不能为空");
      if (text.length > MAX_TEXT_CHARS) {
        throw new Error(`text 超过 ${MAX_TEXT_CHARS} 字符上限（当前 ${text.length}）`);
      }

      const notes = [];
      const model = String(args.model || cfg.model).trim() || DEFAULT_MODEL;
      let base;
      try {
        base = normalizeEndpoint(cfg.endpoint);
      } catch (e) {
        throw new Error(`插件设置里的 endpoint 不合法: ${e.message}`);
      }

      // voice：设置缺省 → 按模型类型兜底（Base 留空交给服务端 default_voice）
      const baseModel = isBaseModel(model);
      const cwd = exec.agent?.session?.header?.cwd || process.cwd();
      let voiceRaw = String(args.voice ?? cfg.voice ?? "").trim();
      if (!voiceRaw) {
        if (baseModel) notes.push("未指定 voice，Base 模型将由服务端使用 default_voice 锚点");
        else {
          voiceRaw = isVoiceDesignModel(model) ? "一个自然沉稳的中文男声" : "uncle_fu";
          notes.push(`未指定 voice，已按模型类型使用默认值 "${voiceRaw}"`);
        }
      }
      const { voice, preset, inferredLanguage } = normalizeVoice(voiceRaw);
      if (!preset && !isVoiceDesignModel(model) && /customvoice/i.test(model)) {
        notes.push(`"${voice}" 不在 CustomVoice 预置音色里；部分服务端会直接拒绝（报错会带上可用列表），自由音色描述请改用 VoiceDesign 模型`);
      }
      if (baseModel && !preset && voice && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(voice.toLowerCase())) {
        notes.push(`"${voice}" 不是合法的锚点名（^[a-z0-9][a-z0-9._-]{0,63}$），服务端会拒绝；用设置页「测试连通性」查看已注册锚点`);
      }

      const language = String(args.language ?? cfg.language ?? "").trim() || (preset ? inferredLanguage : "");
      let instructions = args.instructions !== undefined ? String(args.instructions).trim() : cfg.instructions;
      if (baseModel && instructions) {
        // 服务端对 Base 的 instruct 直接 400（风格要锚在参考音频里）——丢弃并留痕，
        // 免得全局默认指令把每次 Base 合成都打挂。
        notes.push(`Base(voice-clone) 模型不支持 instruct，风格指令 "${instructions}" 已忽略；换风格锚点（announcer_m/young_f/…）或改用 model=qwen3-tts-presets`);
        instructions = "";
      }
      const format = normalizeFormat(args.format ?? cfg.format);
      const sampleRate = normalizeSampleRate(args.sampleRate ?? cfg.sampleRate);
      const extra = parseExtraParams(args.extraParams);
      // 内联克隆：本地文件 → base64（服务端 normalize_ref 认 base64；它自己
      // 的 sniffing 对含 "/" 的 base64 是坏的）；URL/data-URI/服务端路径原样透传。
      let refAudio = String(args.refAudio ?? "").trim();
      if (refAudio && !/^(https?:\/\/|data:)/i.test(refAudio)) {
        const abs = path.resolve(cwd, refAudio);
        if (refAudio.length <= 1024 && existsSync(abs) && statSync(abs).isFile()) {
          refAudio = (await readFile(abs)).toString("base64");
          notes.push(`refAudio 已读取本地文件并转 base64 上传（${path.basename(abs)}，仅本次生效，不注册到锚点库）`);
        }
      }
      const refText = String(args.refText ?? "").trim();
      const xVectorOnly = typeof args.xVectorOnly === "boolean" ? args.xVectorOnly : undefined;
      // 生成旋钮：工具参数 > 插件设置 > 服务端默认（不发送）。seed=-1/"random"
      // 在这里就落成一个具体随机数，随 X-Tts-Seed 回显可复现。
      const { wire: genWire } = resolveGenParams({ args, cfg, notes });

      const payload = buildSpeechPayload({
        model, input: text, voice, language, instruct: instructions, format, sampleRate,
        gen: genWire,
        refAudio: refAudio || undefined,
        refText: refText || undefined,
        xVectorOnly,
        extra,
      });

      const speechUrl = deriveSpeechUrl(base);
      logger?.info?.(`tts_generate → POST ${speechUrl} model=${model} voice=${voice} format=${format}${Object.keys(genWire).length ? ` gen=${JSON.stringify(genWire)}` : ""}`);
      const t0 = Date.now();
      const res = await fetchWithTimeout(
        speechUrl,
        { method: "POST", headers: requestHeaders(cfg.apiKey, true), body: JSON.stringify(payload) },
        Math.max(30, cfg.timeoutSec) * 1000,
      );
      if (!res.ok) {
        const body = await readMaybeJson(res);
        throw new Error(`语音合成失败 — ${formatApiError(res.status, body)}`);
      }
      const audio = Buffer.from(await res.arrayBuffer());
      if (!audio.length) throw new Error("服务端返回了空音频");

      const outputDir = path.resolve(cwd, cfg.outputDir || DEFAULT_OUTPUT_DIR);
      await mkdir(outputDir, { recursive: true });
      const fileName = outputFileName({
        text,
        voice,
        format,
        fileName: args.fileName ? String(args.fileName) : "",
      });
      const filePath = path.join(outputDir, fileName);
      await writeFile(filePath, audio);

      const token = registerArtifact(filePath, fileName, MIME_BY_FORMAT[format] || AUDIO_MIME_FALLBACK);
      // 缺头时保持缺省：Number(null) === 0 会把"无信息"伪装成有效数值
      const duration = Number.parseFloat(res.headers.get("x-audio-duration-seconds") ?? "");
      const outSampleRate = Number.parseInt(res.headers.get("x-audio-sample-rate") ?? "", 10);
      // 服务端"生成旋钮"回显：实际种子 / 电平对齐后的门控 RMS / 最终生效采样 JSON
      const seedUsed = Number.parseInt(res.headers.get("x-tts-seed") ?? "", 10);
      const rmsDbfs = Number.parseFloat(res.headers.get("x-audio-rms-dbfs") ?? "");
      const sampling = (res.headers.get("x-tts-sampling") || "").trim();
      // Base voice-clone 回显（v0.1.6）：解析到的锚点、克隆模式、prompt 缓存、
      // token 预算与截断旗标。X-Tts-Truncated=true 意味着音频被预算切尾。
      const voiceUsed = (res.headers.get("x-tts-voice") || "").trim();
      const voiceMode = (res.headers.get("x-tts-voice-mode") || "").trim();
      const promptCache = (res.headers.get("x-tts-prompt-cache") || "").trim();
      const tokenBudget = (res.headers.get("x-tts-max-new-tokens") || "").trim();
      const truncated = (res.headers.get("x-tts-truncated") || "").trim().toLowerCase() === "true";
      if (truncated) {
        notes.push(`音频被 token 预算截断（budget ${tokenBudget || "?"}）：talker 没有自然收尾，请加大 maxNewTokens 或拆分文本重新生成`);
      }

      return {
        filePath,
        url: `${publicBase}${ARTIFACT_PREFIX}/${token}`,
        fileName,
        bytes: audio.length,
        format,
        model,
        voice,
        ...(voiceUsed ? { voiceUsed } : {}),
        ...(voiceMode ? { voiceMode } : {}),
        ...(promptCache ? { promptCache } : {}),
        ...(tokenBudget ? { tokenBudget } : {}),
        ...(truncated ? { truncated } : {}),
        language,
        ...(instructions ? { instructions } : {}),
        ...(Number.isFinite(duration) ? { durationSeconds: duration } : {}),
        ...(Number.isFinite(outSampleRate) ? { sampleRate: outSampleRate } : {}),
        ...(Number.isFinite(seedUsed) ? { seed: seedUsed } : {}),
        ...(Number.isFinite(rmsDbfs) ? { rmsDbfs } : {}),
        ...(sampling ? { sampling } : {}),
        elapsedSeconds: Number(((Date.now() - t0) / 1000).toFixed(2)),
        ...(notes.length ? { notes } : {}),
      };
    },
  });
}

//#endregion
//#region 插件

function apply(ctx, config) {
  const logger = ctx.logger;
  const current = () => normalizeConfig(resolveConfig(config));
  const artifacts = new Map();
  const toolHealth = { error: "" };

  const registerArtifact = (filePath, name, mime) => {
    const token = randomBytes(18).toString("base64url");
    artifacts.set(token, { path: path.resolve(filePath), name, mime });
    while (artifacts.size > 200) {
      const oldest = artifacts.keys().next().value;
      artifacts.delete(oldest);
    }
    return token;
  };

  const getDescriptor = () => {
    let settings;
    try {
      settings = ctx.get("settings");
    } catch {
      settings = undefined;
    }
    if (!settings || typeof settings.describe !== "function") return undefined;
    try {
      return settings.describe({ redactSecrets: true }).find((candidate) => String(candidate.ns) === NS);
    } catch {
      return undefined;
    }
  };

  const describe = async () => {
    const descriptor = getDescriptor();
    let toolNames = [];
    let toolError = "";
    try {
      const toolRuntime = ctx.get("tools");
      toolNames = toolRuntime && typeof toolRuntime.schemas === "function"
        ? toolRuntime.schemas().map((schema) => schema.name)
        : [];
    } catch (error) {
      toolError = error instanceof Error ? error.message : String(error);
    }
    return {
      ok: true,
      value: {
        ns: NS,
        version: PLUGIN_VERSION,
        revision: descriptor ? descriptor.revision : 0,
        config: descriptor ? descriptor.value : publicConfig(current()),
        secrets: descriptor && Array.isArray(descriptor.secrets) ? descriptor.secrets : [],
        presets: VOICE_PRESETS,
        profiles: VOICE_PROFILES,
        formats: FORMATS,
        defaultEndpoint: DEFAULT_ENDPOINT,
        defaultModel: DEFAULT_MODEL,
        toolRegistered: toolNames.includes("tts_generate"),
        toolNames,
        toolError: [toolError, toolHealth.error].filter(Boolean).join(" | "),
      },
    };
  };

  const save = async (body) => {
    if (body === null || typeof body !== "object") {
      return { ok: false, code: "bad-request", message: "malformed save request" };
    }
    const cfg = current();
    let endpoint, format, sampleRate;
    try {
      endpoint = normalizeEndpoint(body.endpoint ?? cfg.endpoint);
      format = normalizeFormat(body.format ?? cfg.format);
      sampleRate = normalizeSampleRate(body.sampleRate ?? cfg.sampleRate);
    } catch (error) {
      return { ok: false, code: "invalid-config", message: error instanceof Error ? error.message : String(error) };
    }
    // 生成旋钮：非法值收集报错，合法值规范成字符串存（"" = 不发送）
    const genSanitized = sanitizeGenConfig(body, cfg);
    if (genSanitized.errors.length) {
      return { ok: false, code: "invalid-config", message: `生成参数不合法：${genSanitized.errors.join("；")}` };
    }
    const timeoutSec = Number(body.timeoutSec ?? cfg.timeoutSec);
    if (!Number.isInteger(timeoutSec) || timeoutSec < 10 || timeoutSec > 3600) {
      return { ok: false, code: "invalid-config", message: "timeoutSec 必须是 10–3600 的整数" };
    }
    const outputDir = String(body.outputDir ?? cfg.outputDir).trim();
    if (!outputDir) return { ok: false, code: "invalid-config", message: "outputDir 不能为空" };
    const model = String(body.model ?? cfg.model).trim();
    const voice = body.voice !== undefined ? String(body.voice).trim() : cfg.voice;
    const language = body.language !== undefined ? String(body.language).trim() : cfg.language;
    const instructions = body.instructions !== undefined ? String(body.instructions).trim() : cfg.instructions;

    const ops = [
      { op: "set", path: ["enabled"], value: body.enabled !== false },
      { op: "set", path: ["endpoint"], value: endpoint },
      { op: "set", path: ["model"], value: model },
      { op: "set", path: ["voice"], value: voice },
      { op: "set", path: ["language"], value: language },
      { op: "set", path: ["instructions"], value: instructions },
      { op: "set", path: ["format"], value: format },
      { op: "set", path: ["sampleRate"], value: sampleRate },
      { op: "set", path: ["outputDir"], value: outputDir },
      { op: "set", path: ["timeoutSec"], value: timeoutSec },
      ...Object.entries(genSanitized.values).map(([key, value]) => ({ op: "set", path: [key], value })),
    ];
    if (typeof body.apiKey === "string" && body.apiKey.trim()) {
      ops.push({ op: "set", path: ["apiKey"], value: body.apiKey.trim() });
    } else if (body.clearApiKey === true) {
      ops.push({ op: "unset", path: ["apiKey"] });
    }

    const expectedRevision = typeof body.expectedRevision === "number" ? body.expectedRevision : undefined;
    try {
      await ctx.get("settings").mutate(NS, ops, expectedRevision);
    } catch (error) {
      if (error instanceof SettingsConflictError) {
        return { ok: false, code: "settings-conflict", message: error.message };
      }
      return { ok: false, code: "internal", message: error instanceof Error ? error.message : String(error) };
    }
    return describe();
  };

  // 探测端点：加载了哪些 TTS 模型、CustomVoice 有哪些预置音色。
  const test = async (body) => {
    const cfg = current();
    let base;
    try {
      base = normalizeEndpoint((body && body.endpoint) || cfg.endpoint);
    } catch (error) {
      return { ok: false, code: "invalid-endpoint", message: error instanceof Error ? error.message : String(error) };
    }
    const apiKey = body && typeof body.apiKey === "string" && body.apiKey.trim() ? body.apiKey.trim() : cfg.apiKey;
    const headers = requestHeaders(apiKey, false);
    const model = String((body && body.model) || cfg.model || DEFAULT_MODEL).trim();

    let models = [];
    let modelsError = "";
    try {
      const res = await fetchWithTimeout(deriveModelsUrl(base), { headers }, 10_000);
      const payload = await readMaybeJson(res);
      if (res.ok && payload && Array.isArray(payload.data)) models = pickAudioModels(payload);
      else modelsError = formatApiError(res.status, payload);
    } catch (error) {
      modelsError = error instanceof Error ? error.message : String(error);
    }

    let voices = [];
    let voicesKind = "";
    let defaultVoice = "";
    let anchorsDir = "";
    let voicesError = "";
    try {
      // GET /v1/audio/voices 会让 llama-swap 把目标模型换入（tts|ttsc 互斥时
      // 一次 swap 要 ~40s），超时给足。
      const res = await fetchWithTimeout(`${deriveVoicesUrl(base)}?model=${encodeURIComponent(model)}`, { headers }, 150_000);
      const payload = await readMaybeJson(res);
      if (res.ok && payload) {
        voices = normalizeVoiceEntries(payload);
        voicesKind = String(payload.kind || "");
        defaultVoice = String(payload.default_voice || "");
        anchorsDir = String(payload.anchors_dir || "");
      } else voicesError = formatApiError(res.status, payload);
    } catch (error) {
      voicesError = error instanceof Error ? error.message : String(error);
    }

    return { ok: true, value: { base, model, models, modelsError, voices, voicesKind, defaultVoice, anchorsDir, voicesError } };
  };

  // 宿主 webserver 路由表按 (kind, path) 键控、不区分 method——
  // 同一路径注册两条会抛 "duplicate exact route"（0.1.2 的 GET/POST /config 撞车，
  // 导致 /test 从未注册、设置页 404）。v0.1.3：describe/save/test 三条独立路径，
  // 并逐条注册 + 逐条容错，一条失败不再连坐其余。
  const bridgeRoutes = [
    {
      kind: "exact",
      method: "GET",
      path: `${BRIDGE_PREFIX}/config`,
      handler: async (req, res) => writeJson(res, 200, await describe()),
    },
    {
      kind: "exact",
      method: "POST",
      path: `${BRIDGE_PREFIX}/save`,
      handler: async (req, res) => {
        const body = await readJsonBody(req);
        const out = await save(body);
        writeJson(res, out.ok ? 200 : 400, out);
      },
    },
    {
      kind: "exact",
      method: "POST",
      path: `${BRIDGE_PREFIX}/test`,
      handler: async (req, res) => {
        const body = (await readJsonBody(req)) || {};
        const out = await test(body);
        writeJson(res, out.ok ? 200 : 400, out);
      },
    },
  ];

  // 设置桥 + 音频流路由
  ctx.inject(["webServer", "settings"], (sctx) => {
    // 配置页由本包的客户端半 lib/client.js（dsh.client 声明）在插件管理里渲染；
    // 与 dsh-video-gen / dsh-free-search / model-director 一致，关闭宿主自动生成页。
    sctx.effect(() => sctx.settings.configure({ auto: false }, ctx.fiber), "dsh-tts: settings page policy");

    sctx.effect(() => {
      const disposers = [];
      for (const route of bridgeRoutes) {
        try {
          disposers.push(sctx.webServer.register(route));
        } catch (error) {
          logger.error(`dsh-tts: 桥路由注册失败 ${route.method} ${route.path} — ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      try {
        disposers.push(
          sctx.webServer.register({
            kind: "prefix",
            path: ARTIFACT_PREFIX,
            handler: (req, res) => handleArtifactRequest(req, res, artifacts),
          }),
        );
      } catch (error) {
        logger.error(`dsh-tts: artifact 路由注册失败 — ${error instanceof Error ? error.message : String(error)}`);
      }
      return () => {
        for (const dispose of disposers) dispose();
      };
    }, "dsh-tts: settings and artifact routes");

    logger.info(`dsh-tts: bridge ready at ${BRIDGE_PREFIX} (${PLUGIN_VERSION})`);
  });

  // 工具注册
  ctx.inject(["tools", "webServer", "settings"], (sctx) => {
    let disposeTool = null;
    let lastToolError = "";
    const refresh = () => {
      if (disposeTool) {
        disposeTool();
        disposeTool = null;
      }
      if (!current().enabled) return;
      const publicBase = `http://127.0.0.1:${sctx.webServer.port}`;
      try {
        disposeTool = sctx.tools.register(buildTtsTool({ current, publicBase, registerArtifact, logger }));
        toolHealth.error = "";
      } catch (error) {
        toolHealth.error = error instanceof Error ? error.message : String(error);
        logger.error(`dsh-tts: tts_generate 注册失败 — ${toolHealth.error}`);
      }
    };

    sctx.effect(() => {
      refresh();
      return () => {
        if (disposeTool) {
          disposeTool();
          disposeTool = null;
        }
      };
    }, "dsh-tts: tts_generate tool");

    sctx.on("settings/document-updated", (ns) => {
      if (String(ns) === NS) refresh();
    });
  });

  logger.info(
    `dsh-tts: ready (${PLUGIN_VERSION}) — configure at Plugins → dsh-tts → ${NS}; tool: tts_generate`,
  );
}

export { Config, apply, buildTtsTool, PLUGIN_VERSION, NS, BRIDGE_PREFIX, ARTIFACT_PREFIX };
