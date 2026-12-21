[English](https://github.com/WuShFeng/opencode-sub2api/blob/main/README.md) | [中文](https://github.com/WuShFeng/opencode-sub2api/blob/main/README.zh-CN.md)

# opencode-sub2api

[OpenCode V2](https://opencode.ai/docs/) provider plugin for [Sub2API](https://github.com/Wei-Shaw/sub2api) gateways.

## Installation

```sh
npm install opencode-sub2api
```

Add to `opencode.jsonc` in the project root:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./node_modules/opencode-sub2api"]
}
```

For a global install, run `opencode plugin add opencode-sub2api@latest` to skip the two steps above.

## Usage

1. In OpenCode, run `/connect` and choose **Sub2API → Sub2API API Key**.
2. Enter the gateway URL (for example `https://api.example.com/v1`) and **API Key**.
3. Run `/models` and select a model under `sub2api/`.

Reasoning effort and speed tiers come from `supported_reasoning_levels` and `service_tiers` returned by the gateway's `GET /v1/models?format=codex`.

## Image model selection

The newest available image generation model is selected automatically. The `/image` command is registered as a server command, so it works from TUI, Desktop, and the server API/CLI:

- `/image` opens the image model picker.
- `/image <model-id>` switches directly to a Sub2API image model.
- `/image auto` restores automatic newest-model selection.

## Optional configuration

- **Environment variables**: set `SUB2API_BASE_URL` and `SUB2API_API_KEY` for the OpenCode server process to skip `/connect`.
