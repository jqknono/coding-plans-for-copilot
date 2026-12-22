# 配置兼容与迁移 / Configuration compatibility and migration

历史配置在读取入口转换为当前结构后参与校验，升级后可继续使用下表列出的旧字段。读取保持用户、工作区和文件夹设置原文；同一作用域中显式当前字段优先，提交消息选项按用户 → 工作区 → 文件夹顺序合并。已识别的旧字段不会导致供应商或模型被隔离，转换后仍无效的值或未知字段继续提示路径并隔离相关条目。

Known historical fields are converted at the read boundary before validation, preserving stored settings. Explicit current fields win within the same scope; commit options follow user, workspace, then folder precedence. Unknown fields and invalid converted values retain normal isolation and field-path diagnostics.

## 兼容范围 / Supported mappings

| 历史字段 | 读取行为 |
| --- | --- |
| 供应商 `apiType`、模型 `apiType` | 分别作为 `defaultApiStyle`、`apiStyle` 的缺省来源。 |
| `chat` / `openai-chat`、`openai-responses`、`anthropic` | 转为 `chat-completions`、`responses`、`messages`；端点与认证语义保持原配置。 |
| 省略 `useModelsEndpoint` | 延续历史默认值 `true`。 |
| 模型 `contextSize=T` | 缺省总容量使用 `contextWindow=T`，补齐历史 80/20 输入输出上限和预算，实际输出默认最多 50000；已有当前字段和预算优先。 |
| 模型顶层 `toolCalling` / `vision` / `thinking` | 转为 `capabilities.tools` / `vision` / `thinking`；支持历史 boolean、数值及对应字符串。显式当前 `false` 保持生效。 |
| `limitSource: "legacy"` | 转为 `configured`，保持手动能力。 |
| `vendors[].apiKey` | Secret Storage 尚无记录时，读取当前生效的同名供应商旧密钥；保持供应商及作用域隔离。 |
| `commitMessage.prompt`、`maxDiffLines`、`pipelineMode`、`summaryTriggerLines`、`summaryChunkLines`、`summaryMaxChunks`、`subjectMaxLength`、`requireConventionalType`、`warnOnValidationFailure` | 在对应作用域作为 `commitMessage.options` 中同名字段的缺省来源。 |
| `commitMessage.options.recentStyleMaxTotalLength` | 作为 `llmMaxPromptLength` 的缺省来源。 |

## 行为变化与整理 / Behavior changes and cleanup

- 供应商旧开关 `vendors[].enableExtraRequestWrapping` 已停用。读取时忽略该字段，原始设置保持不变，无需替换。
- 旧采样字段 `defaultTemperature` / `defaultTopP` / `temperature` / `topP` 可保留在原始设置中，当前请求由上游使用默认采样策略。
- 旧根键 `overrideContextWindow` / `overrideMaxOutputTokens` 可保留但已停用。复制到 `chatLanguageModels.json` 使用当前模型预算；请通过 `contextBudget` 调整。它们与新窗口能力覆盖 `maxContextWindowOverride` 含义不同，分别配置。
- 首次识别历史配置时显示兼容提示。编辑器 schema 与补全继续推荐当前字段，旧字段可能仍显示 schema 提示；按上表逐步整理即可。
- 通过 **Manage Coding Plans Configuration → Set API Key** 保存新密钥到 Secret Storage 后，新密钥优先；显式清除密钥也会持续生效。可随后手动删除 settings 中的旧密钥。旧版按相同 URL 跨供应商或跨作用域复用明文密钥的行为，改为每个供应商显式配置。
- 模型发现写回及修改模型协议属于显式更新操作，更新的模型使用当前结构，兼容读取出的手工预算与能力继续保留。读取和本地刷新保持原始设置。
- 未设置 `maxContextWindowOverride` 或设置为 `0` 时沿用模型声明；收缩能力后，宿主已保存的数字 Context Size 在本次请求中收缩至新输入上限，保存值保持原样，恢复容量后可继续使用原选择。

The retired `vendors[].enableExtraRequestWrapping` flag, sampling fields and old export overrides are accepted but inactive. Use model budgets for export sizing and the separate window override for advertised capacity. Secret Storage takes precedence over same-vendor legacy credentials; clearing a key explicitly remains effective. Settings schema completion targets the current format. Explicit model updates may save canonical model fields; reads never rewrite settings.

建议先备份各作用域设置，再按表整理字段并核对模型选择器。需要远端模型同步时运行 **Update Coding Plans Models List**。密钥备份请妥善保护。

## 上下文选择 / Context sizing

- `contextWindow=C`：整数 ≥ 2；`maxInputTokens=I`、`maxOutputTokens=O`：整数 ≥ 1。
- `contextBudget.inputTokens=P`、`outputTokens=R` 及 `presets` 成员：整数 ≥ 1。先约束输出，再按已知能力约束输入，满足 `P+R ≤ C`。
- 默认预算为输入 400000、输出 50000，并按已知能力收缩。历史 `contextSize` 会补齐原有预算；其它配置可显式设置预算。
- 对旧 `contextSize=T`，兼容读取参考原行为：`O=floor(T×0.2)`、`I=T-O`、`P=I`、`R=min(O,50000)`，总能力设为 `T`。各值应满足当前整数下限，并优先采用服务商公布的真实能力。

For an old total window of 160000, the following current configuration explicitly preserves the former 80/20 budget. Verify actual provider limits before adopting it:

```json
{
  "coding-plans.vendors": [
    {
      "name": "my-vendor",
      "baseUrl": "https://api.example.com/v1",
      "defaultApiStyle": "chat-completions",
      "useModelsEndpoint": false,
      "models": [
        {
          "name": "my-model",
          "apiStyle": "chat-completions",
          "capabilities": { "tools": true, "vision": false, "thinking": true },
          "contextWindow": 160000,
          "maxInputTokens": 128000,
          "maxOutputTokens": 32000,
          "limitSource": "configured",
          "contextBudget": { "inputTokens": 128000, "outputTokens": 32000 }
        }
      ]
    }
  ]
}
```

## 保留的原生字段 / Native contracts retained

- 原生 provider `configuration.apiKey`：继续作为 Secret Storage 的密钥输入入口。
- 原生请求 `contextSize`：继续表示本次选择的输入预算 `P`。
- 复制到 `chatLanguageModels.json` 的 `apiType`：继续使用原生导出字段，值为 `chat-completions` / `responses` / `messages`。

These native fields remain supported in their own APIs. Compatibility aliases apply to extension settings independently of native provider configuration, request options, or exported model JSON.

The editor schema describes current fields; runtime validation additionally accepts the historical mappings above. Valid capability, price, streaming, authentication, discovery, reasoning-effort and edit-tool metadata remain available. Refer to the README configuration table and manifest for the complete current schema.
