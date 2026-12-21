[English](./README.md)

# opencode-sub2api

在 [OpenCode V2](https://opencode.ai/docs/) 中使用 [Sub2API](https://github.com/Wei-Shaw/sub2api) 的聊天和生图模型。

## 安装

```sh
opencode plugin add opencode-sub2api@latest
```

如需仅在当前项目启用，可跳过上面的命令，直接将 `"opencode-sub2api@latest"` 加入项目 `opencode.jsonc` 的 `plugins` 数组。

## 连接

运行 `/connect`，选择 **Sub2API → Sub2API API Key**，填写网关地址（如 `https://api.example.com/v1`）和 API Key。

也可以为 OpenCode 服务进程设置 `SUB2API_BASE_URL` 和 `SUB2API_API_KEY`，跳过 `/connect`。

## 选择模型

- `/models`：选择 `sub2api/` 下的聊天模型。网关支持时，还可选择思考强度和加速档位。
- `/image`：选择生图模型，也可用 `/image <模型 ID>` 直接切换。插件默认使用最新的可用模型，并记住你的选择。

在 Desktop 2.6+ 的 **设置 → 扩展 → 插件** 中启用 **Sub2API**，即可使用可搜索的弹窗。也可在命令面板中直接选择 **Select Sub2API image model**。
