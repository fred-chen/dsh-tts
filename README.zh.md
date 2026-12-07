# dsh-tts

> DeepSeek Harness 语音合成插件 — 把 OpenAI 兼容的 `/v1/audio/speech` TTS 服务（默认 `http://ai4090:8080/v1/audio`，Qwen3-TTS 家族）接进 DSH 对话。

装好后，直接对 AI 说「用福伯的声音把这段话念一遍」即可生成音频：文件自动落盘到会话工作目录，返回本地路径 + 浏览器内联播放链接。

## 特性

- **`tts_generate` 工具**：文本 → 语音，一次调用完成合成、落盘、播放链接；会话内工具卡片直接内嵌 `<audio>` 播放（v0.1.2+）
- **端点可自定义**：设置页改 endpoint 即可对接任意 OpenAI 兼容 TTS 服务
- **9 个预置音色**（CustomVoice）：大小写/驼峰写法都能识别（`Uncle_Fu` → `uncle_fu`），并按音色母语自动推断 `language`
- **VoiceDesign 也支持**：模型是 `…-VoiceDesign` 时，`voice` 字段按自由音色描述使用（如「一位低沉沙哑的中年男声」）
- **风格控制**：`instructions` 调情绪/语气/语速（v0.1.5 起以服务端真实字段名 `instruct` 下发——此前发 `instructions` 一直被 pydantic 静默丢弃，风格指令实际从未生效）
- **生成旋钮（v0.1.5，对接 qwen3-tts-server.py 2026-12 版）**：`seed` 可复现（同请求逐字节一致；`-1` 每次重掷）、talker 采样（`temperature/topP/topK/doSample/repetitionPenalty`）、声学子模型采样（`subtalkerTemperature/subtalkerTopP/subtalkerTopK/subtalkerDoSample`，音量/音色抖动的直接来源）、`maxNewTokens`、电平对齐（`targetDbfs`+`truePeakDbfs`，门控 RMS、永不削波）、`speed`（0–4 倍速，保持音高）。三级解析：**工具参数 > 插件设置 > 服务端部署默认**；结果回显实际使用的 `seed`、对齐后的 `rmsDbfs` 与最终生效采样 `sampling`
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
| `endpoint` | `http://ai4090:8080/v1/audio` | 接受 origin / `/v1` / `/v1/audio` / `/v1/audio/speech` 写法，自动归一 |
| `apiKey` | （空，secret） | 需要时以 `Authorization: Bearer` 发送 |
| `model` | `Qwen3-TTS-12Hz-1.7B-CustomVoice` | 也可切 `…-VoiceDesign`；以服务端 `/v1/models` 实际加载为准 |
| `voice` | `uncle_fu` | 预置 id 或自由音色描述；留空时按模型类型兜底 |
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
// 预置音色 + 情绪指令
{ "text": "这个方案，我再说最后一遍，重写。", "voice": "uncle_fu", "instructions": "用特别愤怒的语气说" }

// 英文音色 + mp3
{ "text": "Hi, I'm Aiden.", "voice": "aiden", "format": "mp3" }

// 多段配音保持同一状态：钉 seed，逐段可复现（同参数 ⇒ 逐字节一致）
{ "text": "第一句台词。", "voice": "uncle_fu", "seed": 42 }

// 换一版演绎：-1 现场重掷随机种子
{ "text": "再来一版。", "voice": "vivian", "seed": -1 }

// 旁白更沉稳：低温度贪心 + 压低子模型抖动 + 电平对齐 -16 dBFS
{ "text": "深空探测器成功进入预定轨道。", "voice": "uncle_fu", "doSample": false, "subtalkerTemperature": 0.2, "targetDbfs": -16 }

// 倍速口播（时间伸缩，保持音高）
{ "text": "本条新闻要点如下。", "voice": "dylan", "speed": 1.5 }

// VoiceDesign 自由造声
{ "model": "Qwen3-TTS-12Hz-1.7B-VoiceDesign", "voice": "一位年轻活泼的女声，语速偏快", "text": "测试一下自由音色设计！" }
```

## 已知边界

- CustomVoice 与 VoiceDesign 是两个独立 checkpoint，服务端一次只加载一个；切错模型会报 `no router for requested model` 或音色不对版，可先用 `POST /api/dsh-tts/test` 或 `/v1/models` 确认加载状态
- CustomVoice 代理（实测 llama-swap）对 `voice` 做**严格校验**：传非预置值直接返回 `HTTP 400 unsupported speaker` 并附可用列表；自由音色描述需要改用 VoiceDesign checkpoint
- 风格指令的 wire 字段是 `instruct`（v0.1.5 起）；`sample_rate` / `response_format=pcm|aac|opus` 是 Qwen3-TTS 服务端不支持的字段。VoiceDesign 代理通常忽略风格指令，改用 `voice` 传描述
- 服务端部署默认（ai395/ai4090 的 `llama-swap` env）：`seed=42`、`temperature=0.5`、`top_p=0.9`、`top_k=40`、`subtalker_temperature=0.4`、`target_dbfs=-19`、`true_peak_dbfs=-1.5`。注意两个"没有关闭键"：env 钉了 seed 后**没有**逐请求关闭可复现的 wire 值（用插件的 `seed=-1` 重掷代替）；`target_dbfs` 同理无法逐请求关掉电平对齐（要关只能改服务端 env）
- 服务端 `concurrencyLimit: 1`：并发请求会 429 `Too many requests`，多段配音请串行提交
- 浏览器播放链接走 `http://127.0.0.1:<宿主端口>`，远程访问 GUI 时请用返回的本地 `filePath`
- artifact token 为进程内映射，重启后旧链接失效，本地文件不受影响

## 开发与测试

```bash
cd dsh-tts
node test/core.test.mjs    # 纯逻辑层，无依赖
node test/execute.test.mjs # execute/presentCall/presentationMeta 的 lossless-JSON 绊网
                           # （依赖宿主包时需在 profile 环境跑，否则自动跳过）
```

纯逻辑在 `lib/core.js`（可独立测试）；宿主装配在 `lib/index.js`；设置页/工具卡片在 `lib/client.js`。

## 变更日志

- **0.1.5** — 对接 2026-12 版 `qwen3-tts-server.py`：风格指令改发服务端真实字段 `instruct`（修复 `instructions` 被静默丢弃、风格从未生效的问题）；新增 `seed` / talker 采样 5 项 / `subtalker_*` 4 项 / `max_new_tokens` / `target_dbfs` + `true_peak_dbfs` 电平对齐 / `speed` 的三级解析（工具参数 > 设置 > 服务端默认）与设置页缺省区；透传并回显 `X-Tts-Seed` / `X-Tts-Sampling` / `X-Audio-Rms-Dbfs`；输出格式收窄为服务端实测支持的 wav/mp3/flac/ogg
- **0.1.4** — execute 返回值通过宿主 lossless-JSON 校验
- **0.1.3** — 独立桥路由（修 duplicate route）+ register 校验的 output schema
- **0.1.2** — 可视化设置页（客户端半）+ 修复工具从未注册
- **0.1.0** — 首版：Qwen3-TTS 语音合成接入

## License

MIT
