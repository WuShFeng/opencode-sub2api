# opencode-sub2api

OpenCode V2 的通用 [Sub2API](https://github.com/Wei-Shaw/sub2api) provider 插件。适用于任何 Sub2API 中转站：用户只需在 OpenCode 里执行 `/connect`，输入自己的网关地址和 API Key，无需手写 provider / models 配置。

特性：

- **`/connect` 接入**：集成名称 `Sub2API`，按提示填写 **Base URL**（必填，含 `/v1`）和 **API Key**；一个集成下可以保存多个不同站点的连接并随时切换。
- **模型列表实时发现**：启动时以及之后每隔 10 分钟请求 `GET {baseURL}/models`，网关新增/下线的模型会自动同步；凭据变更时立即刷新，无需重启 OpenCode。
- **思考强度动态获取**：读取 Sub2API 的 Codex 模型清单 `GET {baseURL}/models?format=codex`，按每个模型的 `supported_reasoning_levels` 生成推理强度变体（例如 `low`、`medium`、`high`、`xhigh`、`max`、`ultra`），并同步 `context_window` 和输入模态。清单不可用时回退到 `low`、`medium`、`high`、`xhigh`。
- **Codex 加速（Fast / Ultrafast）**：读取 Codex 清单的 `service_tiers`，作为模型的速度选项提供；基础模型默认走标准速度、不发送 `service_tier`，只有用户主动选择 Fast / Ultrafast 时才发送 `service_tier: "priority"` / `"ultrafast"`，并可与原模型的思考强度变体组合。
- **自动判断协议**：按模型自动选择 OpenCode 运行时包——Claude 模型（`claude-*`）走 Anthropic Messages 协议（`@opencode/ai/providers/anthropic-compatible`），Gemini 模型（`gemini-*` / `gemma*`）走 Google Gemini 协议（`@opencode/ai/providers/google`，自动把 Base URL 的 `/v1` 换成 `/v1beta`）；OpenAI 模型优先走 Responses API（`@opencode/ai/providers/openai-compatible/responses`），其余 OpenAI 兼容模型回退到 Chat Completions（`@opencode/ai/providers/openai-compatible`）。同一分组里混合多种模型时也能逐模型分流。
- **自动注册图像模型**：把 `gpt-image-*`、`chatgpt-image*`、`dall-e-*` 或 `type` 为 `image` 的模型注册为 OpenCode 图像模型（`@opencode/ai/providers/openai-compatible/images`）；如果 `/models` 没有列出任何图像模型，默认注册 `gpt-image-2`。文本模型（例如 `sub2api/gpt-6.3-astra`）会自动获得 `generate_image` 工具，调用时自动匹配同一 provider 的图像模型，无需用户手动切换模型，也无需在配置里指定默认生图模型。可通过插件选项 `imageModels` 自定义图像模型列表或关闭。
- **未连接时自动隐藏**：没有保存连接且没有设置 `SUB2API_API_KEY` 时，provider 不会出现在 `/models` 中。

## 安装

```sh
opencode plugin add opencode-sub2api
```

或者手动加到 `opencode.jsonc`：

```jsonc
{
  "plugins": ["opencode-sub2api"]
}
```

本地目录加载（开发调试用）：

```jsonc
{
  "plugins": ["file:///C:/path/to/opencode-sub2api"]
}
```

## 连接

1. 打开 OpenCode，输入 `/connect`。
2. 选择 **Sub2API** → **Sub2API API Key**。
3. 按提示填写：
   - **Base URL**：你的 Sub2API 网关地址，需包含 `/v1`，例如 `https://api.example.com/v1`（只填域名会自动补 `/v1`）。
   - **API Key**：该站点的 `sk-...` 密钥。

连接完成后打开 `/models`，即可看到 `sub2api/<模型ID>`。切换或删除连接用 `/connect` 再次进入 **Sub2API** 管理；切换连接时插件的请求地址和模型列表会一起切换到对应站点。

### 环境变量方式

适合 CI 或固定网关部署：

```sh
opencode service set env SUB2API_API_KEY sk-...
opencode service set env SUB2API_BASE_URL https://api.example.com/v1
```

两个变量同时在 OpenCode 服务进程环境中生效即可，无需 `/connect`（设置 `SUB2API_API_KEY` 后必须提供 `SUB2API_BASE_URL` 或插件选项 `baseURL` 之一）。

## 思考强度

每个模型的档位来自网关返回的 Codex 清单，不同模型可以不一样。例如：

| 模型 | 可用思考强度 |
| --- | --- |
| `sub2api/gpt-6-luna` | `low`、`medium`、`high`、`xhigh`、`max` |
| `sub2api/gpt-5.6-luna` | `low`、`medium`、`high`、`xhigh`、`max` |
| `sub2api/gpt-5.6-terra` | `low`、`medium`、`high`、`xhigh`、`max`、`ultra` |
| `sub2api/gpt-reserve` | `low`、`medium`、`high`、`xhigh`、`max` |

用法：

- 在 `/models` 模型选择器里选对应的变体；
- 或者在模型引用后加 `#变体`：

```sh
opencode run --model sub2api/gpt-6-luna#high "解释这段代码"
```

```jsonc
{
  "model": "sub2api/gpt-6-luna#high"
}
```

变体会按模型对应的协议发送参数：OpenAI Responses 包用 `settings.reasoningEffort`、`settings.reasoningSummary` 和 `settings.include`，OpenAI 兼容 Chat 包用 `settings.reasoningEffort`，Anthropic 包用 `thinking` + `effort`，Google 包用 `thinkingConfig.thinkingLevel`。

## 加速（Fast）

插件读取 `GET {baseURL}/models?format=codex` 返回的 `service_tiers`。基础模型默认使用标准速度，不会发送 `service_tier`；Codex 的 `priority` 档位会作为 Fast 速度选项，选择后才发送 `service_tier: "priority"`（与 Codex 的 Fast 模式请求值一致）；清单中如果还有 `ultrafast` 等档位，也会作为对应速度选项提供。

以 `gpt-6.2-sol` 为例：

- `sub2api/gpt-6.2-sol-fast`：Fast，请求带 `service_tier: "priority"`
- `sub2api/gpt-6.2-sol-ultrafast`：Ultrafast，请求带 `service_tier: "ultrafast"`

加速模型保留原模型的思考强度变体，可以组合使用：

```sh
opencode run --model sub2api/gpt-6.2-sol-fast#high "解释这段代码"
```

OpenCode 的模型速度选择器（`experimental.model_speeds` 或 `OPENCODE_FLAGS=model_speeds`）可用时，在 `/models` 里选中基础模型即可切换 Standard / Fast / Ultrafast；未启用速度选择器时则作为独立的 `<模型ID>-fast` / `<模型ID>-ultrafast` 模型列出供用户选择。实际是否可用及计费倍率由网关分组和账号决定。

## 图像生成

连接后插件会自动注册图像模型（默认 `sub2api/gpt-image-2`）。直接使用文本模型（例如 `sub2api/gpt-6.3-astra`）对话并让 agent 生成或编辑图片即可：OpenCode 会把内置的 `generate_image` 工具提供给文本模型，工具调用会自动选择与当前文本模型同一 provider 的图像模型，不需要手动切换到图像模型，也不需要配置 `experimental.image_generate.model`。图像请求通过同一网关凭据发送到 `{baseURL}/images/generations` 和 `{baseURL}/images/edits`。

网关分组需要允许对应的 `gpt-image-*` 模型并且有可用的图像账号，否则调用会返回网关错误（例如 `No available compatible accounts`）。可通过插件选项 `imageModels` 指定其他图像模型列表，或设为 `false` 关闭图像模型注册。

## 插件选项

使用对象形式可以预设网关地址或调整刷新行为：

```jsonc
{
  "plugins": [
    {
      "package": "opencode-sub2api",
      "options": {
        "baseURL": "https://api.example.com/v1",
        "refreshMs": 600000,
        "imageModels": ["gpt-image-2"]
      }
    }
  ]
}
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `baseURL` | 不设置（`/connect` 时询问用户） | 预设网关地址（含 `/v1`）。设置后 `/connect` 不再询问 Base URL，只要求输入 API Key。只填域名根路径时会自动补 `/v1`。 |
| `refreshMs` | `600000`（10 分钟，与 OpenCode 内置网关一致） | 模型列表刷新间隔（毫秒），最小 `5000`。 |
| `efforts` | 不设置（按模型动态读取） | 不设置时读取网关清单中每个模型的 `supported_reasoning_levels`；传数组（如 `["low","medium","high"]`）则覆盖所有模型；设为 `false` 可关闭变体。 |
| `imageModels` | 不设置（自动识别，未识别时使用 `["gpt-image-2"]`） | 不设置时自动识别 `/models` 中 `gpt-image-*` / `chatgpt-image*` / `dall-e-*` 或 `type` 为 `image` 的模型，若没有则默认注册 `gpt-image-2`；传数组（如 `["gpt-image-2.5-sunburst"]`）则按该列表注册图像模型；设为 `false` 可关闭图像模型注册。 |

## 说明

- Provider ID 为 `sub2api`，集成 ID 为 `sub2api`；默认运行时包为 `@opencode/ai/providers/openai-compatible/responses`（OpenAI Responses API）。Claude / Gemini 模型会按模型自动覆盖为对应的协议包；不在 Codex 清单且不属于 OpenAI（`owned_by` 为 `openai` 或模型名属于 `gpt-*` / `codex*` / `o1`.. 等常见 Responses 模型）的 OpenAI 兼容模型会回退到 `@opencode/ai/providers/openai-compatible`（Chat Completions）；图像模型覆盖为 `@opencode/ai/providers/openai-compatible/images`。
- 文本模型通过 OpenCode 内置的 `generate_image` 工具自动调用图像模型，模型解析会优先匹配当前会话文本模型所在的同一个 provider（`sub2api`）。如果网关不支持图像或分组没有可用图像账号，图像请求会以网关错误失败。
- 模型列表来自 `{baseURL}/models`，思考强度、加速档位、上下文窗口和输入模态来自 `{baseURL}/models?format=codex`；网关不返回的字段使用 OpenCode 回退值（输出 32,000 tokens、开启工具调用等）。
- 网关暂不可用或返回错误（如 `INSUFFICIENT_BALANCE`）时会保留上一次成功获取的模型列表，错误写入服务端日志；Codex 清单不可用时仍会加载模型列表，只是思考强度回退为默认四档。
