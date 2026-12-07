#!/usr/bin/env node
// dsh-tts 风格锚点开通脚本（一次性装机动作，可重跑、幂等）
//
// 流程（故意分两段，避免 Base ↔ CustomVoice 互斥 swap 来回 ping-pong）：
//   1. GET /v1/audio/voices?model=<base> 查已注册锚点，跳过已存在的（--force 覆盖）
//   2. 逐个渲染参考句：POST speech model=<presets>（CustomVoice，instruct 唯一
//      有效的地方）——第一轮请求会把卡换入 CustomVoice，之后连续渲染不再 swap
//   3. 批量注册：POST /v1/audio/voices model=<base>（第一轮请求换回 Base，
//      服务端校验 1–30s/非静音、落盘 <anchors>/<name>.wav+.json 并预热 prompt）
//
// 用法：
//   node scripts/provision-profiles.mjs
//     [--endpoint http://ai395:8080/v1/audio] [--presets-model qwen3-tts-presets]
//     [--base-model Qwen3-TTS-12Hz-1.7B-Base] [--only announcer_m,elder_f]
//     [--force] [--dry-run]
//
// 注意：unlisted 的 CustomVoice 模型名不可路由，presets 入口只能用别名
// qwen3-tts-presets（ai395 实测）。整个流程包含 2 次模型 swap（各 ~40s）。

import { PROFILE_REF_TEXT, VOICE_PROFILES, profileRenderRequest } from "../lib/core.js";

const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes(`--${name}`);

const endpoint = opt("endpoint", "http://ai395:8080/v1/audio").replace(/\/+$/, "");
const presetsModel = opt("presets-model", "qwen3-tts-presets");
const baseModel = opt("base-model", "Qwen3-TTS-12Hz-1.7B-Base");
const only = String(opt("only", "")).split(",").map((s) => s.trim()).filter(Boolean);
const force = has("force");
const dry = has("dry-run");

const ids = only.length ? only : Object.keys(VOICE_PROFILES);
for (const id of ids) {
  if (!VOICE_PROFILES[id]) throw new Error(`未知 profile "${id}"，可选：${Object.keys(VOICE_PROFILES).join(" / ")}`);
}

const voicesUrl = (model) => `${endpoint}/voices?model=${encodeURIComponent(model)}`;
const speechUrl = `${endpoint}/speech`;
// llama-swap 对非 OpenAI 标准路径的 POST 走 ?model=；个别版本不行时退回显式
// /upstream/<model>/ 前缀路由（两台机器日志里都验证过这条通道存在）。
async function postVoices(body) {
  const r1 = await fetch(voicesUrl(baseModel), {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(300_000),
  });
  if (r1.status === 404 || r1.status === 405) {
    const origin = new URL(endpoint).origin;
    const r2 = await fetch(`${origin}/upstream/${encodeURIComponent(baseModel)}/v1/audio/voices`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(300_000),
    });
    return r2;
  }
  return r1;
}

console.log(`endpoint=${endpoint}\npresets=${presetsModel} base=${baseModel}\n参考句 ${PROFILE_REF_TEXT.length} 字（全部 profile 共用，风格由 instruct 拉开）\n`);

// ---- 1. 现状 ----
let existing = new Set();
try {
  const r = await fetch(voicesUrl(baseModel), { signal: AbortSignal.timeout(150_000) });
  if (r.ok) existing = new Set((await r.json()).voices?.map((v) => (typeof v === "string" ? v : v.name)) || []);
  else console.warn(`warn: GET voices -> HTTP ${r.status}（可能模型未加载）`);
} catch (e) {
  console.warn(`warn: GET voices 失败：${e.message}`);
}
const todo = ids.filter((id) => force || !existing.has(id));
console.log(`已注册锚点 ${existing.size} 个；本次需要 ${todo.length}/${ids.length} 个${todo.length ? "" : "（全部就绪，--force 可重做）"}`);

if (dry) {
  for (const id of todo) {
    const p = VOICE_PROFILES[id];
    console.log(`  [dry] ${id} <- ${p.preset} + "${p.instruct}"`);
  }
  process.exit(0);
}
if (!todo.length) process.exit(0);

// ---- 2. 渲染（一次 CustomVoice 会话）----
const clips = new Map();
for (const id of todo) {
  const payload = profileRenderRequest(id, { model: presetsModel });
  const t0 = Date.now();
  let r;
  try {
    r = await fetch(speechUrl, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(300_000),
    });
  } catch (e) {
    throw new Error(`render ${id} 网络失败：${e.message}（模型 swap 超时？重跑即可续作）`);
  }
  if (!r.ok) throw new Error(`render ${id} -> HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 2000) throw new Error(`render ${id}: 返回 ${buf.length}B，疑似非音频`);
  clips.set(id, buf.toString("base64"));
  const dur = r.headers.get("x-audio-duration-seconds");
  console.log(`  rendered ${id.padEnd(11)} ${dur ? `${dur}s` : `${(buf.length / 1024).toFixed(0)}KiB`}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

// ---- 3. 注册（一次 Base 会话，逐个预热）----
const results = [];
for (const id of todo) {
  const t0 = Date.now();
  const r = await postVoices({
    name: id,
    ref_audio: clips.get(id),
    ref_text: PROFILE_REF_TEXT,
    language: VOICE_PROFILES[id].language,
    source: "dsh-tts-style-anchor",
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.ok !== true) {
    results.push([id, `FAIL ${r.status} ${JSON.stringify(body).slice(0, 160)}`]);
    continue;
  }
  const a = body.anchor || {};
  results.push([id, `ok ${a.icl ? "ICL" : "xvec"} ${a.seconds ?? "?"}s`]);
  console.log(`  registered ${id.padEnd(11)} ${results.at(-1)[1]}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

// ---- 4. 汇总 ----
const bad = results.filter(([, s]) => s.startsWith("FAIL"));
try {
  const r = await fetch(voicesUrl(baseModel), { signal: AbortSignal.timeout(150_000) });
  if (r.ok) {
    const now = new Set((await r.json()).voices?.map((v) => (typeof v === "string" ? v : v.name)) || []);
    const miss = ids.filter((id) => !now.has(id));
    if (miss.length) bad.push(["(verify)", `missing: ${miss.join(",")}`]);
  }
} catch { /* 汇总失败不影响主结论 */ }

console.log(`\n=== ${bad.length ? "FAILED" : "DONE"}: ${results.length - bad.filter(([k]) => k !== "(verify)").length}/${results.length} ===`);
for (const [id, s] of results) if (s.startsWith("FAIL")) console.log(`  ${id}: ${s}`);
process.exit(bad.length ? 1 : 0);
