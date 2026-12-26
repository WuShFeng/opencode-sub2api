[English](./README.md)

# opencode-sub2api

在 [OpenCode V2](https://opencode.ai/docs/) 中使用 [Sub2API](https://github.com/Wei-Shaw/sub2api) 的聊天和生图模型。

## 安装

```sh
opencode plugin add opencode-sub2api@latest
```

只在当前项目使用？跳过上述命令，将 `"opencode-sub2api@latest"` 加入项目 `opencode.jsonc` 的 `plugins` 数组。

## 连接

**Desktop 2.6+**：连接前在 **设置 → 扩展 → 插件** 启用 **Sub2API**，以使用 `/image`、账号别名和可搜索的生图模型选择器。

运行 `/connect`，选择 **Sub2API → Sub2API API Key**，填写网关地址（如 `https://api.example.com/v1`）和 API Key。可为账号设置别名，重复此步骤即可添加多个账号。

也可在 OpenCode 服务端设置 `SUB2API_BASE_URL` 和 `SUB2API_API_KEY`。

## 选择模型

- `/models`：选择 `sub2api/` 下的聊天模型。
- `/image`：像 `/model` 一样直接打开生图模型选择器。默认使用最新可用模型，按账号记住选择。

启动或切换账号时，插件会先确认当前账号、凭证和网关地址。若与缓存匹配且模型选项未变，插件会立即恢复该账号上次保存的完整目录，并在后台刷新。更换密钥、令牌或网关地址后，原缓存不再匹配。

网关的模型列表决定可用的聊天和生图模型，Codex 清单补充 `max`、Fast 等档位。插件并行请求两者，等两项请求结束后再一次显示首次刷新结果。未命中缓存时，目录在此之前暂时为空。

若某一项请求失败或没有返回模型，插件会尽量沿用该来源上次的有效数据，并使用另一项的结果。首次加载时仅有单一来源的目录不会作为完整缓存保存。插件会在下次定时刷新时重试。缓存可能暂时过时，实际访问权限由网关决定。计费信息和 models.dev 元数据在后台加载。
