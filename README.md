[中文](./README.zh-CN.md)

# opencode-sub2api

Use [Sub2API](https://github.com/Wei-Shaw/sub2api) chat and image models in [OpenCode V2](https://opencode.ai/docs/).

## Installation

```sh
opencode plugin add opencode-sub2api@latest
```

For a single project, add `"opencode-sub2api@latest"` to the `plugins` array in `opencode.jsonc` instead.

## Connect

Run `/connect`, choose **Sub2API → Sub2API API Key**, then enter an optional account alias (e.g. `Work`), your gateway URL (e.g. `https://api.example.com/v1`) and API key. Leave the alias blank for OpenCode's default name. You can rename accounts later in OpenCode.

Repeat `/connect` for additional accounts, even on the same gateway. The TUI or Desktop plugin applies the alias to the new account after connection. On Desktop 2.6+, enable **Sub2API** in **Settings → Extensions → Plugins** before connecting to use aliases and the searchable image picker.

To skip `/connect`, set `SUB2API_BASE_URL` and `SUB2API_API_KEY` on the OpenCode server.

## Choose a model

- `/models` — Choose a chat model under `sub2api/`. The base list loads first. Additional reasoning levels, speeds such as Fast, and estimated prices update in the background.
- `/image` — Choose an image model from the list. The plugin defaults to the newest available model and remembers your selection per account.

Each project loads the active account's capabilities and billing multiplier directly from the gateway. After opening a project or switching accounts, wait for the gateway to respond before selecting a speed or reasoning level that requires its manifest.

Some gateways use `client_version` to decide which capabilities to advertise. The plugin looks up the latest stable `@openai/codex` version on npm without sending gateway credentials. It keeps the version in memory for 24 hours and falls back to `0.179.0` if the lookup fails or takes longer than 5 seconds. Gateways that return HTTP 404 for `/sub2api/billing` use a multiplier of 1 for price estimates.
