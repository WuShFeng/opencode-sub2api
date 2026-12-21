[中文](./README.zh-CN.md)

# opencode-sub2api

Use [Sub2API](https://github.com/Wei-Shaw/sub2api) chat and image models in [OpenCode V2](https://opencode.ai/docs/).

## Installation

```sh
opencode plugin add opencode-sub2api@latest
```

For a single project, add `"opencode-sub2api@latest"` to the `plugins` array in `opencode.jsonc` instead.

## Connect

Run `/connect`, choose **Sub2API → Sub2API API Key**, then enter your gateway URL (e.g. `https://api.example.com/v1`) and API key.

To skip `/connect`, set `SUB2API_BASE_URL` and `SUB2API_API_KEY` on the OpenCode server.

## Choose a model

- `/models` — Choose a chat model under `sub2api/`. The gateway supplies reasoning levels and speed tiers when available.
- `/image` — Choose an image model, or switch directly with `/image <model-id>`. The plugin defaults to the newest available model and remembers your selection.

On Desktop 2.6+, enable **Sub2API** in **Settings → Extensions → Plugins** for a searchable picker. You can also open it from the command palette with **Select Sub2API image model**.
