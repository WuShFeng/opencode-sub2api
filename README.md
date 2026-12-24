[中文](./README.zh-CN.md)

# opencode-sub2api

Use [Sub2API](https://github.com/Wei-Shaw/sub2api) chat and image models in [OpenCode V2](https://opencode.ai/docs/).

## Installation

```sh
opencode plugin add opencode-sub2api@latest
```

For one project only, add `"opencode-sub2api@latest"` to `plugins` in the project's `opencode.jsonc` instead.

## Connect

**Desktop 2.6+:** Enable **Sub2API** in **Settings → Extensions → Plugins** before connecting to use `/image`, account aliases and the searchable image model picker.

Run `/connect`, choose **Sub2API → Sub2API API Key**, and enter your gateway URL (e.g. `https://api.example.com/v1`) and API key. Optionally name the account. Repeat for additional accounts.

Alternatively, set `SUB2API_BASE_URL` and `SUB2API_API_KEY` on the OpenCode server.

## Choose a model

- `/models` — Choose a chat model under `sub2api/`. Options like `max` and Fast appear once the gateway reports support.
- `/image` — Open the image model picker directly, like `/model`. The plugin defaults to the newest available model and remembers your choice per account.
