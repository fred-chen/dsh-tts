// dsh-tts 客户端半：在插件管理里渲染配置页，在会话里渲染可播放的语音卡片。
// 遵循宿主 slot 约定（与 dsh-video-gen / dsh-free-search 一致）：
//   plugins.row.config  key = "dsh-tts#dsh-tts"   → 配置卡片
//   tool.call.toolview  key = "tts_generate"      → 音频播放卡片
window.__ModuleLoader__.load({
  id: "dsh-tts",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;

    const BRIDGE_PREFIX = "/api/dsh-tts";
    const PRESETS = [
      { value: "uncle_fu", label: "uncle_fu · 低沉醇厚成熟男声（中文）" },
      { value: "vivian", label: "vivian · 明亮微锋锐年轻女声（中文）" },
      { value: "serena", label: "serena · 温暖柔和年轻女声（中文）" },
      { value: "dylan", label: "dylan · 清亮北京年轻男声（中文·北京）" },
      { value: "eric", label: "eric · 沙哑明亮成都男声（中文·四川）" },
      { value: "ryan", label: "ryan · 节奏感动态男声（英文）" },
      { value: "aiden", label: "aiden · 阳光美式男声（英文）" },
      { value: "ono_anna", label: "ono_anna · 轻快俏皮女声（日语）" },
      { value: "sohee", label: "sohee · 温暖情感丰富女声（韩语）" },
    ];
    // 插件风格锚点（Base voice-clone 模型上注册后可用；开通见 README /
    // scripts/provision-profiles.mjs）。9 个预设名在 Base 上同样是锚点名。
    const PROFILES = [
      { value: "announcer_m", label: "announcer_m · 标准播音男声" },
      { value: "announcer_f", label: "announcer_f · 标准播音女声" },
      { value: "young_m", label: "young_m · 青年男声（轻松自然）" },
      { value: "young_f", label: "young_f · 青年女声（明快亲切）" },
      { value: "middle_m", label: "middle_m · 中年男声（稳重）" },
      { value: "middle_f", label: "middle_f · 中年女声（知性）" },
      { value: "elder_m", label: "elder_m · 老年男声（缓慢沧桑）" },
      { value: "elder_f", label: "elder_f · 老年女声（慈祥缓慢）" },
      { value: "bright_m", label: "bright_m · 明快男声" },
      { value: "bright_f", label: "bright_f · 明快女声（笑音）" },
      { value: "lively_m", label: "lively_m · 活泼男声" },
      { value: "lively_f", label: "lively_f · 活泼女声（灵动）" },
    ];
    const FORMATS = ["wav", "mp3", "flac", "ogg"];
    const LANGUAGES = ["", "Auto", "Chinese", "English", "Japanese", "Korean", "German", "French", "Russian", "Portuguese", "Spanish", "Italian"];
    // 生成旋钮设置（全部留空 = 不发送，跟随服务端部署默认）。
    // 服务端：qwen3-tts-server.py 2026-12 版；wire 字段名见 lib/core.js GEN_PARAMS。
    const GEN_FIELDS = [
      { key: "seed", label: "seed 种子", placeholder: "42=可复现 · random=每次重掷", hint: "钉住后同文本同参数逐字节一致" },
      { key: "temperature", label: "temperature", placeholder: "0.5（服务端默认）", hint: "越高越跳脱，越低越沉稳" },
      { key: "topP", label: "top_p", placeholder: "0.9", hint: "" },
      { key: "topK", label: "top_k", placeholder: "40", hint: "" },
      { key: "doSample", label: "do_sample", select: [["", "（跟随）"], ["true", "true 采样"], ["false", "false 贪心"]] , hint: "false = 最稳但平" },
      { key: "repetitionPenalty", label: "repetition_penalty", placeholder: "1（默认关闭）", hint: "复读严重时可 1.05–1.2" },
      { key: "subtalkerTemperature", label: "subtalker_temperature", placeholder: "0.4", hint: "声学子模型：音量/音色抖动的直接来源" },
      { key: "subtalkerTopP", label: "subtalker_top_p", placeholder: "", hint: "" },
      { key: "subtalkerTopK", label: "subtalker_top_k", placeholder: "", hint: "" },
      { key: "subtalkerDoSample", label: "subtalker_dosample", select: [["", "（跟随）"], ["true", "true"], ["false", "false"]], hint: "" },
      { key: "maxNewTokens", label: "max_new_tokens", placeholder: "服务端默认", hint: "太小会截断音频" },
      { key: "targetDbfs", label: "target_dbfs 电平目标", placeholder: "-19（≈ -16 LUFS）", hint: "门控 RMS 对齐，永不削波" },
      { key: "truePeakDbfs", label: "true_peak_dbfs 上限", placeholder: "-1.5", hint: "" },
      { key: "speed", label: "speed 语速", placeholder: "1.0", hint: "(0,4]，2=倍速，保持音高" },
    ];

    //#region styles
    (function injectStyles() {
      if (typeof document === "undefined") return;
      if (document.getElementById("dts-styles")) return;
      const style = document.createElement("style");
      style.id = "dts-styles";
      style.textContent = [
        ".dts-set-page{display:flex;flex-direction:column;gap:16px;color:inherit;font-size:14px;line-height:1.55}",
        ".dts-set-card{border:1px solid rgba(0,0,0,.08);border-radius:12px;background:rgba(255,255,255,.72);padding:14px 16px;display:flex;flex-direction:column;gap:10px}",
        "@media (prefers-color-scheme: dark){.dts-set-card{background:rgba(30,30,32,.7);border-color:rgba(255,255,255,.08)}}",
        ".dts-set-title{font-weight:600;font-size:14px;margin:0}",
        ".dts-set-hint{color:#6e6e73;font-size:12px;margin:0}",
        "@media (prefers-color-scheme: dark){.dts-set-hint{color:#a1a1a6}}",
        ".dts-set-error{color:#dc2626;font-size:12px;margin:0;white-space:pre-wrap}",
        "@media (prefers-color-scheme: dark){.dts-set-error{color:#f87171}}",
        ".dts-set-ok{color:#16a34a;font-size:12px;margin:0;white-space:pre-wrap}",
        "@media (prefers-color-scheme: dark){.dts-set-ok{color:#4ade80}}",
        ".dts-set-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}",
        ".dts-set-field{display:flex;flex-direction:column;gap:4px;min-width:0}",
        ".dts-set-label{font-size:12px;font-weight:500;color:#3a3a3c;display:flex;align-items:center;gap:6px}",
        "@media (prefers-color-scheme: dark){.dts-set-label{color:#d1d1d6}}",
        ".dts-set-input,.dts-set-select{width:100%;box-sizing:border-box;border:1px solid rgba(0,0,0,.12);border-radius:8px;padding:6px 10px;font:inherit;font-size:13px;color:inherit;background:rgba(0,0,0,.03)}",
        "@media (prefers-color-scheme: dark){.dts-set-input,.dts-set-select{border-color:rgba(255,255,255,.12);background:rgba(255,255,255,.05)}}",
        ".dts-set-input:focus-visible,.dts-set-select:focus-visible{outline:none;border-color:#0071e3}",
        ".dts-set-btn{border:1px solid rgba(0,0,0,.14);border-radius:8px;padding:6px 14px;font:inherit;font-size:13px;cursor:pointer;background:transparent;color:inherit}",
        ".dts-set-btn:hover:not(:disabled){background:rgba(0,0,0,.05)}",
        "@media (prefers-color-scheme: dark){.dts-set-btn:hover:not(:disabled){background:rgba(255,255,255,.07)}}",
        ".dts-set-btnPrimary{background:#0071e3;border-color:#0071e3;color:#fff}",
        ".dts-set-btnPrimary:hover:not(:disabled){background:#0a84ff}",
        ".dts-set-btn:disabled{opacity:.5;cursor:default}",
        ".dts-set-toggle{display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer}",
        ".dts-set-chip{font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(0,113,227,.12);color:#0071e3}",
        "@media (prefers-color-scheme: dark){.dts-set-chip{color:#60a5fa}}",
        ".dts-set-result{border:1px dashed rgba(0,0,0,.15);border-radius:10px;padding:10px 12px;font-size:12px;white-space:pre-wrap;word-break:break-word;color:inherit}",
        "@media (prefers-color-scheme: dark){.dts-set-result{border-color:rgba(255,255,255,.18)}}",
        ".dts-audio{display:block;width:100%;max-width:520px;margin:2px 0}",
        ".dts-card{display:flex;flex-direction:column;gap:8px;padding:8px 0 4px;max-width:640px}",
        ".dts-meta{display:flex;gap:6px;flex-wrap:wrap;align-items:center}",
        ".dts-chip{font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(0,0,0,.06);color:#3a3a3c}",
        "@media (prefers-color-scheme: dark){.dts-chip{background:rgba(255,255,255,.08);color:#d1d1d6}}",
        ".dts-chipOk{background:rgba(22,163,74,.12);color:#15803d}",
        "@media (prefers-color-scheme: dark){.dts-chipOk{color:#4ade80}}",
        ".dts-chipWarn{background:rgba(245,158,11,.14);color:#b45309}",
        "@media (prefers-color-scheme: dark){.dts-chipWarn{color:#f59e0b}}",
        ".dts-path{font-family:monospace;font-size:11px;color:#6e6e73;overflow-wrap:anywhere}",
        "@media (prefers-color-scheme: dark){.dts-path{color:#a1a1a6}}",
        ".dts-pending{display:flex;flex-direction:column;gap:4px;padding:4px 0}",
        ".dts-pending-title{font-weight:600;font-size:13px}",
        ".dts-hint{color:#6e6e73;font-size:12px;white-space:pre-wrap}",
        "@media (prefers-color-scheme: dark){.dts-hint{color:#a1a1a6}}",
        ".dts-error{color:#dc2626;font-size:12px;white-space:pre-wrap}",
        "@media (prefers-color-scheme: dark){.dts-error{color:#f87171}}",
        ".dts-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}",
        ".dts-link,.dts-btn{font:inherit;font-size:12px;padding:4px 10px;border-radius:8px;cursor:pointer;text-decoration:none;border:1px solid rgba(0,113,227,.35);color:#0071e3;background:rgba(0,113,227,.06)}",
      ].join("\n");
      document.head.appendChild(style);
    })();
    //#endregion

    //#region bridge
    async function bridgeCall(path, options) {
      let response;
      try {
        response = await fetch(`${BRIDGE_PREFIX}${path}`, options);
      } catch (error) {
        return { ok: false, code: "network", message: "无法连接宿主接口：" + (error && error.message ? error.message : String(error)) };
      }
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (!response.ok) {
        const detail = body && (body.message || body.error);
        return { ok: false, code: "http-" + response.status, message: `接口返回 ${response.status}${detail ? "：" + detail : ""}` };
      }
      if (body === null || typeof body !== "object") {
        return { ok: false, code: "bad-response", message: "接口返回了无法解析的内容（宿主插件版本与页面不一致，请重载后重试）" };
      }
      return body;
    }
    const bridgeDescribe = () => bridgeCall("/config", { method: "GET" });
    const bridgeSave = (payload) => bridgeCall("/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload ?? {}) });
    const bridgeTest = (payload) => bridgeCall("/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload ?? {}) });
    //#endregion

    function Field(label, control, hint) {
      return h("div", { className: "dts-set-field" },
        h("label", { className: "dts-set-label" }, label, hint ? h("span", { className: "dts-set-chip" }, hint) : null),
        control);
    }

    function SettingsCard() {
      const [config, setConfig] = useState(null);
      const [revision, setRevision] = useState(0);
      const [version, setVersion] = useState("");
      const [secretSet, setSecretSet] = useState(false);
      const [status, setStatus] = useState({ kind: "", text: "" });
      const [busy, setBusy] = useState(false);
      const [probe, setProbe] = useState(null);

      const load = useCallback(async () => {
        const out = await bridgeDescribe();
        if (!out.ok) { setStatus({ kind: "error", text: out.message }); return; }
        let cfg = out.value.config || {};
        // 自定义音色描述（不在预置/风格锚点表里）→ 切到“自定义”哨兵并回填文本，避免下拉吞值
        if (cfg.voice && !PRESETS.some((p) => p.value === cfg.voice) && !PROFILES.some((p) => p.value === cfg.voice)) {
          cfg = { ...cfg, voice: "__custom__", _customVoiceHint: cfg.voice };
        }
        setConfig(cfg);
        setRevision(out.value.revision ?? 0);
        setVersion(out.value.version ?? "");
        const secrets = Array.isArray(out.value.secrets) ? out.value.secrets : [];
        setSecretSet(secrets.some((s) => s && Array.isArray(s.path) && s.path.join(".") === "apiKey" && s.set));
      }, []);
      useEffect(() => { load(); }, [load]);

      if (!config) {
        return h("div", { className: "dts-set-card" },
          h("p", { className: "dts-set-hint" }, status.kind === "error" ? status.text : "正在读取配置…"));
      }

      const patch = (key) => (event) => setConfig({ ...config, [key]: event.target.value });
      const input = (key, props) => h("input", { className: "dts-set-input", value: config[key] ?? "", onInput: patch(key), onChange: patch(key), ...props });
      const select = (key, options, props) => h("select", { className: "dts-set-select", value: config[key] ?? "", onChange: patch(key), ...props },
        options.map((o) => h("option", { key: String(typeof o === "string" ? o : o.value), value: typeof o === "string" ? o : o.value }, typeof o === "string" ? o : o.label)));

      const save = async () => {
        setBusy(true);
        // __custom__ 是 UI 哨兵：保存时换成自由描述文本；瞬态字段不下发
        const { _customVoiceHint, ...rest } = config;
        const gen = {};
        for (const f of GEN_FIELDS) gen[f.key] = String(rest[f.key] ?? "").trim();
        const payload = {
          ...rest,
          ...gen,
          voice: rest.voice === "__custom__" ? String(_customVoiceHint || "").trim() : (rest.voice === "__profiles__" ? "" : rest.voice),
          sampleRate: Number(rest.sampleRate) || 0,
          timeoutSec: Math.round(Number(rest.timeoutSec) || 300),
          expectedRevision: revision,
        };
        const out = await bridgeSave(payload);
        setBusy(false);
        if (!out.ok) { setStatus({ kind: "error", text: out.message || "保存失败" }); return; }
        setStatus({ kind: "ok", text: "已保存，立即生效。" });
        await load();
      };

      const test = async () => {
        setBusy(true);
        setStatus({ kind: "", text: "" });
        const out = await bridgeTest({ endpoint: config.endpoint, model: config.model });
        setBusy(false);
        if (!out.ok) { setStatus({ kind: "error", text: out.message || "测试失败" }); return; }
        setProbe(out.value);
      };

      return h("div", { className: "dts-set-page" },
        h("div", { className: "dts-set-card" },
          h("p", { className: "dts-set-title" }, "dsh-tts 设置 ", h("span", { className: "dts-set-chip" }, "v" + version)),
          h("p", { className: "dts-set-hint" }, "OpenAI 兼容 /v1/audio/speech 语音合成端点。改完点「保存」，无需重启。"),
          h("label", { className: "dts-set-toggle" },
            h("input", { type: "checkbox", checked: config.enabled !== false, onChange: (e) => setConfig({ ...config, enabled: e.target.checked }) }),
            "启用 tts_generate 工具"),
          Field("API 端点 URL", input("endpoint", { placeholder: "http://ai395:8080/v1/audio", spellCheck: false }),
            "接受 origin / /v1 / /v1/audio / /speech 写法"),
          Field("模型", input("model", { placeholder: "Qwen3-TTS-12Hz-1.7B-Base", spellCheck: false }),
            "Base=锚点/克隆；CustomVoice 在 ai395 用别名 qwen3-tts-presets"),
          Field("默认音色", select("voice", [{ value: "", label: "（留空：服务端 default_voice）" },
            ...PRESETS,
            { value: "__profiles__", label: "── 风格锚点（需先开通，见 README）──" },
            ...PROFILES,
            { value: "__custom__", label: "（自定义描述/其它锚点名）" }]),
            "Base：锚点名；CustomVoice：预置；VoiceDesign：自由描述"),
          config.voice === "__custom__"
            ? Field("自定义音色描述", input("_customVoiceHint", { placeholder: "一位低沉沙哑的中年男声，语速偏慢" }))
            : null,
          Field("默认语言", select("language", LANGUAGES.map((l) => ({ value: l, label: l === "" ? "（自动）" : l })))),
          Field("默认风格指令", input("instructions", { placeholder: "用温和从容的语气说 / speak cheerfully" })),
          h("div", { className: "dts-set-grid" },
            Field("输出格式", select("format", FORMATS)),
            Field("采样率", select("sampleRate", [
              { value: 0, label: "原生（默认）" },
              { value: 8000, label: "8000 Hz" },
              { value: 24000, label: "24000 Hz" },
            ]), "Qwen3-TTS 恒 24000，仅其它后端生效"),
            Field("输出目录", input("outputDir", { placeholder: ".dsh-tts", spellCheck: false })),
            Field("超时（秒）", input("timeoutSec", { type: "number", min: 10, max: 3600 }))),
          h("p", { className: "dts-set-title" }, "生成参数默认 "),
          h("p", { className: "dts-set-hint" },
            "全部留空 = 不发送，跟随服务端部署默认（ai395 实测：seed=42、temperature=0.5、top_p=0.9、top_k=40、subtalker_temperature=0.4、target_dbfs=-19 / 上限 -1.5）。填了则作为 tts_generate 的缺省值，仍可被单次调用覆盖。"),
          h("div", { className: "dts-set-grid" },
            GEN_FIELDS.map((f) => Field(f.label,
              f.select ? select(f.key, f.select.map(([v, l]) => ({ value: v, label: l }))) : input(f.key, { placeholder: f.placeholder, spellCheck: false }),
              f.hint))),
          Field("API Key（可选，secret）", input("apiKey", {
            type: "password",
            placeholder: secretSet ? "已保存（留空保持不变，输入新值覆盖）" : "留空 = 不发送鉴权头",
            spellCheck: false, autoComplete: "off",
          })),
          h("div", { className: "dts-actions" },
            h("button", { className: "dts-set-btn dts-set-btnPrimary", type: "button", disabled: busy, onClick: save }, "保存"),
            h("button", { className: "dts-set-btn", type: "button", disabled: busy, onClick: test }, "测试连通性"),
            h("button", { className: "dts-set-btn", type: "button", disabled: busy, onClick: load }, "重新读取")),
          status.kind === "error" ? h("p", { className: "dts-set-error" }, status.text) : null,
          status.kind === "ok" ? h("p", { className: "dts-set-ok" }, status.text) : null,
          probe ? h("div", { className: "dts-set-result" },
            `端点：${probe.base}`, "\n",
            probe.modelsError ? `模型列表失败：${probe.modelsError}` : `已加载音频模型：${(probe.models || []).map((m) => `${m.id}(${m.status})`).join("、") || "无"}`, "\n",
            probe.voicesError
              ? `音色列表失败：${probe.voicesError}（VoiceDesign 无预置属正常）`
              : probe.voicesKind === "base"
                ? [
                    `voice-clone 锚点库：${probe.anchorsDir || "?"}（默认 ${probe.defaultVoice || "?"}）`,
                    ...(probe.voices || []).map((v) => `  ${v.name} · ${v.icl ? "ICL" : "x-vector"}${v.seconds ? ` · ${v.seconds}s` : ""}${v.language ? ` · ${v.language}` : ""}${v.source ? ` · ${v.source}` : ""}`),
                    "风格锚点未开通时先跑 scripts/provision-profiles.mjs",
                  ].join("\n")
                : `预置音色：${(probe.voices || []).map((v) => (typeof v === "string" ? v : v.name)).join("、") || "无"}`) : null));
    }

    function summaryText() {
      return "文本生成语音 · Base 锚点音色（含插件风格锚点）/ 内联克隆 / 生成参数（seed、采样、电平、语速）可配置";
    }

    //#region 工具卡片
    function flattenText(block) {
      const content = block && block.content;
      if (!Array.isArray(content)) return "";
      return content.filter((part) => part && part.type === "text").map((part) => part.text).join("\n");
    }

    function TtsToolView(props) {
      const { phase, block, openFile } = props;
      if (phase !== "result") {
        const args = block && block.args && typeof block.args === "object" ? block.args : {};
        const text = typeof args.text === "string" ? args.text : "";
        return h("div", { className: "dts-pending" },
          h("div", { className: "dts-pending-title" }, "生成语音"),
          text ? h("div", { className: "dts-hint" }, text.slice(0, 200)) : null,
          h("div", { className: "dts-hint" }, "正在合成…"));
      }
      if (block && block.isError) {
        return h("div", { className: "dts-pending" },
          h("div", { className: "dts-pending-title" }, "语音生成失败"),
          h("div", { className: "dts-error" }, flattenText(block) || "unknown error"));
      }
      const meta = block && block.meta && typeof block.meta === "object" ? block.meta : null;
      if (!meta || typeof meta.url !== "string" || !meta.url) {
        return h("div", { className: "dts-pending" }, h("div", { className: "dts-hint" }, "语音已生成。"));
      }
      return h("div", { className: "dts-card" },
        h("audio", { className: "dts-audio", controls: true, preload: "metadata", src: meta.url }),
        h("div", { className: "dts-meta" },
          meta.truncated === true
            ? h("span", { className: "dts-chip dts-chipWarn" }, "⚠ 已截断")
            : h("span", { className: "dts-chip dts-chipOk" }, "完成"),
          meta.voice ? h("span", { className: "dts-chip" }, String(meta.voice)) : null,
          meta.voiceUsed && meta.voiceUsed !== meta.voice ? h("span", { className: "dts-chip" }, `锚点 ${meta.voiceUsed}`) : null,
          meta.voiceMode && meta.voiceMode !== "preset" ? h("span", { className: "dts-chip" }, meta.voiceMode) : null,
          Number.isFinite(Number(meta.durationSeconds)) ? h("span", { className: "dts-chip" }, `${Number(meta.durationSeconds)}s`) : null,
          Number.isFinite(Number(meta.seed)) ? h("span", { className: "dts-chip" }, `seed ${Number(meta.seed)}`) : null,
          Number.isFinite(Number(meta.rmsDbfs)) ? h("span", { className: "dts-chip" }, `${Number(meta.rmsDbfs)} dBFS`) : null,
          meta.format ? h("span", { className: "dts-chip" }, String(meta.format)) : null,
          meta.model ? h("span", { className: "dts-chip" }, String(meta.model)) : null),
        meta.filePath ? h("div", { className: "dts-path" }, String(meta.filePath)) : null,
        h("div", { className: "dts-actions" },
          h("a", { className: "dts-link", href: meta.url, download: true }, "下载音频"),
          typeof openFile === "function" && meta.filePath
            ? h("button", { className: "dts-btn", type: "button", onClick: () => openFile(meta.filePath) }, "打开文件")
            : null));
    }
    //#endregion

    const inject = ["slots"];

    function apply(ctx) {
      ctx.slots.inject("plugins.row.config", () =>
        ctx.slots.register(
          {
            name: "plugins.row.config",
            key: "dsh-tts#dsh-tts",
          },
          (slotProps) =>
            slotProps && slotProps.view === "summary"
              ? summaryText()
              : h(SettingsCard, null)
        )
      );
      ctx.slots.inject("tool.call.toolview", () =>
        ctx.slots.register(
          {
            name: "tool.call.toolview",
            key: "tts_generate",
            priority: -10,
          },
          TtsToolView
        )
      );
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
