// dsh-tts — 纯逻辑层（无宿主依赖，可独立测试）
//
// 负责：端点归一化、音色预设、payload 组装、文件名、错误格式化。
// 所有对 OpenAI 兼容 /v1/audio 服务的假设都集中在这里，便于适配不同后端。

// 与服务端 qwen3-tts-server.py 实测一致（2026-12 校验过 ai395/ai4090 两台）：
// response_format 只接受 wav / mp3 / flac / ogg，pcm / aac / opus 会 400。
export const FORMATS = ["wav", "mp3", "flac", "ogg"];

export const MIME_BY_FORMAT = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  flac: "audio/flac",
  ogg: "audio/ogg",
};

// Qwen3-TTS CustomVoice 系列的 9 个预置音色（服务端 id 为小写下划线）。
export const VOICE_PRESETS = {
  vivian:   { desc: "明亮、略带锋锐的年轻女声",       lang: "Chinese",  gender: "female" },
  serena:   { desc: "温暖柔和的年轻女声",             lang: "Chinese",  gender: "female" },
  uncle_fu: { desc: "低沉醇厚的成熟男声",             lang: "Chinese",  gender: "male" },
  dylan:    { desc: "清亮自然的北京年轻男声",         lang: "Chinese",  gender: "male", dialect: "Beijing" },
  eric:     { desc: "略带沙哑明亮感的成都男声",       lang: "Chinese",  gender: "male", dialect: "Sichuan" },
  ryan:     { desc: "节奏感强的动态男声",             lang: "English",  gender: "male" },
  aiden:    { desc: "中频清晰的阳光美式男声",         lang: "English",  gender: "male" },
  ono_anna: { desc: "轻快俏皮的日语女声",             lang: "Japanese", gender: "female" },
  sohee:    { desc: "情感丰富的温暖韩语女声",         lang: "Korean",   gender: "female" },
};

// 官方模型卡里的展示写法（Uncle_Fu / Ono_Anna）也要能用。
export const VOICE_ALIASES = {
  uncle_fu: "uncle_fu",
  ono_anna: "ono_anna",
};

export function normalizeVoice(raw) {
  const v = String(raw ?? "").trim();
  if (!v) return { voice: "", preset: false, inferredLanguage: "" };
  const key = v.toLowerCase().replace(/[\s-]+/g, "_");
  if (VOICE_PRESETS[key]) {
    return { voice: key, preset: true, inferredLanguage: VOICE_PRESETS[key].lang };
  }
  const alias = VOICE_ALIASES[key];
  if (alias) return { voice: alias, preset: true, inferredLanguage: VOICE_PRESETS[alias].lang };
  // 插件风格锚点（Base 模型上的注册锚点名，见 VOICE_PROFILES）
  if (VOICE_PROFILES[key]) {
    return { voice: key, preset: true, inferredLanguage: VOICE_PROFILES[key].language, profile: true };
  }
  return { voice: v, preset: false, inferredLanguage: "" };
}

export function isVoiceDesignModel(model) {
  return /voicedesign/i.test(String(model || ""));
}

// Base（voice-clone）checkpoint：没有内置音色，voice 指锚点、ref_audio 走内联克隆。
// 部署上主入口是 Qwen3-TTS-12Hz-1.7B-Base（别名 qwen3-tts / qwen3-tts-clone）。
export function isBaseModel(model) {
  return /(?:^|[-_.])base(?:$|[-_.])|clone/i.test(String(model || ""));
}

// ---------------------------------------------------------------------------
// Voice-clone 锚点（Base checkpoint）
//
// Base 模型 spk_id 为空，voice 字段是锚点名（服务端 ANCHORS_DIR 里的 <name>.wav
// + .json/.txt sidecar）。命名规则与服务端 ANCHOR_NAME_RE 保持一致；违例直接
// 400 invalid voice name。GET /v1/audio/voices（Base）返回结构化锚点列表。
//
// 插件自带一套"风格锚点目录"（VOICE_PROFILES）：先用仍在线的 CustomVoice
// 入口（别名 qwen3-tts-presets；注意 unlisted 模型名不可路由，只有别名可用）
// 按 instruct 渲染一段固定参考句，再 POST /v1/audio/voices 注册为锚点。
// 开通动作在装机时跑一次（scripts/provision-profiles.mjs），之后工具里用
// voice=<锚点名> 直接调用，风格（语速/语调/年龄感）被 ICL 锚定。
// ---------------------------------------------------------------------------

export const ANCHOR_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// 全部 profile 共用的参考句（约 44 字 ≈ 12 s，落在服务端 1–30 s 校验里）。
// instruct 决定渲染风格，同一句保证 profile 之间只差"怎么说"。
export const PROFILE_REF_TEXT = "各位听众朋友，大家好。欢迎收听今天的节目，接下来我们一起看看最近的几则新闻，还有明天的天气情况。";

export const VOICE_PROFILES = {
  announcer_m: { desc: "标准播音男声 · 字正腔圆沉稳大气", preset: "uncle_fu", instruct: "标准普通话新闻播音腔，字正腔圆，沉稳大气", language: "Chinese" },
  announcer_f: { desc: "标准播音女声 · 端庄大方吐字清晰", preset: "serena", instruct: "标准普通话新闻播音腔，端庄大方，吐字清晰", language: "Chinese" },
  young_m: { desc: "青年男声 · 二十岁出头轻松自然", preset: "dylan", instruct: "二十岁出头的年轻男生，轻松自然地聊天", language: "Chinese" },
  young_f: { desc: "青年女声 · 年轻明快亲切自然", preset: "serena", instruct: "年轻女孩轻松聊天的语气，自然明快", language: "Chinese" },
  middle_m: { desc: "中年男声 · 成熟稳重语速偏缓", preset: "uncle_fu", instruct: "四十岁中年男性，成熟稳重，语速偏慢", language: "Chinese" },
  middle_f: { desc: "中年女声 · 知性温婉娓娓道来", preset: "serena", instruct: "四十岁中年女性，知性温婉，娓娓道来的语气", language: "Chinese" },
  elder_m: { desc: "老年男声 · 语速缓慢略带沧桑", preset: "uncle_fu", instruct: "七十岁老年男性，语速缓慢，嗓音略带沧桑", language: "Chinese" },
  elder_f: { desc: "老年女声 · 慈祥缓慢亲切平和", preset: "serena", instruct: "七十岁老奶奶，语速缓慢，慈祥亲切", language: "Chinese" },
  bright_m: { desc: "明快男声 · 清朗有精神节奏轻快", preset: "dylan", instruct: "语气明快爽朗，节奏轻快，积极向上", language: "Chinese" },
  bright_f: { desc: "明快女声 · 笑音明显轻快向上", preset: "vivian", instruct: "语气明快，带着笑意，轻快向上", language: "Chinese" },
  lively_m: { desc: "活泼男声 · 俏皮逗趣语调起伏", preset: "dylan", instruct: "活泼逗趣，语调起伏夸张，充满干劲", language: "Chinese" },
  lively_f: { desc: "活泼女声 · 俏皮灵动语调飞扬", preset: "vivian", instruct: "活泼俏皮，灵动可爱，语调起伏明显", language: "Chinese" },
};

// 风格锚点的参考句渲染请求（发给 CustomVoice 入口；instruct 只在那里有效）。
export function profileRenderRequest(id, { model = "qwen3-tts-presets", seed = 42, temperature = 0.6 } = {}) {
  const p = VOICE_PROFILES[id];
  if (!p) throw new Error(`未知的音色锚点 profile "${id}"，可选：${Object.keys(VOICE_PROFILES).join(" / ")}`);
  if (!VOICE_PRESETS[p.preset]) throw new Error(`profile "${id}" 的源音色 ${p.preset} 不在 CustomVoice 预置里`);
  return {
    model,
    input: PROFILE_REF_TEXT,
    voice: p.preset,
    language: p.language,
    instruct: p.instruct,
    response_format: "wav",
    seed,
    temperature,
    max_new_tokens: 512,
  };
}

// 锚点元信息归一化：Base 返回对象数组，CustomVoice 返回字符串数组。
export function normalizeVoiceEntries(payload) {
  const raw = Array.isArray(payload?.voices) ? payload.voices : [];
  return raw.map((v) => (typeof v === "string"
    ? { name: v, icl: null, seconds: null, language: null, source: null }
    : { name: String(v.name || ""), icl: !!v.icl, x_vector_only: !!v.x_vector_only,
        seconds: Number.isFinite(Number(v.seconds)) ? Number(v.seconds) : null,
        language: v.language || null, source: v.source || null }));
}

// 接受 origin、/v1、/v1/audio、/v1/audio/speech 或自定义前缀路径，归一化为 audio 基址。
export function normalizeEndpoint(raw) {
  let s = String(raw || "").trim();
  if (!s) throw new Error("endpoint 不能为空");
  if (!/^https?:\/\//i.test(s)) throw new Error(`endpoint 必须以 http:// 或 https:// 开头: ${s}`);
  s = s.replace(/\/+$/, "");
  if (/\/speech$/i.test(s)) s = s.replace(/\/speech$/i, "");
  if (/\/v1$/i.test(s)) s = `${s}/audio`;
  else if (!/\/v1\/audio$/i.test(s)) {
    const u = new URL(s);
    if (u.pathname === "" || u.pathname === "/") s = `${s}/v1/audio`;
  }
  return s;
}

export function deriveSpeechUrl(audioBase) {
  return `${audioBase}/speech`;
}

export function deriveVoicesUrl(audioBase) {
  return `${audioBase}/voices`;
}

export function deriveModelsUrl(audioBase) {
  const u = new URL(audioBase);
  return `${u.protocol}//${u.host}/v1/models`;
}

export function normalizeFormat(raw, fallback = "wav") {
  const f = String(raw || fallback).toLowerCase().trim();
  if (!FORMATS.includes(f)) {
    throw new Error(`不支持的格式 "${raw}"，Qwen3-TTS 端点可选：${FORMATS.join(" / ")}`);
  }
  return f;
}

export function normalizeSampleRate(raw, fallback = 0) {
  if (raw === null || raw === undefined || raw === "") return 0;
  const n = Number(raw);
  if (n !== 0 && n !== 8000 && n !== 24000) {
    throw new Error(`sampleRate 只能是 0（原生）/ 8000 / 24000，收到 ${raw}`);
  }
  return n;
}

// ---------------------------------------------------------------------------
// 生成参数（2026-12 qwen3-tts-server.py 服务端"旋钮"，实测验证过的字段名）
//
// wire 名是服务端 pydantic 的字段名，大小写/下划线都必须精确——发错名字会被
// pydantic 静默忽略（v0.1.4 的 instructions 就是这样一直没生效的）。
// 采样字段不传时服务端回落到 llama-swap env 里的部署默认（ai395 实测：
// seed=42, temperature=0.5, top_p=0.9, top_k=40, subtalker_temperature=0.4,
// target_dbfs=-19, true_peak_dbfs=-1.5）；实际生效值由响应头
// X-Tts-Sampling / X-Tts-Seed / X-Audio-Rms-Dbfs 回显。
//
// 插件设置里这些键都存字符串（"" = 不发送），工具参数用原生类型；
// 解析优先级：工具参数 > 插件设置 > 服务端默认。
// ---------------------------------------------------------------------------

export const GEN_PARAMS = [
  // seed: >=0 钉住；-1 或 "random" = 每次现场随机（服务端 env 已钉 42 时用这个解锁）
  { key: "seed", wire: "seed", type: "seed" },
  { key: "temperature", wire: "temperature", type: "nonneg" },
  { key: "topP", wire: "top_p", type: "prob" },
  { key: "topK", wire: "top_k", type: "posint" },
  { key: "doSample", wire: "do_sample", type: "bool" },
  { key: "repetitionPenalty", wire: "repetition_penalty", type: "posnum" },
  { key: "subtalkerTemperature", wire: "subtalker_temperature", type: "nonneg" },
  { key: "subtalkerTopP", wire: "subtalker_top_p", type: "prob" },
  { key: "subtalkerTopK", wire: "subtalker_top_k", type: "posint" },
  { key: "subtalkerDoSample", wire: "subtalker_dosample", type: "bool" },
  { key: "maxNewTokens", wire: "max_new_tokens", type: "posint" },
  { key: "targetDbfs", wire: "target_dbfs", type: "nonpos" },
  { key: "truePeakDbfs", wire: "true_peak_dbfs", type: "nonpos" },
  { key: "speed", wire: "speed", type: "rate" },
];

function genTypeName(type) {
  switch (type) {
    case "seed": return '>=0 的整数（或 -1 / "random" = 每次随机）';
    case "nonneg": return ">= 0 的数值";
    case "prob": return "(0, 1] 的数值";
    case "posint": return ">= 1 的整数";
    case "posnum": return "> 0 的数值";
    case "nonpos": return "<= 0 的数值（dBFS）";
    case "rate": return "(0, 4] 的数值";
    case "bool": return "true / false";
    default: return "数值";
  }
}

// 校验并归一化单个生成参数；非法值抛错（调用方决定报错还是忽略）。
// seed 额外允许返回 "random" 哨兵（含 -1），由 resolveGenParams 落随机数。
export function coerceGenValue(def, value) {
  if (value === null || value === undefined || String(value).trim() === "") return undefined;
  if (def.type === "bool") {
    if (typeof value === "boolean") return value;
    const s = String(value).trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(s)) return true;
    if (["false", "0", "no", "off"].includes(s)) return false;
    throw new Error(`${def.key} 需为 ${genTypeName(def.type)}，收到 ${JSON.stringify(value)}`);
  }
  const bad = () => new Error(`${def.key} 需为 ${genTypeName(def.type)}，收到 ${JSON.stringify(value)}`);
  if (def.type === "seed") {
    const s = String(value).trim().toLowerCase();
    if (s === "random") return "random";
    const n = Number(s);
    if (!Number.isInteger(n) || n < -1) throw bad();
    return n;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw bad();
  switch (def.type) {
    case "nonneg": if (n < 0) throw bad(); return n;
    case "prob": if (!(n > 0 && n <= 1)) throw bad(); return n;
    case "posint": if (!Number.isInteger(n) || n < 1) throw bad(); return n;
    case "posnum": if (!(n > 0)) throw bad(); return n;
    case "nonpos": if (n > 0) throw bad(); return n;
    case "rate": if (!(n > 0 && n <= 4)) throw bad(); return n;
    default: return n;
  }
}

const DEFAULT_ROLL_SEED = () => Math.floor(Math.random() * 0x7fffffff);

// 按「工具参数 > 插件设置 > 不发送」解析全部生成参数，返回 wire 对象。
// 工具参数非法直接抛；设置里的历史脏值降级为 note，不阻断合成。
export function resolveGenParams({ args = {}, cfg = {}, notes = [], rollSeed } = {}) {
  const wire = {};
  const applied = [];
  for (const def of GEN_PARAMS) {
    let raw;
    let source;
    const argVal = args[def.key];
    if (argVal !== undefined && argVal !== null && String(argVal).trim() !== "") {
      raw = argVal;
      source = "args";
    } else if (cfg[def.key] !== undefined && cfg[def.key] !== null && String(cfg[def.key]).trim() !== "") {
      raw = cfg[def.key];
      source = "cfg";
    } else {
      continue;
    }
    let value;
    try {
      value = coerceGenValue(def, raw);
    } catch (e) {
      if (source === "cfg") {
        notes.push(`配置项 ${e.message}，本项已忽略（跟随服务端默认）`);
        continue;
      }
      throw e;
    }
    if (value === undefined) continue;
    if (value === "random" || (def.type === "seed" && value === -1)) {
      const rolled = (typeof rollSeed === "function" ? rollSeed : DEFAULT_ROLL_SEED)();
      wire[def.wire] = Math.max(0, Math.floor(Number(rolled)) || 0) & 0x7fffffff;
      applied.push(`${def.wire}=random(${wire[def.wire]})`);
      continue;
    }
    wire[def.wire] = value;
    applied.push(`${def.wire}=${value}`);
  }
  return { wire, applied };
}

// 设置页保存时校验生成参数；返回 { values: {key: 规范化字符串}, errors: [] }。
// 存储规范："" = 不发送；bool 存 "true"/"false"；数值存规范字符串。
export function sanitizeGenConfig(body = {}, cfg = {}) {
  const values = {};
  const errors = [];
  for (const def of GEN_PARAMS) {
    const raw = body[def.key] !== undefined ? body[def.key] : cfg[def.key];
    if (raw === null || raw === undefined) { values[def.key] = ""; continue; }
    const s = String(raw).trim();
    if (!s) { values[def.key] = ""; continue; }
    try {
      const v = coerceGenValue(def, s);
      if (v === undefined) { values[def.key] = ""; continue; }
      values[def.key] = v === "random" ? "random" : typeof v === "boolean" ? String(v) : String(v);
    } catch (e) {
      errors.push(e.message);
    }
  }
  return { values, errors };
}

// 组装 /speech 请求体；空值一律省略，避免部分后端把 "" 当合法值。
// instruct 是服务端的 wire 名（v0.1.4 发的是 instructions，被 pydantic 静默
// 丢弃，风格指令从未生效——0.1.5 起改发 instruct）。注意 Base（clone）模型
// 对非空 instruct 直接 400：风格要用参考音频锚定，调用侧负责分流。
// refAudio/refText/xVectorOnly 是 Base 的内联克隆三件套（ref_audio 优先于
// voice 锚点；ICL 模式必须带 ref_text，否则服务端 400）。
// gen 为 resolveGenParams() 的 wire 对象；extra 最后合并，可覆盖一切。
export function buildSpeechPayload({ model, input, voice, language, instruct, format, sampleRate, gen, refAudio, refText, xVectorOnly, extra }) {
  const payload = { model, input, voice: voice || undefined, response_format: format };
  if (language) payload.language = language;
  if (instruct) payload.instruct = instruct;
  if (sampleRate) payload.sample_rate = sampleRate; // Qwen3-TTS shim 忽略此字段（恒 24000），留给其它 OpenAI 兼容后端
  if (refAudio) payload.ref_audio = refAudio;
  if (refText) payload.ref_text = refText;
  if (xVectorOnly === true || xVectorOnly === false) payload.x_vector_only = xVectorOnly;
  if (gen && typeof gen === "object") Object.assign(payload, gen);
  if (extra && typeof extra === "object") Object.assign(payload, extra);
  return payload;
}

// 解析 --extra 风格的 JSON 字符串参数；非法或不是对象时报错。
export function parseExtraParams(raw) {
  if (raw === null || raw === undefined || raw === "") return {};
  if (typeof raw === "object") return raw;
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch (e) {
    throw new Error(`extraParams 必须是合法 JSON 对象: ${e.message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("extraParams 必须是非数组的 JSON 对象");
  }
  return parsed;
}

export function sanitizeFileName(raw) {
  const name = String(raw || "").trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_");
  return name.slice(0, 120);
}

// 保留中日韩字符的文件名 slug。
export function textSlug(text, maxLength = 24) {
  const cleaned = String(text || "")
    .replace(/[^0-9A-Za-z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (cleaned || "tts").slice(0, maxLength);
}

export function outputFileName({ text, voice, format, fileName }) {
  if (fileName) {
    const safe = sanitizeFileName(fileName);
    return /\.[a-z0-9]+$/i.test(safe) ? safe : `${safe}.${format}`;
  }
  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  // voice 部分保留下划线（uncle_fu 可读性更好），其余同 slug 规则
  const voiceSlug = String(voice || "voice")
    .replace(/[^0-9A-Za-z_\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 16) || "voice";
  return `tts_${ts}_${voiceSlug}_${textSlug(text, 16)}.${format}`;
}

export function formatApiError(status, body) {
  let detail = "";
  if (typeof body === "string") detail = body;
  else if (body && typeof body === "object") {
    detail = body.error?.message || body.message || body.error || body.detail || "";
    if (typeof detail !== "string") detail = JSON.stringify(detail);
    if (body.src) detail = `${detail} (src=${body.src})`;
  }
  detail = String(detail).slice(0, 500);
  return `HTTP ${status}${detail ? `: ${detail}` : ""}`;
}

export function pickAudioModels(modelsData) {
  const out = [];
  for (const m of modelsData?.data || []) {
    const caps = m.capabilities || {};
    const arch = m.architecture || {};
    const isAudio = caps.audio_speech || (arch.output_modalities || []).includes("audio");
    if (isAudio || /tts/i.test(m.id || "")) {
      out.push({ id: m.id, status: m.status?.value || "?" });
    }
  }
  return out;
}
