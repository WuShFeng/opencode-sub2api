[English](https://github.com/WuShFeng/opencode-sub2api/blob/main/README.md) | [中文](https://github.com/WuShFeng/opencode-sub2api/blob/main/README.zh-CN.md)

# opencode-sub2api

[OpenCode V2](https://opencode.ai/docs/) 的 [Sub2API](https://github.com/Wei-Shaw/sub2api) 网关插件。

## 安装

```sh
npm install opencode-sub2api
```

在项目根目录的 `opencode.jsonc` 中添加：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./node_modules/opencode-sub2api"]
}
```

如需全局安装，直接运行 `opencode plugin add opencode-sub2api@latest`，跳过以上两步。

## 使用

1. 在 OpenCode 中输入 `/connect`，选择 **Sub2API → Sub2API API Key**。
2. 填写网关地址（如 `https://api.example.com/v1`）和 **API Key**。
3. 输入 `/models`，选择 `sub2api/` 下的模型。

思考强度和加速档位分别来自网关 `GET /v1/models?format=codex` 返回的 `supported_reasoning_levels` 和 `service_tiers`。

## 生图模型切换

默认会自动选择最新的可用生图模型。`/image` 注册为服务端命令，TUI、Desktop 和通过 server API/CLI 调用都可用：

- `/image`：打开生图模型选择器。
- `/image <model-id>`：直接切换到指定的 Sub2API 生图模型。
- `/image auto`：恢复自动选择最新模型。

## 可选配置

- **环境变量**：为 OpenCode 服务进程设置 `SUB2API_BASE_URL` 和 `SUB2API_API_KEY`，可跳过 `/connect`。
