# dsh-tts

> DeepSeek Harness 语音合成插件 — 把 OpenAI 兼容的 `/v1/audio/speech` TTS 服务（默认 `http://ai395:8080/v1/audio`，Qwen3-TTS 家族）接进 DSH 对话。

装好后，直接对 AI 说「用标准播音男声把这段话念一遍」即可生成音频：文件自动落盘到会话工作目录，返回本地路径 + 浏览器内联播放链接。

## 特性

- **`tts_generate` 工具**：文本 → 语音，一次调用完成合成、落盘、播放链接；会话内工具卡片直接内嵌 `<audio>` 播放（v0.1.2+）
- **端点可自定义**：设置页改 endpoint 即可对接任意 OpenAI 兼容 TTS 服务
- **Base voice-clone 主入口（v0.1.6，默认模型）**：`Qwen3-TTS-12Hz-1.7B-Base` 没有内置音色，**`voice` 指锚点**——服务端锚点库的 `<name>.wav + .json`（参考音频 + 逐字文本），ICL 模式连语速语调一起锚定，多段配音保持同一演绎。详见「音色锚点」一节
- **9 个预置音色**（CustomVoice）：大小写/驼峰写法都能识别（`Uncle_Fu` → `uncle_fu`），并按音色母语自动推断 `language`
- **VoiceDesign 也支持**：模型是 `…-VoiceDesign` 时，`voice` 字段按自由音色描述使用（如「一位低沉沙哑的中年男声」）
- **风格控制**：`instructions`（wire 名 `instruct`）调情绪/语气/语速，**仅 CustomVoice 有效**；Base 服务端对 instruct 直接 400，插件在 Base 模型下自动丢弃并出 note——风格请用风格锚点
- **内联克隆（v0.1.6）**：`refAudio`（会话本地文件路径 / URL / base64，本地文件自动读取转 base64 上传）+ `refText`（ICL 必需，锚定语速语调）或 `xVectorOnly`（只锚音色）。一次性生效，不写服务端锚点库
- **生成旋钮（v0.1.5，对接 qwen3-tts-server.py 2026-12 版）**：`seed` 可复现（同请求逐字节一致；`-1` 每次重掷）、talker 采样（`temperature/topP/topK/doSample/repetitionPenalty`）、声学子模型采样（`subtalkerTemperature/subtalkerTopP/subtalkerTopK/subtalkerDoSample`，音量/音色抖动的直接来源）、`maxNewTokens`、电平对齐（`targetDbfs`+`truePeakDbfs`，门控 RMS、永不削波）、`speed`（0–4 倍速，保持音高）。三级解析：**工具参数 > 插件设置 > 服务端部署默认**；结果回显实际使用的 `seed`、对齐后的 `rmsDbfs` 与最终生效采样 `sampling`
- **克隆态回显（v0.1.6）**：透传服务端 `X-Tts-Voice`（解析到的锚点）、`X-Tts-Voice-Mode`（`icl`/`xvec`/`preset`）、`X-Tts-Prompt-Cache`（hit/miss）、`X-Tts-Max-New-Tokens`（token 预算：服务端按 `128+6×字数` 自动封顶 2048，防跑飞）、`X-Tts-Truncated`（**true = talker 没发出结束符、音频被预算切尾**，结果里出醒目 note，工具卡片挂 ⚠ 徽章）
- **其他可调参数**：模型、输出格式（wav/mp3/flac/ogg，与服务端实测一致）、超时、输出目录，以及 `extraParams` JSON 透传任意服务端参数

## 预置音色（Qwen3-TTS CustomVoice）

| voice | 描述 | 母语 |
|---|---|---|
| `vivian` | 明亮、略带锋锐的年轻女声 | 中文 |
| `serena` | 温暖柔和的年轻女声 | 中文 |
| `uncle_fu` | 低沉醇厚的成熟男声 | 中文 |
| `dylan` | 清亮自然的北京年轻男声 | 中文（北京） |
| `eric` | 略带沙哑明亮感的成都男声 | 中文（四川） |
| `ryan` | 节奏感强的动态男声 | 英文 |
| `aiden` | 中频清晰的阳光美式男声 | 英文 |
| `ono_anna` | 轻快俏皮的日语女声 | 日文 |
| `sohee` | 情感丰富的温暖韩语女声 | 韩文 |

## 音色锚点（Base voice-clone，v0.1.6）

Base 模型的音色全部来自锚点目录（ai395 在 `/home/fred/tts-anchors`，服务端 `default_voice=vivian`）。当前可用锚点实时查询：设置页「测试连通性」，或 `GET /v1/audio/voices?model=qwen3-tts`（返回 name / ICL 与否 / 时长 / 语言 / 来源）。

- **服务端锚点**：`vivian / serena / uncle_fu / dylan / eric / ryan / aiden / ono_anna / sohee`——9 个预置名原样可用（build-tts-anchors.py 用 CustomVoice 渲染，ICL，约 12–13 s）
- **插件风格锚点**（本包 `VOICE_PROFILES` 定义，装机时开通一次）：

| 锚点 | 风格 | 源音色（CustomVoice preset） |
|---|---|---|
| `announcer_m` / `announcer_f` | 标准播音 · 字正腔圆 | uncle_fu / serena |
| `young_m` / `young_f` | 青年 · 轻松自然 | dylan / serena |
| `middle_m` / `middle_f` | 中年 · 稳重温婉 | uncle_fu / serena |
| `elder_m` / `elder_f` | 老年 · 缓慢慈祥 | uncle_fu / serena |
| `bright_m` / `bright_f` | 明快 · 轻快向上 | dylan / vivian |
| `lively_m` / `lively_f` | 活泼 · 语调飞扬 | dylan / vivian |

开通（幂等；已存在的跳过，`--force` 重渲染，`--dry-run` 只看计划）：

```bash
node scripts/provision-profiles.mjs   # 约 3–5 分钟，含 Base↔CustomVoice 两次互斥 swap（各 ~40s）
```

脚本先在一次 CustomVoice 会话里按 instruct 渲染全部参考句（别名 `qwen3-tts-presets`——instruct 只在 CustomVoice 有效），再 `POST /v1/audio/voices` 到 Base 批量注册（服务端校验 1–30 s / 非静音，落盘并预热 prompt 缓存）。

> ⚠️ ai395 上 CustomVoice 是 **unlisted** 模型：完整模型名不可路由（报 `no router for requested model`），只有别名 `qwen3-tts-presets` 可用；且与 Base 互斥（llama-swap matrix `tts | ttsc`），一次只驻留一个，跨模型的首次调用会付 ~40 s swap。锚点风格是**渲染时锚定**的：老年感 = 慢速衰减的演绎、活泼 = 大起伏的演绎，音色基底仍是源音色；要真正不同的音色请用 `refAudio` 内联克隆或上传真人参考。

## 安装

### 从 GitHub 安装（推荐）

```bash
cd ~/.dsh/profiles/desktop        # 或你正在使用的 profile 目录
pnpm add github:fred-chen/dsh-tts
```

然后把 `dsh-tts` 加入该 profile `package.json` 的 `dsh.profile.bundles`：

```json
{
  "dsh": {
    "profile": {
      "bundles": ["...", "dsh-tts"]
    }
  }
}
```

重启 DSH 生效。

### 从本地源码安装

```bash
cd ~/.dsh/profiles/desktop
cp -R /path/to/dsh-tts node_modules/dsh-tts
```

同样编辑 `package.json` 的 `dependencies`（`"dsh-tts": "file:/path/to/dsh-tts"`）与 `dsh.profile.bundles`。

## 配置

**插件管理 → dsh-tts** 即打开可视化配置卡片（v0.1.2+ 由本包客户端半 `lib/client.js` 渲染）：端点 URL、模型、默认音色（预置下拉 + VoiceDesign 自定义描述）、语言、风格指令、格式、采样率、输出目录、超时、apiKey（secret），以及 v0.1.5 的「生成参数默认」区（见下）。有「测试连通性」按钮实时探测服务端已加载模型与音色列表。保存即生效，无需重启。字段语义：

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 是否注册 `tts_generate` 工具 |
| `endpoint` | `http://ai395:8080/v1/audio` | 接受 origin / `/v1` / `/v1/audio` / `/v1/audio/speech` 写法，自动归一 |
| `apiKey` | （空，secret） | 需要时以 `Authorization: Bearer` 发送 |
| `model` | `Qwen3-TTS-12Hz-1.7B-Base` | voice-clone 主入口（voice=锚点）；CustomVoice 在 ai395 用别名 `qwen3-tts-presets`；VoiceDesign 视服务端加载情况 |
| `voice` | `uncle_fu` | 锚点名 / 预置 id / 自由描述；**留空 = 服务端 `default_voice`（ai395 为 vivian）** |
| `language` | （空=自动） | 显式指定可提升准确率 |
| `instructions` | （空） | 全局默认风格指令 |
| `format` | `wav` | wav / mp3 / flac / ogg（与服务端实测一致；pcm/aac/opus 会被 400） |
| `sampleRate` | `0` | 0=服务端原生，可选 8000 / 24000。**注：Qwen3-TTS 服务端恒输出 24000 并忽略此字段**，仅对其它 OpenAI 后端有意义 |
| `outputDir` | `.dsh-tts` | 相对会话工作目录 |
| `timeoutSec` | `300` | 单次合成超时 |

### 生成参数默认（v0.1.5）

设置页「生成参数」区（全部留空 = 不发送，跟随服务端 `llama-swap` env 里的部署默认；填了则作为 `tts_generate` 的缺省值，仍可被单次调用覆盖）。字段名与 wire 映射见 `lib/core.js` 的 `GEN_PARAMS`：

| 设置项 | wire 字段 | ai395 部署默认 | 说明 |
|---|---|---|---|
| `seed` | `seed` | `42` | `>=0` 钉住（同请求逐字节一致）；`random` = 每次重掷 |
| `temperature` | `temperature` | `0.5` | talker 采样温度，高=跳脱、低=沉稳 |
| `topP` / `topK` | `top_p` / `top_k` | `0.9` / `40` | talker 核采样 |
| `doSample` | `do_sample` | （true） | false = 贪心解码，最稳但平 |
| `repetitionPenalty` | `repetition_penalty` | （1，关） | 复读严重时 1.05–1.2 |
| `subtalkerTemperature` | `subtalker_temperature` | `0.4` | 声学子模型，音量/音色抖动来源 |
| `subtalkerTopP` / `subtalkerTopK` / `subtalkerDoSample` | `subtalker_top_p` / `_top_k` / `_dosample` | — | 子模型其它采样项 |
| `maxNewTokens` | `max_new_tokens` | 服务端默认 | 过小会截断音频 |
| `targetDbfs` / `truePeakDbfs` | `target_dbfs` / `true_peak_dbfs` | `-19` / `-1.5` | 门控 RMS 电平对齐，会削波时以天花板为准（不硬削） |
| `speed` | `speed` | `1.0` | (0,4]，2=倍速，保持音高 |

设置页与工具都会回显服务端 `X-Tts-Seed`（实际种子）、`X-Tts-Sampling`（最终生效采样 JSON）、`X-Audio-Rms-Dbfs`（对齐后门控 RMS），无需猜测。

设置桥还提供 HTTP 接口（宿主端口）：`GET/POST /api/dsh-tts/config`、`POST /api/dsh-tts/test`（探测可用模型与音色列表）。

## 工具用法示例

```json
// Base 锚点：标准播音男声（风格锚点，需先跑开通脚本）
{ "text": "据本台消息，深空探测器已成功进入预定轨道。", "voice": "announcer_m" }

// 内联克隆：拿一段真人参考（本地文件即可，只锚音色）
{ "text": "这是用我的录音克隆的声音。", "refAudio": "refs/me.wav", "xVectorOnly": true }

// 内联克隆 ICL：带逐字文本，语速语调一起锚
{ "text": "接下来是第二段。", "refAudio": "refs/me.wav", "refText": "这是参考音频里说过的原话。" }

// 预置音色 + 情绪指令（走 CustomVoice 别名入口；instruct 只在这里有效）
{ "model": "qwen3-tts-presets", "text": "这个方案，我再说最后一遍，重写。", "voice": "uncle_fu", "instructions": "用特别愤怒的语气说" }

// 英文音色 + mp3
{ "text": "Hi, I'm Aiden.", "voice": "aiden", "format": "mp3" }

// 多段配音保持同一状态：钉 seed，逐段可复现（同参数 ⇒ 逐字节一致）
{ "text": "第一句台词。", "voice": "uncle_fu", "seed": 42 }

// 换一版演绎：-1 现场重掷随机种子
{ "text": "再来一版。", "voice": "young_f", "seed": -1 }

// 旁白更沉稳：低温度贪心 + 压低子模型抖动 + 电平对齐 -16 dBFS
{ "text": "深空探测器成功进入预定轨道。", "voice": "middle_m", "doSample": false, "subtalkerTemperature": 0.2, "targetDbfs": -16 }

// 倍速口播（时间伸缩，保持音高）
{ "text": "本条新闻要点如下。", "voice": "bright_f", "speed": 1.5 }

// VoiceDesign 自由造声
{ "model": "Qwen3-TTS-12Hz-1.7B-VoiceDesign", "voice": "一位年轻活泼的女声，语速偏快", "text": "测试一下自由音色设计！" }
```

## 已知边界

- CustomVoice 与 VoiceDesign 是两个独立 checkpoint，服务端一次只加载一个；切错模型会报 `no router for requested model` 或音色不对版，可先用 `POST /api/dsh-tts/test` 或 `/v1/models` 确认加载状态。**ai395 现状**：主入口 = Base（`qwen3-tts` / `qwen3-tts-clone`），CustomVoice 为 unlisted（**只有别名 `qwen3-tts-presets` 可路由**），两者在 llama-swap matrix 里互斥（`tts | ttsc`），跨模型首次调用付 ~40 s swap
- **Base 对 `instruct` 直接 400**（风格要锚在参考音频里）：插件在 Base 模型下自动丢弃风格指令并出 note；要 instruct 演绎请显式 `model=qwen3-tts-presets`。锚点命名规则 `^[a-z0-9][a-z0-9._-]{0,63}$`；无逐字文本的锚点自动降级 `x_vector_only`（只锚音色，多段一致性明显变弱）；`refAudio` 内联克隆必须有 `refText` 或显式 `xVectorOnly=true`
- CustomVoice 代理对 `voice` 做**严格校验**：传非预置值直接返回 `HTTP 400 unsupported speaker` 并附可用列表；Base 对未知锚点同样 400 并列出全部锚点；自由音色描述需要改用 VoiceDesign checkpoint
- 服务端 token 预算：不传 `maxNewTokens` 时按 `128 + 6×字数` 封顶 2048（≈164 s）自动限额；talker 没发出结束符时音频被切尾，`X-Tts-Truncated=true` → 结果带「已截断」note 与 ⚠ 徽章，**看到就去加大 maxNewTokens 或拆句重发**。`sample_rate` / `response_format=pcm|aac|opus` 仍是服务端不支持的字段
- 服务端部署默认（ai395 Base 的 `llama-swap` env）：`seed=42`、`temperature=0.7`、`target_dbfs=-19`、`true_peak_dbfs=-1.5`、token 预算 `128+6/字` 封顶 2048、`default_voice=vivian`。以每次响应头 `X-Tts-Sampling`/`X-Tts-Seed` 回显为准。两个"没有关闭键"：env 钉了 seed 后**没有**逐请求关闭可复现的 wire 值（用插件的 `seed=-1` 重掷代替）；`target_dbfs` 同理无法逐请求关掉电平对齐（要关只能改服务端 env）
- 服务端 `concurrencyLimit: 1`：并发请求会 429 `Too many requests`，多段配音请串行提交
- 浏览器播放链接走 `http://127.0.0.1:<宿主端口>`，远程访问 GUI 时请用返回的本地 `filePath`
- artifact token 为进程内映射，重启后旧链接失效，本地文件不受影响

## 开发与测试

```bash
cd dsh-tts
node test/core.test.mjs    # 纯逻辑层，无依赖
node test/execute.test.mjs # execute/presentCall/presentationMeta 的 lossless-JSON 绊网
                           # （依赖宿主包时需在 profile 环境跑，否则自动跳过）
node scripts/provision-profiles.mjs --dry-run   # 查看风格锚点开通计划
```

纯逻辑在 `lib/core.js`（可独立测试）；宿主装配在 `lib/index.js`；设置页/工具卡片在 `lib/client.js`；风格锚点开通在 `scripts/provision-profiles.mjs`。

## 变更日志

- **0.1.6** — 适配 ai395 主入口切到 **Qwen3-TTS-12Hz-1.7B-Base（voice-clone）**：`voice` 语义改为锚点名（实时列表 `GET /v1/audio/voices`）；插件自带 **12 个风格锚点**（announcer/young/middle/elder/bright/lively ×男女）+ 幂等开通脚本 `scripts/provision-profiles.mjs`（CustomVoice 渲染 → POST 注册）；新增内联克隆参数 `refAudio/refText/xVectorOnly`（本地文件自动转 base64）；Base 模型自动丢弃 instruct 并出 note（服务端对 instruct 直接 400）；透传 `X-Tts-Voice/Voice-Mode/Prompt-Cache/Max-New-Tokens/Truncated`（截断在结果与工具卡片显式告警）；设置页音色下拉并入风格锚点、连通性测试展示锚点库明细；默认端点/模型改为 ai395 Base
- **0.1.5** — 对接 2026-12 版 `qwen3-tts-server.py`：风格指令改发服务端真实字段 `instruct`（修复 `instructions` 被静默丢弃、风格从未生效的问题）；新增 `seed` / talker 采样 5 项 / `subtalker_*` 4 项 / `max_new_tokens` / `target_dbfs` + `true_peak_dbfs` 电平对齐 / `speed` 的三级解析（工具参数 > 设置 > 服务端默认）与设置页缺省区；透传并回显 `X-Tts-Seed` / `X-Tts-Sampling` / `X-Audio-Rms-Dbfs`；输出格式收窄为服务端实测支持的 wav/mp3/flac/ogg
- **0.1.4** — execute 返回值通过宿主 lossless-JSON 校验
- **0.1.3** — 独立桥路由（修 duplicate route）+ register 校验的 output schema
- **0.1.2** — 可视化设置页（客户端半）+ 修复工具从未注册
- **0.1.0** — 首版：Qwen3-TTS 语音合成接入

## License

MIT
