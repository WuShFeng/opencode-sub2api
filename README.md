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

At startup or after an account switch, the plugin first checks the active account, credential and gateway URL. If they match a saved catalog and the model options are unchanged, it immediately restores that account's last complete catalog and refreshes it in the background. Changing the key, token or gateway URL invalidates the match.

The gateway's model list determines which chat and image models are available. Its Codex manifest adds options like `max` and Fast. The plugin requests both in parallel and waits for both to finish before showing the first update. Without a matching cache, the catalog stays empty until then.

If either source fails or returns no models, the plugin keeps its last valid data if available and uses the other source. A first load with just one source is never saved as a complete catalog. The plugin retries at the next scheduled refresh. Cached models may be out of date; the gateway decides which requests are allowed. Billing and models.dev metadata load in the background.
