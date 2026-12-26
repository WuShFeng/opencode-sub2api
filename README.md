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

- `/models` — Choose a chat model under `sub2api/`.
- `/image` — Open the image model picker directly, like `/model`. The plugin defaults to the newest available model and remembers your choice per account.

At startup and when you connect or switch accounts, the plugin requests two sources in parallel. The gateway's model list determines which chat and image models are available. Its Codex manifest adds options like `max` and Fast. The catalog stays empty until both requests finish, then shows the combined result.

If one source fails or returns no models, the plugin uses the other. If neither provides models, it tries again at the next scheduled refresh. Billing and models.dev metadata load in the background.
