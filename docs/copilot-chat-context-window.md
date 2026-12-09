# Copilot Chat 上下文窗口与请求预算

更新时间：2026-12-09

## 能力、预算与选择

| 层级 | 字段 | 当前语义 |
| --- | --- | --- |
| 模型能力 | `contextWindow=C` | 输入与输出共享的总能力 |
| 模型能力 | `maxInputTokens=I` / `maxOutputTokens=O` | 独立输入、输出能力；与预算分离 |
| 能力来源 | `limitSource` | `configured` 保留显式能力；`endpoint` / `models.dev` 可随发现刷新，保留预算 |
| 默认策略 | `contextBudget.inputTokens` / `outputTokens` | 默认输入 `P` / 实际输出 `R`；初始为 400000 / 50000，受已知能力约束 |
| 输入档位 | `contextBudget.presets` | 数字输入档位，默认 32000/64000/128000/256000/512000，另有默认/最大 |
| 宿主选择 | 请求级 `contextSize` | VS Code 按模型保存所选输入 `P`，与旧配置字段 `models[].contextSize` 分离 |

先按输出能力与总容量确定 `R`，再确定 `P ≤ min(I,C-R)`。能力字段保留来源值，用户选小预算后能力仍可用于选择更大档位。未知能力仅采用已知约束。

原生模型信息注册 `maxInputTokens=min(I,C-R)` 作为可选输入上限、`maxOutputTokens=R`，并通过隐藏字段 `maxContextWindowTokens=C` 适配总能力。`schema.contextSize` 为 `type: number`、`group: tokens`，默认值为解析后的默认输入 `P`。UI 有效窗口为受 `C` 约束的 `P+R`。

`R` 是线上请求的输出预算：OpenAI Chat / Anthropic 发送 `max_tokens`，OpenAI Responses 发送 `max_output_tokens`。

## 原生 Context Window 与状态栏

- 原生 `Context Window X / Y` 中，`Y` 按所选输入预算加输出预留计算，并受总能力约束；`X` 由 VS Code / Copilot 拼装当前上下文并统计。
- System Instructions、Tool Definitions、会话历史、文件与检索内容、工具结果等均属于输入上下文。
- `provideTokenCount()` 当前委托模型对本次文本或消息做本地估算；其职责是 token 计数，而非上游 response usage 上报。估算接口与最近完成请求的真实 usage 分开维护。
- 公开 `LanguageModelChatProvider` / 响应 progress API 尚无将上游真实 usage 分类明细写回原生控件的契约。原生分子仍由宿主管理，扩展状态栏单独展示真实请求统计。

统一 `CodingPlans` 状态栏使用**最近完成请求**的预算快照和上游 usage：

| 项目 | 计算方式 |
| --- | --- |
| 输入 | `promptTokens / P` |
| 生成 | `completionTokens / R` |
| 占用 | `promptTokens + max(R,completionTokens)` |
| 有效分母 | `P+R` |
| 占用比例 | `占用 / (P+R)`，保留超过 100% 的结果 |

输出预留与已生成内容取较大值，避免重复相加；超限数值保留真实结果。上游缺少 usage 时显示缺失状态，本地估算仅服务计数接口。配置 `usageUrl` 后还会显示套餐额度。

## 当前配置契约

- “模型能力”使用 `contextWindow`、可选独立输入 `maxInputTokens`、输出 `maxOutputTokens`；“使用策略”使用 `contextBudget` 或原生选择器。总容量为整数 ≥ 2，独立能力及预算为整数 ≥ 1。
- 窗口级 `coding-plans.maxContextWindowOverride` 接受 `0` 或至少为 `2` 的整数。`0` 使用模型声明值；正数在运行时替换所有 Coding Plans 模型的总容量 `C`，同步约束注册给宿主的输入/输出预算。模型发现结果和 `coding-plans.vendors` 原文保持不变，该声明不能提高上游模型的真实容量。
- `limitSource` 允许 `configured`、`endpoint`、`models.dev`。手工固定能力时使用 `configured`；发现来源可刷新能力并保留预算。补全隐藏此元数据，`contextBudget` 提供 64K/16K 示例，运行时默认策略为 400000/50000。
- 配置读取先转换已知历史字段再校验，原文保持原样。未知字段或无效值会弹窗提示字段路径；供应商级错误隔离供应商，模型级错误仅隔离该模型，其余有效项继续使用。
- 旧协议、能力别名、`contextSize` 与提交选项在读取边界兼容，当前字段优先；详见[配置兼容与迁移](configuration-migration.md)。宿主保存的 Context Size 超过新的输入上限时，本次请求按上限收缩，原始选择保持原样。
- 复制到 `chatLanguageModels.json` 时导出默认 `P+R` / `R`，保留原生 `apiType`。原生 provider `configuration.apiKey` 写入 Secret Storage，原生请求 `contextSize` 继续表示所选输入预算。
- 即使 `autoRefreshModels: false`，保存 settings/API Key 后本地模型仍即时重建；远端发现及模型列表写回由手动更新命令执行，与纯校验路径分开。

## 三条配置路径

### Custom Endpoint 官方配置

VS Code 内置 Custom Endpoint 通过 `chatLanguageModels.json` 提供官方配置路径。通用模型字段使用 `maxInputTokens` 与 `maxOutputTokens` 定义窗口；Custom Endpoint 还支持可选的 `contextWindow` 总容量，并可在省略 `maxInputTokens` 时按 `contextWindow - maxOutputTokens` 推导输入能力。这些字段配置固定能力，不会为 Agent Host BYOK 模型生成任意数字档位选择器。

参考：[VS Code Model configuration reference](https://code.visualstudio.com/docs/copilot/customization/model-providers#_model-configuration-reference)。

### 扩展 proposed API

Coding Plans 通过 `LanguageModelChatInformation` 的 proposed `maxContextWindowTokens` 与 `configurationSchema` 适配宿主：`contextSize` 使用数字枚举和 `group: "tokens"`，常规模型卡据此显示 Context Size 选择器。稳定公开接口当前正式声明 `maxInputTokens` / `maxOutputTokens`；总窗口与模型配置 schema 仍以当前宿主 proposed 契约为准。

`coding-plans.maxContextWindowOverride` 在此边界覆盖 `maxContextWindowTokens=C`，并在模型构造阶段重新解析输入/输出预算。未设置时继续使用模型配置或发现得到的能力。

### Agent Host 固定能力

VS Code 1.149.0 的 Agent Host BYOK 桥接只转发固定的 `maxContextWindowTokens`、`maxPromptTokens`、`maxOutputTokens` 等能力，并仅从扩展 schema 提取推理强度。扩展的 `contextSize` 枚举不会进入 Agent Host 重建的模型 schema，因此该界面显示只读 **Max context**。

设置 `coding-plans.maxContextWindowOverride` 可以改变这个固定值并约束插件预算，但不能把只读行转换成 Context Size 选择器。选择器需要 VS Code Agent Host 上游继续转发上下文 schema，并让选择同时参与宿主压缩预算和 BYOK 请求。

## 宿主适配与验收边界

最低宿主为 VS Code `1.142.0`，类型依赖保留 `@types/vscode ^1.120.0`。原生集成含未公开运行时字段适配，其稳定性以当前宿主实现为依据。

2026-12-05 静态核实当前稳定宿主 `1.149.0`（提交 `fd90a6deb021003d28f232fd2199a70348aa3d28`）：

- Workbench 支持数字 `contextSize`、模型配置默认值和 `tokens` 分组；总窗口逻辑支持 `min(maxContextWindowTokens, P+R)`。
- Extension Host 的模型信息桥接保留 `maxContextWindowTokens` 与 `configurationSchema`。
- Agent Host BYOK 桥接继续只提取固定上下文能力与 `reasoningEffort` schema；重建的 BYOK 模型 schema 不含 `contextSize`。
- 内置 Custom Endpoint 将显式 `contextWindow` 作为总容量；省略时使用 `maxInputTokens + maxOutputTokens`，并将输入输出限制收敛到该总容量内。
- 随宿主打包的 Copilot 包含原生 Context Size schema；第三方语言模型包装器的 `maxOutputTokens` getter 固定为 `8192`，形成内部输出预留限制。

**以上仅为静态核实，尚未 UI 手动验收。** 原生 UI 分母、Copilot compaction 预算和实际请求输出 `R` 应分别观察，等价性尚待验证。

## 参考与后续

- [Chat API 调查与待验收项](../todo/vscode-chat-api-follow-up.md)
- [VS Code：Choose and configure language models](https://code.visualstudio.com/docs/copilot/customization/language-models)
- [VS Code：Model providers and Custom Endpoint](https://code.visualstudio.com/docs/copilot/customization/model-providers)
- [Language Model Chat Provider API](https://code.visualstudio.com/api/extension-guides/ai/language-model-chat-provider)
- [本仓库适配器](../src/providers/lmChatProviderAdapter.ts)、[预算解析](../src/providers/contextBudget.ts)
