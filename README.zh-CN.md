<div align="center">

[**English**](README.md) · [**简体中文**](README.zh-CN.md)

</div>

# 编码套餐 for Copilot

![编码套餐使用演示](https://raw.githubusercontent.com/jqknono/coding-plans-for-copilot/main/assets/tutorial.gif)

**一键切换多厂商 AI 模型，打破 Copilot 套餐限制。**

支持智谱、Kimi、讯飞、火山引擎、MiniMax、百度千帆、腾讯云、京东云、快手 KAT、X-AIO、Compshare、阿里云、小米 MiMo、DeepSeek 等国产大厂，以及**任何**遵循 OpenAI Chat、OpenAI Responses 或 Anthropic 协议风格的供应商。无需改变使用习惯，直接在 VS Code Copilot Chat 中调用。

本插件定位是通用协议适配器，而不是 Copilot 私有 endpoint 的复刻。它只发送 OpenAI/Anthropic 兼容 API 能理解的公开字段，避免依赖 Copilot 私有请求字段；因此可以兼容 Codex、Claude Code 等反代出的 API，而原生 VS Code/Copilot Chat 内置请求通常不能直接兼容这类反代入口。

---

## VS Code Web 平台

本扩展现可运行于 VS Code Web，包括 `vscode.dev` 与 `github.dev`。只要目标宿主提供 Copilot Chat 和 SCM/Git 提供商，语言模型提供商、供应商配置和 Secret Storage API Key、模型刷新、模型配置复制、用量状态栏及提交消息命令都会可用。

- 浏览器扩展宿主不能运行本地 Git 可执行程序。启用 `coding-plans.commitMessage.useRecentCommitStyle` 时，Web 端只会跳过可选的最近提交风格样本，提交消息仍基于当前 SCM diff 生成。
- 请求由浏览器扩展宿主直接发出。配置的 API 端点，包括 `/models` 和可选用量端点，都必须允许对应的跨域请求（CORS）。若上游 API 不支持浏览器请求，请使用支持 CORS 的供应商端点或代理。

## 核心特性

- **多协议统一接入**：支持 OpenAI Chat（`/chat/completions`）、OpenAI Responses（`/responses`）、Anthropic（`/messages`）三种协议风格，适配任意兼容供应商。
- **通用请求格式**：不使用 Copilot 私有请求字段，优先发送公开兼容字段，适配 Codex、Claude Code 等反代出的 OpenAI/Anthropic 风格 API。
- **Anthropic 协议优先**：内置供应商默认使用 Anthropic 风格端点（`/messages`）。
- **零学习成本**：完全集成到 VS Code Copilot Chat，不改变任何操作习惯。
- **灵活模型管理**：支持动态拉取 `/models` 端点，也可自定义模型列表。
- **智能 Commit 生成**：基于 Git 变更自动生成符合 Conventional Commits 规范的提交消息。
- **编码套餐看板**：访问 [GitHub Pages 看板](https://jqknono.github.io/coding-plans-for-copilot/) 查看多家编码套餐月费与权益，以及 OpenRouter 供应商性能指标。看板每日自动更新，支持多维度筛选与 URL 状态同步。
- **密钥安全**：API Key 使用 VS Code Secret Storage 本地保存，不上云不共享。

## 插件工作流程

以下流程图描述默认的 Coding Plans 模式。

下图展示模型从供应商配置到 Copilot Chat 请求的主要路径。只有启用并触发模型发现时才会请求远端模型；其他情况下使用已配置模型。提交消息生成和套餐用量流程见表格。

```mermaid
flowchart TD
  subgraph setup["配置与模型发现"]
    A["配置供应商、Base URL 和 API Key"] --> B["校验配置；密钥保存到 Secret Storage"]
    B --> C["注册模型提供器并构建模型清单"]
    C --> D{"已启用并触发模型发现？"}
    D -->|是| E["请求 /models；合并手动配置"]
    D -->|否| F["使用已配置模型"]
    E --> G["在 VS Code 模型选择器中展示供应商模型"]
    F --> G
  end

  subgraph chat["Copilot Chat 请求"]
    G --> H["选择模型；VS Code 提供消息和选项"]
    H --> I["解析供应商与模型；应用选项及 token 预算"]
    I --> J{"协议风格"}
    J -->|OpenAI Chat| K["POST /chat/completions"]
    J -->|OpenAI Responses| L["POST /responses"]
    J -->|Anthropic| M["POST /messages"]
    K --> N["解析响应；映射文本、思考和工具调用"]
    L --> N
    M --> N
    N --> O["将响应片段流式返回 Copilot Chat"]
  end
```

### 与 VS Code Chat 的数据交换

选定模型后，VS Code Chat 通过 `LanguageModelChatProvider` API 将消息、请求选项、可用工具和取消令牌交给扩展。扩展读取 VS Code Secret Storage 中对应供应商的 API Key，按模型配置的协议直接请求供应商端点，再把解析后的响应片段流式交回 VS Code Chat。工具调用以 VS Code 语言模型响应部分返回，由 Chat 宿主按其工具策略处理。

```mermaid
sequenceDiagram
  actor User as 用户
  participant Chat as VS Code Chat
  participant API as VS Code Language Model API
  participant Extension as Coding Plans 扩展
  participant Secrets as VS Code Secret Storage
  participant Vendor as 已配置的供应商 API

  Extension->>API: 注册 LanguageModelChatProvider
  API-->>Chat: 在模型选择器中提供已配置模型
  User->>Chat: 选择模型并发送消息
  Chat->>API: 提交 messages、options、tools
  API->>Extension: 调用 provideLanguageModelChatResponse
  Extension->>Secrets: 读取该供应商的 API Key
  Secrets-->>Extension: 返回 API Key
  Extension->>Extension: 转换消息、选项并解析模型预算

  alt OpenAI Chat Completions
    Extension->>Vendor: HTTPS POST /chat/completions
  else OpenAI Responses
    Extension->>Vendor: HTTPS POST /responses
  else Anthropic Messages
    Extension->>Vendor: HTTPS POST /messages
  end

  loop 响应流或完整响应
    Vendor-->>Extension: 返回响应内容或流式事件
    Extension->>Extension: 按协议解析并转换响应部分
    Extension-->>API: progress.report 文本、思考或工具调用
    API-->>Chat: 传递 LanguageModelResponsePart
    Chat-->>User: 展示增量回答或处理工具调用
  end

  opt 请求被取消
    Chat-->>API: 取消当前请求
    API-->>Extension: 通知 CancellationToken
    Extension-->>Vendor: AbortController 中止上游请求
  end
```

API Key 保存在 VS Code Secret Storage；聊天请求由扩展宿主直接发送到配置的供应商端点，不经本插件的中转服务。

| 辅助流程 | 执行内容 |
| --- | --- |
| Commit 消息 | 读取暂存变更（没有暂存内容时读取工作区 diff），调用 VS Code 聊天模型生成，再规范化并校验后写入 SCM 输入框。 |
| 套餐用量 | 定期请求配置的 `usageUrl`，并在状态栏与上下文用量一同展示。 |

---

## 快速开始

### 安装

**推荐方式**：在 VS Code 扩展市场搜索「编码套餐」或 `Coding Plans for Copilot` 直接安装。

#### 方式一：VS Code 内安装（推荐）

1. 打开 VS Code
2. 按 `Ctrl+Shift+X` 打开扩展面板
3. 在搜索框中输入 `Coding Plans for Copilot` 或 `编码套餐`
4. 点击 **Install** 安装
5. 安装完成后，按 `Ctrl+Shift+P` 输入 `编码套餐` 即可看到相关命令

#### 方式二：命令行安装

```bash
code --install-extension techfetch-dev.coding-plans-for-copilot
```

#### 方式三：从市场页面安装

👉 [VS Code 扩展市场直达链接](https://marketplace.visualstudio.com/items?itemName=techfetch-dev.coding-plans-for-copilot)

点击市场页面上的 **Install** 按钮，会自动在 VS Code 中打开扩展并安装。

> **前置条件**：需要 VS Code ≥ 1.142.0，且已安装 [GitHub Copilot](https://marketplace.visualstudio.com/items?itemName=GitHub.copilot) 扩展。

### 选择聊天模式

`coding-plans.useNativeCustomEndpoint` 是所有供应商共用的应用级开关，属于**实验性功能**，默认关闭。修改后选择**立即重载**，或选择**稍后**保留当前模式和进行中的请求，直到下次重载。已打开的窗口需分别重载。切换不会迁移会话、删除分组或转移密钥。

| 功能 | Coding Plans（默认） | 原生 Custom Endpoint |
| --- | --- | --- |
| 聊天、流式、工具调用、错误处理 | 插件适配器 | VS Code / Copilot，插件不转发聊天请求 |
| 模型发现、套餐查询 | 使用插件密钥 | 使用独立的插件密钥，明确选择套餐账户 |
| 插件提交消息、`Ctx`、终端意图 | 可用 | 停用 |

**原生接入**

打开开关并重载。原生模式不会自动导入 `coding-plans.vendors` 或密钥。当前 Profile 已有目标模型且端点正确时，在新聊天中直接选择即可。要重新打开引导，按 **F1** 运行 **编码套餐：配置原生 Custom Endpoint 或批量导出模型**，也可以在**管理编码套餐配置**的首项打开。

1. **没有目标分组时先建组。** 运行 **Chat: Manage Language Models**，点击右上角 **Add Models**，选择菜单最底部的 **Custom Endpoint**。填写组名，在 VS Code 提示中录入聊天密钥。不同密钥的供应商应分组配置。
2. **复制模型。** 在插件引导中选择**按供应商批量导出模型**，选择供应商并勾选需要的模型。核对端点和协议后复制 `models` 数组。导出不会读取密钥或访问供应商。
3. **打开语言模型配置（JSON）。** 在复制成功通知中点击该操作，或在命令面板搜索 **Open Language Models (JSON)**。在 `chatLanguageModels.json`（不是 `settings.json`）中替换目标组的空 `models` 数组，已有模型时只合并条目，保留密钥引用和其他分组。手动清单使用模型级 URL，组级 `url` 可能优先触发自动发现。保存后在新聊天中选择该模型。

**可选的管理功能：**通过“管理编码套餐配置”单独设置插件密钥。手动刷新只对启用发现且有插件密钥的厂商请求 `/models`，更新 `coding-plans.vendors`，不会改写原生分组。需要同步时重新导出并手动合并。对配置了 `usageUrl` 的厂商，选择“查询此供应商的套餐用量”并确认地址，插件会每五分钟发送一次 Bearer 认证的 GET 请求。状态栏显示当前工作区选定的套餐厂商，不跟随聊天模型；点击后可更换或停止查询。

使用中转服务时请检查原生路径是否补充 `/v1`、认证覆盖及 Responses 状态支持。原生聊天不经过插件的 Schema 兼容、语言指令、窗口覆盖或流式诊断。若宿主或组织策略不支持 Custom Endpoint，关闭开关并重载即可恢复插件模式，已有原生分组仍独立保留。


### 配置

添加自定义端点时，打开 **Language Models → Add Models → Coding Plans**，依次填写供应商名称、可选的 **Base URL**（新增或更新供应商地址时填写；复用 `coding-plans.vendors` 中已有供应商时可留空）和可选的 API Key。供应商信息保存到用户全局设置 `coding-plans.vendors`；API Key 仅存入 VS Code Secret Storage。新增供应商启用 `/models` 发现并省略 `defaultApiStyle`，以便逐个推断新模型的协议；已有密钥时会自动获取该供应商的模型列表、写回设置并展示，即使关闭 `autoRefreshModels` 也会执行。每个连接配置在扩展会话中自动发现一次，重复或并发查询不会反复请求；失败重试或后续刷新可执行 **Coding Plans: Update Coding Plans Models List**，也可手动配置模型及协议。已有供应商的其他选项和模型覆盖属性保持不变。工作区级 `vendors` 数组仍会覆盖用户设置；如需使用全局列表，请移除该覆盖。

对于内置或已配置的供应商：

1. 按 `Ctrl+Shift+P`，输入 `编码套餐：管理编码套餐配置`
2. 在供应商选项框中选择你已注册的平台（如智谱、Kimi、火山引擎等）
3. 选择「Set API Key」，粘贴你的 API Key；扩展会保存密钥并刷新模型
4. 打开 Copilot Chat（`Ctrl+L`），在模型选择器中选择 `Coding Plans` 提供的模型
5. `Thinking Effort` 请在模型行 `More Actions` 中按请求设置，其中 OpenAI Chat 兼容模型支持 `none` / `low` / `medium` / `high` / `xhigh` / `max`，并显示 `Thinking Type`（`enabled` / `disabled` / `default`，默认 `default`；`default` 省略 `thinking` 字段，只发送 `reasoning_effort`，与原生 Custom Endpoint 一致）。需要 `thinking.enabled` 时请选择 `enabled`。OpenAI Responses 模型支持 `low` / `medium` / `high` / `xhigh` / `max`（默认 `high`），并提供 `Reasoning Summary`（`auto` / `concise` / `detailed` / `none`，默认 `auto`）。Anthropic 模型显示 `Thinking Effort`（`low` / `medium` / `high` / `xhigh` / `max`，默认 `high`）和 `Thinking Type`（`think` / `non-think`，默认 `think`）；`think` 会发送 `thinking.enabled`，并把 Effort 映射为 `budget_tokens`，`non-think` 关闭 thinking。三个协议统一声明原生字段 `reasoningEffort`；adapter 将调用方的 `thinkingEffort` / `effort` 别名归一到该字段，并优先采用原生字段。More Actions 同时提供输入预算 Context Size。
6. 供应商启用 `useModelsEndpoint` 后，执行 `Coding Plans: Update Coding Plans Models List` 可请求 `/models`、写回模型列表并刷新选择器。保存 settings/API Key 会即时本地重建已配置模型，预算随之生效；`coding-plans.autoRefreshModels: false` 仅关闭自动选择器同步及空查询刷新。除上述原生 Add Models 连接初始化外，远端发现与模型列表写回仍由手动更新命令执行。
   - 模型发现优先读取 [models.dev](https://models.dev/) 的 `catalog.json`，失败时回退 `api.json`，按模型 ID/名称补全新条目的能力、预算来源及价格元数据。已有手工属性与预算保持原值；自动来源能力可随发现刷新。
   - 新发现的模型优先继承显式设置的 `defaultApiStyle`（包括 `chat-completions`），不写入模型级覆盖。省略该设置时，按模型 ID 中各路径段的前缀推断，忽略大小写：`openai`、`gpt`、`xai`、`grok` 使用 `responses`，`anthropic`、`claude` 使用 `messages`。未命中再参考 models.dev，最后回退到 `chat-completions`。已有模型的 `apiStyle` 不会被刷新覆盖。
也可以直接编辑 `settings.json`，插件会打开设置页并定位到 `coding-plans.vendors`。

**Copilot harness（VS Code 1.149.0）**：Agent Host BYOK 桥接读取 `configurationSchema.properties.reasoningEffort`，生成原生思考强度选择器。插件同时声明数字 `contextSize` 档位；这个宿主版本仅向 harness 传递固定上下文上限，因此显示 **Max context**。普通 VS Code Chat / 管理语言模型界面提供 Context Size 选择器，harness 内的 Context 选择器需要宿主桥接支持。设置 `coding-plans.maxContextWindowOverride` 可覆盖当前窗口内所有 Coding Plans 模型向宿主声明的固定总容量，同时约束插件请求预算，但不会提高上游真实能力。若要保留 `chatLanguageModels.json` 中已保存的推理选择，请将对应模型设置键统一为 `reasoningEffort`。

### 内置供应商端点

以下供应商已内置默认配置，安装后即可使用：

| 供应商 | 默认端点（内置） | 其他端点 |
| --- | --- | --- |
| 智谱（zhipu） | `https://open.bigmodel.cn/api/coding/paas/v4` | `https://open.bigmodel.cn/api/anthropic`（Claude Code） / `https://open.bigmodel.cn/api/paas/v4`（通用） |
| z.ai | `https://api.z.ai/api/anthropic` | `https://api.z.ai/api/coding/paas/v4` |
| 火山引擎 | `https://ark.cn-beijing.volces.com/api/coding/v3`（Responses） | `https://ark.cn-beijing.volces.com/api/coding/v1`（Anthropic；`authType: "bearer"`） |
| Volcengine Overseas | `https://ark.ap-southeast.bytepluses.com/api/coding` | `https://ark.ap-southeast.bytepluses.com/api/coding/v3` |
| Kimi | `https://api.kimi.com/coding/v1` | `https://api.kimi.com/coding/v1` |
| 阿里云（Aliyun） | `https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic` | `https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` |
| 腾讯云 | `https://api.lkeap.cloud.tencent.com/plan/anthropic` | `https://api.lkeap.cloud.tencent.com/plan/v3` |
| 小米 MiMo | `https://token-plan-cn.xiaomimimo.com/anthropic` | `https://token-plan-cn.xiaomimimo.com/v1` |
| DeepSeek | `https://api.deepseek.com/anthropic` | `https://api.deepseek.com/v1` |
| OpenRouter | `https://openrouter.ai/api` | `https://openrouter.ai/api/v1` |

#### 火山引擎 Coding Plan

内置供应商保持名称 `火山引擎`（保留 Secret Storage 密钥关联），使用 `defaultApiStyle: "responses"`、`baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3"` 和 `useModelsEndpoint: false`，最终请求地址为 `https://ark.cn-beijing.volces.com/api/coding/v3/responses`。平台也支持 `/api/coding/v3/chat/completions`；Responses 是推荐默认协议，并非唯一支持的协议。

静态模型 ID 为 `doubao-seed-evolving`、`doubao-seed-2.1-turbo`、`doubao-seed-2.0-lite`、`minimax-m3`、`glm-5.3`、`glm-5.3-flash`、`deepseek-v4-flash`、`deepseek-v4-pro`、`kimi-k2.7-code`、`kimi-k3`。模板不预设未经证实的模型级视觉、上下文窗口或 thinking 参数。保持非空 `models` 和关闭发现后，即使强制刷新也只使用静态列表，不请求 `/models`。在 Manage Language Models 中显式添加 `火山引擎` 供应商 group 才显示模型；未作用域化的 `Coding Plans` 根仍保持隐藏。

如需 Anthropic 兼容入口，将供应商设为 `defaultApiStyle: "messages"`、`authType: "bearer"`、`baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v1"`，同时保留 `useModelsEndpoint: false` 与静态模型。本扩展只附加 `/messages`，最终地址为 `https://ark.cn-beijing.volces.com/api/coding/v1/messages`，**请使用此扩展专用基地址，区分 Claude Code 的 `/api/coding` 路径**。官方 Claude Code 配置使用 `ANTHROPIC_AUTH_TOKEN`，对应 Bearer 认证；本扩展使用“管理供应商配置”保存的密钥，该环境变量仅属于 Claude Code 配置。Anthropic Bearer 请求仍携带 `anthropic-version: 2023-06-01`，省略 `x-api-key`。

**已有显式设置不会随模板自动替换。** 请手动修改 `coding-plans.vendors` 中现有的 `火山引擎` 条目，更新地址、协议、静态模型及 `useModelsEndpoint: false`。`models[].apiStyle` 优先于 `defaultApiStyle`，旧模型级协议也需删除或同步修改。不要回退到通用 `/api/v3`：它不属于这里的 Coding Plan 路由，可能产生额外按量费用。`/models` 请求失败会回退已配置或缓存模型，并非必然清空列表。

参考：[Claude Code 认证](https://docs.volcengine.com/docs/82379/1928262)、[Codex Responses 配置](https://docs.volcengine.com/docs/82379/2556056)、[Coding Plan API 支持](https://docs.volcengine.com/docs/82379/2188958)。上游可用性与账号模型权限仍需使用自己的 Coding Plan 密钥验证。

### 配置示例

> Moonshot/Kimi 注意事项：部分 Anthropic-compatible 入口在开启 thinking 且发生工具调用续轮时，会要求 assistant tool-call 历史消息携带非标准 `reasoning_content` 字段，并可能返回 `thinking is enabled but reasoning_content is missing in assistant tool call message`。本项目的 Anthropic 路径默认省略该字段。使用 Moonshot/Kimi 的 Anthropic 入口时，建议在模型行 `More Actions` 中关闭 thinking；如需 thinking 能力，优先改用 OpenAI Chat 兼容 API 并配置 `apiStyle` 为 `chat-completions`。详见 [Moonshot Anthropic Thinking Tool-Call Compatibility](docs/moonshot-anthropic-thinking-tool-call.md)。

**Anthropic 风格示例**

```json
{
  "coding-plans.vendors": [
    {
      "name": "my-anthropic-vendor",
      "baseUrl": "https://api.example.com/anthropic",
      "defaultApiStyle": "messages",
      "useModelsEndpoint": false,
      "models": [
        {
          "name": "my-model",
          "enabled": true,
          "capabilities": { "tools": true, "vision": false },
          "contextWindow": 160000,
          "maxInputTokens": 128000,
          "maxOutputTokens": 30000,
          "limitSource": "configured",
          "contextBudget": { "inputTokens": 64000, "outputTokens": 16000 }
        }
      ]
    }
  ]
}
```

**OpenAI Chat 风格**

```json
{
  "coding-plans.vendors": [
    {
      "name": "my-openai-vendor",
      "baseUrl": "https://api.example.com/v1",
      "defaultApiStyle": "chat-completions",
      "useModelsEndpoint": true,
      "models": []
    }
  ]
}
```

**OpenAI Responses 风格**

```json
{
  "coding-plans.vendors": [
    {
      "name": "openai-responses-demo",
      "baseUrl": "https://api.openai.com/v1",
      "defaultApiStyle": "responses",
      "useModelsEndpoint": false,
      "models": [
        {
          "name": "gpt-5",
          "apiStyle": "responses",
          "enabled": true,
          "editTools": ["apply-patch"],
          "price": {
            "inputCost": 4,
            "cacheCost": 1,
            "outputCost": 12
          },
          "maxInputTokens": 400000,
          "maxOutputTokens": 128000,
          "reasoningEffortFormat": "responses",
          "streaming": true,
          "supportsReasoningEffort": ["high", "xhigh", "max"],
          "capabilities": { "tools": true, "vision": false, "thinking": true },
          "zeroDataRetentionEnabled": false
        }
      ]
    }
  ]
}
```

### 可配置项

编辑器 schema 推荐当前字段；读取入口兼容已知历史字段，业务层统一使用 `chat-completions`、`responses`、`messages`。当前字段优先，原始设置保持原样；参照[配置兼容与迁移](docs/configuration-migration.md)。

宿主返回 `Failed to load skill` 时，Coding Plans 会弹窗提示并结束本轮，不再请求模型。请检查技能名称和权限。参数只能单独传 `skill`，或同时传 `server` 和 `uri`。若 Responses 上游会补齐未使用的参数，可在 `coding-plans.vendors` 对应供应商中设置 `"strictMode": false`。

供应商拒绝请求参数或工具参数结构时，插件会弹窗并以文本提示结束本轮，避免宿主重复请求。详情见 **输出 → Coding Plans**。Responses 严格模式也会限制可空对象与嵌套对象，只允许已声明的字段；工具需要任意动态键时，请将该供应商的 `strictMode` 设为 `false`。

将 `coding-plans.logLevel` 设为 `info`，在 **输出 → Coding Plans** 查看流式诊断。每 30 秒及完成时记录请求耗时、首个有效输出耗时、接收字节数、思考/正文/工具参数增量次数，以及是否收到 `response.completed`。默认 `warn` 级别也可在慢请求和超时警告中查看这些指标，指标不包含响应正文。

插件默认只记录慢请求警告，不会因为耗时长而主动中断。上游流式请求失败（如 `request_timeout`）时，由 Copilot Chat 决定是否重试。排查停顿时可对比 `lastNetworkDataAt`（最后一个非空响应体数据块）、`lastSseEventAt`（最后一个成功解析的 JSON 事件或 `[DONE]`）、`lastEffectiveEventAt`（最后一次正文、思考或有效工具参数输出）与 `lastToolArgumentProgressAt`。心跳、未拼成完整事件的数据和 JSON 字符串外的空白只重置网络静默计时；字符串内的空格属于工具输入，会算作参数进展。

插件会逐个检查流式工具调用的参数。即使关闭超时，JSON 字符串外的连续空白或持续重复片段也可能触发保护。默认仅在首次生成出现异常空白、请求未取消，且尚未提交正文、工具或受保护元数据时额外请求一次，可能产生额外费用；被丢弃的响应不会提交工具，也不会叠加 HTTP 或空响应重试。重复片段不重试。将 `streamToolRecovery` 设为 `stop` 可关闭恢复。

`toolArguments` 诊断只记录脱敏工具名、已组装 JSON 状态、达到阈值的空白序列起点、参数进展时间及长度，不记录参数原文。Responses 仅从有效最终参数快照（`function_call_arguments.done`、`output_item.done` 或 `response.completed`）提交工具，单纯的增量不能执行。原生 Custom Endpoint 使用 Copilot 内部的部分工具事件，但稳定扩展 API 只有可执行的 `LanguageModelToolCallPart`，因此扩展模式不增加替代进度 UI。

`Coding Plans` 输出使用 VS Code 原生日志通道；`coding-plans.logLevel` 会同步设置该通道的原生日志等级，也可通过输出面板中的 Set Log Level 临时调整。设为 `Trace` 时，请求中的 system/user/assistant 文本会分别记录前 1000 个字符，可能包含敏感上下文；tool 内容和图片数据不会写入该预览。

提交消息生成与模型选择的结果、警告和错误统一记录在 **输出（Output）→ Coding Plans** 日志通道；生成进度显示在状态栏，并写入同一日志通道。将 `coding-plans.logLevel` 设为 `info` 可查看结果和进度，默认 `warn` 级别记录警告和错误。状态栏进度不提供通知中的取消按钮。

| 配置键 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `coding-plans.locale` | `string` | 空 | 允许空值、`zh-CN`、`en-US`；通过 system 指令指定自然语言响应和模型输出的 reasoning/thinking 语言，留空时跟随请求。 |
| `coding-plans.useNativeCustomEndpoint` | `boolean` | `false` | 实验性功能。所有供应商改用 VS Code 原生 Custom Endpoint。切换后需重载窗口，并选择单独配置的原生模型。 |
| `coding-plans.logLevel` | `string` | `warn` | 设置原生通道等级：`trace` / `debug` / `info` / `warn` / `error` / `off`；只有 `trace` 记录请求消息内容预览。 |
| `coding-plans.streamFirstTokenTimeout` | `integer` | `0` | 从发起流式请求到首个非空正文、思考或工具参数增量的最长等待秒数，含等待响应头。`0` 关闭此限制。 |
| `coding-plans.streamIdleTimeout` | `integer` | `0` | 首次有效输出后，两次有效输出之间允许的最长秒数。心跳不重置计时。`0` 关闭此限制。 |
| `coding-plans.streamTotalTimeout` | `integer` | `0` | 流式请求允许连续收不到数据的最长秒数。首次收到数据前从请求发起时算，之后从最近一次收到非空数据时算。设为 `600` 时，只要每次间隔都小于 600 秒，请求就不会因总时长被中断。`0` 关闭此限制。 |
| `coding-plans.streamWarningTimeout` | `integer` | `180` | 达到指定秒数时记录警告，120 秒后再提醒一次（默认第 180、300 秒），不打断生成。`0` 关闭两次提醒。 |
| `coding-plans.streamToolWhitespaceLimit` | `integer` | `4096` | JSON 字符串外连续空白的中止阈值。工具参数长度均以 UTF-16 单元计。 |
| `coding-plans.streamToolRepetitionLimit` | `integer` | `32768` | 未闭合参数的最小重复长度，最低 4096。 |
| `coding-plans.streamToolRepetitionDeltas` | `integer` | `64` | 检测到重复后还须继续收到的最少参数分片数。 |
| `coding-plans.streamToolLargeArgumentWarning` | `integer` | `65536` | 大参数仅告警，不中断；`0` 关闭。 |
| `coding-plans.streamToolRecovery` | `string` | `retryOnce` | `retryOnce` 允许上述一次安全空白恢复；`stop` 不重试。 |
| `coding-plans.autoRefreshModels` | `boolean` | `false` | 控制自动模型选择器同步及空查询刷新。关闭后，本地配置仍即时重建生效；远端发现使用手动更新命令。 |
| `coding-plans.maxContextWindowOverride` | `0` 或 `integer ≥ 2` | `0` | 窗口级总上下文能力覆盖，作用于所有 Coding Plans 模型。`0` 使用模型声明值；正数覆盖会约束插件预算，但无法提高上游真实容量。 |
| `coding-plans.terminalIntent.enabled` | `boolean` | `true` | 控制是否显示 Terminal Intent 面板，并采集 `run_in_terminal` 的 `explanation` 与 `goal`。 |
| `coding-plans.terminalIntent.maxEntries` | `integer` | `10` | Terminal Intent 面板在内存中保留的最近终端意图条数上限（整数 ≥ 1）。 |
| `coding-plans.vendors` | `array` | 内置供应商模板 | 供应商配置列表。 |
| `coding-plans.vendors[].name` | `string` | 必填 | 供应商唯一名称。 |
| `coding-plans.vendors[].baseUrl` | `string` | 必填 | API 基础地址。 |
| `coding-plans.vendors[].authType` | `"bearer"` / `"x-api-key"` | 随协议 | 可选，覆盖聊天及 `/models` 认证。缺省时 Anthropic 用 `x-api-key`、OpenAI 用 Bearer；显式设置仅发送所选认证头，Anthropic 始终保留 `anthropic-version`。不影响 `usageUrl` 认证。 |
| `coding-plans.vendors[].usageUrl` | `string` | 空 | 套餐 usage 接口地址，配置后状态栏显示额度百分比。 |
| `coding-plans.vendors[].defaultApiStyle` | `string` | 省略 | 可选 `chat-completions` / `responses` / `messages`。省略时新发现模型自动推断，未指定协议的静态模型使用 `chat-completions`。 |
| `coding-plans.vendors[].strictMode` | `boolean` | `true` | 统一设置该供应商所有 Responses 函数工具的 `strict`。工具需要动态键或上游不兼容时设为 `false`。不影响 Chat Completions 和 Messages。 |
| `coding-plans.vendors[].useModelsEndpoint` | `boolean` | `true`（火山模板为 `false`） | 是否从 `/models` 拉取模型列表；执行 `Coding Plans: Update Coding Plans Models List` 后会将发现到的模型写回 `models`。为 false 时，强制刷新也只使用配置模型。 |
| `coding-plans.vendors[].models[].name` | `string` | 必填 | 模型名称。 |
| `coding-plans.vendors[].models[].enabled` | `boolean` | `true` | 是否在 Manage Language Models 中显示该模型；设为 `false` 时保留配置但隐藏。 |
| `coding-plans.vendors[].models[].description` | `string` | 空 | 模型描述。 |
| `coding-plans.vendors[].models[].apiStyle` | `string` | 继承供应商 | 模型级协议风格覆盖。 |
| `coding-plans.vendors[].models[].capabilities` | `object` | `{ tools: true, vision: false }` | 模型能力声明。`thinking` 对应 models.dev 的 `reasoning`。 |
| `coding-plans.vendors[].models[].contextWindow` | `integer` | 已知能力 | 模型总上下文能力 `C`，整数 ≥ 2，与预算分离。 |
| `coding-plans.vendors[].models[].maxInputTokens` | `integer` | 已知能力 | 整数 ≥ 1；独立输入能力 `I`；可选输入上限为 `min(I, C-R)`，按已知约束计算。 |
| `coding-plans.vendors[].models[].maxOutputTokens` | `integer` | 已知能力 | 整数 ≥ 1；独立输出能力 `O`，约束实际输出预算 `R`。 |
| `coding-plans.vendors[].models[].contextBudget` | `object` | 输入 `400000` / 输出 `50000` | `inputTokens` 为默认输入预算，`outputTokens` 为实际输出预算，`presets` 为数字输入档位；均受模型能力约束。 |
| `coding-plans.vendors[].models[].limitSource` | `string` | 按来源 | `configured` 保留显式能力；`endpoint` / `models.dev` 可刷新能力，预算独立保留。 |
| `coding-plans.vendors[].models[].price.inputCost` | `number` | 空 | 输入成本元数据，单位为 credits / 1M tokens，显示在 Manage Language Models 的 Cost 列。 |
| `coding-plans.vendors[].models[].price.cacheCost` | `number` | 空 | 缓存输入成本元数据，单位为 credits / 1M tokens，显示在 Manage Language Models 的 Cost 列。 |
| `coding-plans.vendors[].models[].price.outputCost` | `number` | 空 | 输出成本元数据，单位为 credits / 1M tokens，显示在 Manage Language Models 的 Cost 列。 |
| `coding-plans.vendors[].models[].price.longContextInputCost` / `longContextCacheCost` / `longContextOutputCost` | `number` | 空 | 长上下文成本元数据，单位为 credits / 1M tokens；VS Code 支持时会在模型 hover 详情中显示。 |
| `coding-plans.vendors[].models[].streaming` | `boolean` | `true` | 设为 `false` 时发送非流式请求。流式错误不会使重试或后续请求自动改为非流式。 |
| `coding-plans.vendors[].models[].capabilities.thinking` | `boolean` | `true` | 是否展示并发送 reasoning/thinking 相关参数；设为 `false` 时不暴露对应模型行选项。 |
| `coding-plans.vendors[].models[].supportsReasoningEffort` | `string[]` | 协议默认值 | 限制模型行 `Thinking Effort` 可选项，并阻止未声明值进入请求 payload。 |
| `coding-plans.vendors[].models[].editTools` | `string[]` | `["apply-patch","multi-find-replace","find-replace","code-rewrite"]` | Copilot 风格编辑工具声明；透传到 VS Code/Copilot 的 `capabilities.editToolsHint`，用于选择编辑工具偏好。 |
| `coding-plans.vendors[].models[].reasoningEffortFormat` | `string` | 由协议推导 | Copilot 风格 reasoning effort 格式元数据：`chat-completions` / `responses`。anthropic 协议不关注此项。 |
| `coding-plans.vendors[].models[].zeroDataRetentionEnabled` | `boolean` | 空 | 声明性元数据，不代表上游真实数据保留策略。 |
| `coding-plans.commitMessage.showGenerateCommand` | `boolean` | `true` | 是否显示"生成 Commit 消息"命令。 |
| `coding-plans.commitMessage.language` | `string` | `en` | 提交消息语言：`en` / `zh-cn`。 |
| `coding-plans.commitMessage.useRecentCommitStyle` | `boolean` | `false` | 是否参考最近最多 7 条本地 commit 风格。 |
| `coding-plans.commitMessage.modelVendor` | `string` | 空 | 生成提交消息时优先使用的供应商名。 |
| `coding-plans.commitMessage.modelId` | `string` | 空 | 生成提交消息时优先使用的模型名。 |
| `coding-plans.commitMessage.options.prompt` | `string` | 内置提示词 | 覆盖生成提示词。 |
| `coding-plans.commitMessage.options.maxDiffLines` | `number` | `10000` | 读取 diff 的最大行数。 |
| `coding-plans.commitMessage.options.pipelineMode` | `string` | `single` | 生成管线：`single` / `two-stage` / `auto`。 |
| `coding-plans.commitMessage.options.maxBodyBulletCount` | `number` | `5` | 正文 bullet 最大数量。 |
| `coding-plans.commitMessage.options.subjectMaxLength` | `number` | `72` | 标题最大长度。 |
| `coding-plans.commitMessage.options.requireConventionalType` | `boolean` | `true` | 是否强制 Conventional Commits 类型。 |
| `coding-plans.commitMessage.options.warnOnValidationFailure` | `boolean` | `true` | 是否在 Output → Coding Plans 日志中记录校验告警。 |

API Key 通过「设置 API Key」写入 VS Code Secret Storage，按供应商名称关联。原生 provider 的 `configuration.apiKey` 同样写入 Secret Storage。Secret Storage 尚无记录时兼容读取当前同名供应商的旧 `apiKey`；显式清除密钥后保持清除状态。

### 上下文窗口展示

配置按职责分为两组，沿用原有字段路径：

| 分组 | 字段 | 推荐操作 |
| --- | --- | --- |
| 模型能力 | `contextWindow`、可选 `maxInputTokens`、`maxOutputTokens` | 通常由模型发现维护；服务商仅公布总容量时可省略独立输入上限 |
| 窗口覆盖 | `coding-plans.maxContextWindowOverride` | 在不改写模型发现结果或已存配置的前提下，替换当前窗口内所有 Coding Plans 模型的 `C` |
| 使用策略 | `contextBudget` | 日常调整默认输入、实际输出与可选档位，或直接使用原生 Context Size |

例如，下面是一个模型条目，省略独立输入上限后，最大可选输入为 `200000 - 16000 = 184000`：

```json
{
  "name": "example-model",
  "contextWindow": 200000,
  "maxOutputTokens": 64000,
  "contextBudget": { "inputTokens": 128000, "outputTokens": 16000 }
}
```

JSON 补全为 `contextBudget` 提供 64K 输入 / 16K 输出示例；实际默认策略保持 400000/50000。`limitSource` 由发现维护，手工固定能力时设为 `configured`。原生请求级 `contextSize` 表示选中的输入预算。

- **能力、覆盖与预算**：`contextWindow=C` 为总能力，`maxInputTokens=I` / `maxOutputTokens=O` 为独立能力。设置 `coding-plans.maxContextWindowOverride` 后，运行时以该值替换 `C`，但不会改写模型发现结果或已存配置。`contextBudget.inputTokens` 是默认输入 `P`，`outputTokens` 是实际输出 `R`；先预留 `R`，再约束 `P ≤ min(I, C-R)`。新预算默认输入 `400000`、输出 `50000`，按已知能力收缩。
- **原生 Context Size**：模型行使用数字 `schema.contextSize`（`group: tokens`）选择输入 `P`，默认值为解析后的默认输入。默认数字档位为 32k/64k/128k/256k/512k，另有默认/最大；可通过 `presets` 定制。VS Code 保存每个模型的选择。注册输入上限为 `min(I, C-R)`，输出为 `R`，隐藏 `maxContextWindowTokens=C`；原生有效分母为受 `C` 约束的 `P+R`。
- **请求与统计**：`R` 通过 `max_tokens`（Chat / Anthropic）或 `max_output_tokens`（Responses）下发。System Instructions、Tool Definitions 均属于输入。`provideTokenCount()` 提供当前文本/消息的本地估算，与响应 usage 上报分离；原生上下文分子由宿主管理。
- **状态栏**：统一 `CodingPlans` 条目展示最近完成请求的真实 usage：输入 / `P`、生成 / `R`；占用为 `prompt + max(R, completion)`，分母为 `P+R`，超限百分比保留原值。配置 `usageUrl` 后还展示套餐额度。
- **校验**：读取时先转换已知历史字段再校验；未知字段或无效值会触发路径提示。供应商级错误隔离该供应商，模型级错误仅隔离该模型，其余有效条目继续使用。配置原文保持原样，旧键可按[迁移说明](docs/configuration-migration.md)逐步整理。宿主保存的旧 Context Size 超过新上限时，本次请求按新上限收缩。
- **验收边界**：原生集成含未公开运行时字段适配，仅静态核实当前 VS Code 1.149.0 宿主支持，尚未 UI 手动验收。第三方 Copilot 包装器内部还有 8192-token 输出预留限制；原生 UI、compaction 与线上请求预算应分别观察，等价性尚待验证。

详见 [上下文窗口说明](docs/copilot-chat-context-window.md)。

## 高级功能

### 智能 Commit 消息生成

1. 按 `Ctrl+Shift+P`，输入 `Coding Plans: Generate Commit Message`
2. 插件会分析当前 Git 变更，自动生成符合规范的提交消息
3. 可选择使用的模型（默认使用当前配置的供应商）

### 多工作区独立配置

供应商配置可按工作区/文件夹保存；API Key 推荐按供应商名保存在 VS Code Secret Storage（本地）。

## 📊 GitHub Pages 看板

<div align="center">

### [🚀 在线访问看板 →](https://jqknono.github.io/coding-plans-for-copilot/)

[![看板预览](https://raw.githubusercontent.com/jqknono/coding-plans-for-copilot/main/preview.png)](https://jqknono.github.io/coding-plans-for-copilot/)

**每日自动更新** · 多维度筛选 · URL 状态同步 · 响应式设计

</div>

编码套餐看板是一个部署在 GitHub Pages 上的实时数据面板，聚合了国内主流 AI 编码套餐的月费与权益信息，以及 OpenRouter 供应商的性能指标。数据通过定时任务每日自动抓取，无需手动维护。

### 看板总览

| 标签页 | 内容 | 数据源 | 更新频率 |
| --- | --- | --- | --- |
| 📦 **大陆套餐** | 人民币月费套餐（智谱、Kimi、火山引擎等 20+ 供应商） | 供应商官网抓取 | 每日 10:00 |
| 🌍 **海外套餐** | 美元计价套餐（Cerebras、Synthetic 等） | OpenRouter API + 官网 | 每日 16:00 |
| 📊 **Provider 指标** | 可用率、延迟（p50/p90/p99）、吞吐（RPS） | OpenRouter API | 每日 16:00 |

### 功能特性

| 特性 | 说明 |
| --- | --- |
| **三标签视图** | 大陆套餐、海外套餐、OpenRouter 性能指标独立切换，互不干扰 |
| **自动抓取** | 每日定时抓取供应商定价与性能指标，数据实时可靠 |
| **多维筛选** | 支持按模型厂商、模型名称、供应商、缓存优惠等维度交叉筛选 |
| **实时指标** | 展示最近 30 分钟供应商可用率、延迟分位（p50/p90/p99）、每秒请求数（RPS） |
| **失败追踪** | 抓取失败项单独展示在折叠区，便于排查问题 |
| **URL 状态同步** | 筛选条件自动同步到 URL `hash`，支持分享链接和浏览器回退 |
| **响应式设计** | 完美适配桌面端和移动端浏览 |
| **零后端** | 纯静态页面 + JSON 数据文件，部署简单，访问快速 |

### 数据流水线

```mermaid
graph TB
    subgraph 定时任务["⏰ 定时任务 (GitHub Actions)"]
        direction LR
        T1["pricing:fetch"]
        T2["metrics:fetch"]
        T3["openrouter:plans:fetch"]
    end

    subgraph 数据文件["📁 assets/"]
        D1["provider-pricing.json"]
        D2["openrouter-provider-metrics.json"]
        D3["openrouter-provider-plans.json"]
    end

    subgraph 看板["🌐 GitHub Pages 看板"]
        P1["📦 大陆套餐"]
        P2["🌍 海外套餐"]
        P3["📊 Provider 指标"]
    end

    T1 --> D1
    T2 --> D2
    T3 --> D3
    D1 --> P1
    D2 --> P3
    D3 --> P2
```

### 标签页详情

#### 📦 大陆套餐

- **覆盖范围**：智谱、Kimi、讯飞、火山引擎、MiniMax、百度千帆、腾讯云、京东云、快手 KAT、X-AIO、Compshare、阿里云、Infini、小米 MiMo、摩尔线程、联通云、国家超算互联网等 20+ 供应商
- **计价方式**：人民币（CNY）
- **筛选规则**：仅展示标准月费套餐（不含年费、季费与首月特惠价）
- **展示内容**：套餐名称、价格、包含额度、有效期、购买链接
- **异常处理**：抓取失败项在底部折叠区展示

#### 🌍 海外套餐

- **覆盖范围**：Cerebras Code、Synthetic、Kilo Pass 等 OpenRouter 供应商
- **计价方式**：美元（USD）
- **数据来源**：OpenRouter API + 供应商官网 Playwright 抓取
- **展示内容**：套餐名称、价格、包含额度、OpenRouter 链接、官方定价页
- **异常处理**：访问受限或解析失败项放入 `Pending` 折叠区

#### 📊 Provider 性能指标

- **可用率**：供应商最近 30 分钟的成功请求比例
- **延迟指标**：
  - **p50**：中位延迟（50% 请求不超过该值）
  - **p90**：90 分位延迟
  - **p99**：尾部延迟（最慢 1% 请求）
- **吞吐指标**：每秒处理的请求数（RPS）
- **数据安全**：性能指标临时全空时会重试；持续无效或无权限的响应不会覆盖最近一次有效指标文件。
- **筛选维度**：
  - 按模型厂商（DeepSeek、Qwen、MoonshotAI、ByteDance 等）
  - 按模型名称（deepseek-chat、qwen-max 等）
  - 按供应商（Cerebras、Kilo 等）
  - 按缓存优惠（有/无 prompt cache 折扣）

### 本地运行

```bash
# 安装依赖
npm install

# 抓取最新数据（按顺序执行）
npm run pricing:fetch          # 抓取大陆供应商定价
npm run metrics:fetch          # 抓取 OpenRouter 性能指标
npm run openrouter:plans:fetch # 抓取海外供应商套餐

# 启动本地预览服务
npm run serve:page
# 访问 http://127.0.0.1:4173

# 运行扩展测试
npm test
# 或只运行 VS Code Desktop 冒烟测试（首次会下载测试版 VS Code）
npm run test:desktop
```

两组桌面测试通过后，npm 会自动清理 `.vscode-test/` 下的旧版 VS Code，每个平台保留最新的完整稳定版，跳过运行中的实例。用 `npm run clean:vscode-test -- --dry-run` 预览，或用 `npm run clean:vscode-test` 手动清理。

### 数据文件结构

`pricing:fetch` 最多并发抓取 3 家供应商，每家从开始执行起限时 120 秒。渲染套餐页在导航提交后等待所需内容，默认导航超时为 30 秒；供应商可显式指定其他导航时限。任务超时会中止请求并关闭浏览器。

看板使用以下核心数据文件（位于 `assets/` 目录）：

```json
// provider-pricing.json — 大陆供应商月费套餐
{
  "generatedAt": "2026-05-06T12:00:00+08:00",
  "providers": [
    {
      "provider": "zhipu-ai",
      "sourceUrls": ["https://bigmodel.cn/glm-coding"],
      "plans": [
        { "name": "GLM Coding 套餐", "price": 199, "currency": "¥", ... }
      ]
    }
  ],
  "failures": []
}
```

```json
// openrouter-provider-metrics.json — 供应商性能指标
{
  "generatedAt(Beijing)": "2026-05-06 12:00:00",
  "captureWindow": "30 minutes",
  "models": [
    {
      "id": "deepseek/deepseek-chat",
      "organization": "deepseek",
      "providers": [
        { "provider_name": "Cerebras", "uptime": 99.9, "latency_p50": 120, ... }
      ]
    }
  ]
}
```

```json
// openrouter-provider-plans.json — 海外供应商套餐
{
  "providers": [ ... ],
  "pending": [ ... ],
  "summary": { "total": 12, "withPricing": 10 },
  "generatedAt(Beijing)": "2026-05-06 16:00:00"
}
```

---

## 开发

详细的开发文档请查看 [DEV.md](DEV.md)，测试分层与命令说明见 [docs/testing.md](docs/testing.md)。

`npm run package:vsix` 在本地构建并校验 VSIX，不改动 `out/`，也不会发布。默认输出到项目根目录，追加 `-- --out <路径>` 可指定其他文件或已有目录。

市场发布工作流使用 OIDC 可信发布，与创建标签分开执行。发布失败后可选择 **Re-run failed jobs** 重试，也可在默认分支手动运行 **Publish Marketplace**，将 `tag` 留空即可发布 GitHub Latest 正式 Release 中的 VSIX，也可填写已有 Release 的 `tag` 指定版本。发布前会确认 Release 已发布且对应版本的非空 VSIX 已上传，缺少安装包时会明确报错。详见[发布与重试说明](DEV.md#release-notes-assembly)。

---

## 问题反馈

- **功能建议**：提交 [Issue](https://github.com/jqknono/coding-plans-for-copilot/issues)
- **使用问题**：在 Issue 中附上错误日志和 `settings.json` 相关配置片段（隐去敏感信息）
- **厂商接入**：欢迎提交 Pull Request

---

## 许可证

MIT License

---

## 贡献指南

1. Fork 本仓库
2. 创建特性分支 (`git checkout -b feature/AmazingFeature`)
3. 提交变更 (`git commit -m 'Add some AmazingFeature'`)
4. 推送到分支 (`git push origin feature/AmazingFeature`)
5. 提交 Pull Request
