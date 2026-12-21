[English](./README.md)

# opencode-sub2api

在 [OpenCode V2](https://opencode.ai/docs/) 中使用 [Sub2API](https://github.com/Wei-Shaw/sub2api) 的聊天和生图模型。

## 安装

```sh
opencode plugin add opencode-sub2api@latest
```

如需仅在当前项目启用，可跳过上面的命令，直接将 `"opencode-sub2api@latest"` 加入项目 `opencode.jsonc` 的 `plugins` 数组。

## 连接

运行 `/connect`，选择 **Sub2API → Sub2API API Key**，填写账号别名（选填，如「公司账号」）、网关地址（如 `https://api.example.com/v1`）和 API Key。别名留空时使用 OpenCode 默认名称，之后也可以在 OpenCode 中重命名。

再次运行 `/connect` 可添加更多账号，包括同一网关下的不同账号。连接成功后，TUI 或 Desktop 插件会将别名应用到新账号。在 Desktop 2.6+ 中，请在连接前到 **设置 → 扩展 → 插件** 启用 **Sub2API**，以使用账号别名和可搜索的生图模型选择器。

也可以为 OpenCode 服务进程设置 `SUB2API_BASE_URL` 和 `SUB2API_API_KEY`，跳过 `/connect`。

## 选择模型

- `/models`：选择 `sub2api/` 下的聊天模型。基础模型列表优先加载，更多思考强度、Fast 等加速档位及预估价格在后台更新。
- `/image`：从列表中选择生图模型。插件默认使用最新的可用模型，并按账号记住你的选择。

每个项目都会直接从网关获取当前账号的模型能力和计费倍率。打开新项目或切换账号后，需要等网关返回模型能力信息，才能选择依赖这些信息的加速档位和思考强度。

部分网关根据 `client_version` 决定返回哪些模型能力。插件会从 npm 查询 `@openai/codex` 最新正式版本，查询时不发送网关凭据。版本号在内存中保留 24 小时，查询失败或超过 5 秒时使用 `0.179.0`。如果网关的 `/sub2api/billing` 返回 HTTP 404，插件按倍率 1 估算价格。
