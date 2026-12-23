# 测试说明

## 测试分层

| 测试层 | 命令 | 入口 | 说明 |
| --- | --- | --- | --- |
| 单元/契约回归 | `npm run test:unit` | `src/test/runTest.ts` | 继续复用现有 `vscode` mock，覆盖配置归一化、协议适配与命令逻辑回归。 |
| Desktop 集成冒烟 | `npm run test:desktop` | `.vscode-test.js` + `src/test/suite/**/*.test.ts` | 通过 `@vscode/test-cli` 调度 `@vscode/test-electron`，首次运行会下载 Stable VS Code 到 `.vscode-test/` 并启动隔离测试实例。 |
| Web/VSIX 打包契约 | `npm run test:vsix` | `tests/scripts/vsix-package-files.test.js` | 无需先编译。在隔离目录用一次 VSCE 清单验证 8 个白名单文件及哨兵排除，检查双入口外部依赖、路径参数与失败清理。 |
| 扩展完整测试 | `npm test` | `test:unit` + `test:desktop` | 先跑纯代码回归，再跑真实 VS Code Desktop 冒烟。 |
| 页面冒烟 | `npm run test:pages` | `tests/pages/github-pages.spec.ts` | 验证价格看板本地预览页可用性。 |

## 执行流程

```mermaid
flowchart LR
    A[npm test] --> B[pretest: compile + lint]
    B --> C[test:unit]
    C --> D[test:desktop]
    D --> E[@vscode/test-cli 读取 .vscode-test.js]
    E --> F[@vscode/test-electron 下载并启动 VS Code Desktop]
    F --> G[Mocha 执行 out/test/suite/**/*.test.js]
```

## 说明

### 双模式激活与原生接入

`npm run test:desktop` 分别运行 `desktop` 和 `desktop-native`。两个 VS Code 进程使用不同的临时用户目录，启动前写好空厂商列表和测试开关，不改开发者的设置。前者验证默认 Provider 的分组与命令；后者验证原生引导、管理与刷新可用，插件的提交和终端命令未注册。无需 Copilot 账号或真实密钥。

`src/test/operatingMode.test.ts` 用真实 `activate`、模拟时钟和模拟 GET 端点检查注册次数、密钥访问、手动发现、过期写回、剪贴板、套餐目标切换、提示撤销及切回默认模式。仅检查 `selectChatModels` 为空不能证明未注册，因为默认模式本身也隐藏未分组的模型。

真实 Chat 另行手工验收：

1. 在隔离 Profile 中确认组织允许 Custom Endpoint。记录开关原值（应用级设置会影响其他窗口）；选择“稍后”确认旧模式仍可用，再重载测试窗口。关闭欢迎通知后重载应再次提示；选择“不再提示”后仍可从命令面板或“管理编码套餐配置”首项打开引导。
2. 分别复用一个已有原生组、通过 **Add Models → Custom Endpoint** 用测试密钥建立一个新组。批量复制后选择 **Open Language Models (JSON)**，确认打开当前 Profile 的 `chatLanguageModels.json`，未自动写入。手动合并时保留密钥引用，确认实际 URL、模型 ID、认证和预算。
3. 使用受控端点在新 Chat 中验证流式、停止、工具调用与下一轮结果回传。通过脱敏请求记录区分宿主的聊天 POST 与插件手动发现、套餐查询的 GET；插件日志无法诊断原生 SSE。独立核实本地、Remote SSH 的网络可达性，不将 Agent Host 直连等同于普通 Chat。
4. 切换或停止套餐查询，确认旧厂商响应不覆盖新值且无 `Ctx`。清除测试用插件密钥不应影响原生 Chat。还原开关并重载，验证提交命令、终端视图恢复，原生组未被删除。

### 原生模型配置集成验证

`src/test/runTest.ts` 的正向集成场景从真实 provider 注册的 schema 读取 `reasoningEffort` 和 `contextSize`，模拟宿主传入 `modelConfiguration`，通过真实 adapter/provider 检查：

- 三种协议均声明统一的推理强度字段，并按模型支持的档位显示。
- 连续切换选择后，Chat 的 `reasoning_effort`、Responses 的 `reasoning.effort`、Anthropic 的 `output_config.effort` / thinking budget 使用本次值。
- 原生推理强度优先于调用方别名默认值；原生 Context 选择同步到本轮上下文预算，用量展示包含预留输出。
- 调用方传入的配置对象保持原值。

这些测试验证插件侧注册和请求链路。VS Code 1.146.0 的 harness BYOK 桥接仅提取推理档位与固定上下文上限；`contextSize` 原生菜单的 harness 展示仍依赖宿主支持，测试结果与 UI 验收分别记录。

### 工具参数流保护

`src/test/toolArgumentStream.test.ts` 在 `npm run test:unit` 中运行。覆盖三协议跨帧空白、重复片段、长代码与转义、交错调用、别名合并和最终参数修正。模拟 SSE 验证异常请求释放 reader、不提交工具，纯思考后可受控重试一次；已有正文、非空白循环、取消或 `stop` 策略不重试，恢复遇到空响应或 HTTP 错误不叠加重试。检查最终参数确认和诊断脱敏。`src/test/runTest.ts` 用模拟时钟区分网络数据、JSON 字符串内空格和外部空白填充。

### 思考内容显示集成验证

`src/test/runTest.ts` 中的 provider 级正向集成场景覆盖：

- Responses 的 `response.reasoning_summary_text.delta` 按分片输出思考摘要，保留词间空格；`done`、`output_item.done` 和 `completed` 保持已输出摘要仅出现一次。
- Responses 仅在完成事件携带摘要时，通过完成响应补齐思考内容。
- Anthropic 流式和非流式的纯元数据 thinking 使用内部 `LanguageModelDataPart` 传递，正文正常输出；宿主回传这些部件时，下一轮请求恢复 redacted thinking 与 signature。

这些场景模拟上游响应与宿主消息回传。真实 Copilot Chat 的内部数据部件保留行为、子代理卡片显示与运行状态仍通过手动 UI 验收确认。

| 事项 | 说明 |
| --- | --- |
| 首次下载 | `npm run test:desktop` 首次会下载 Stable VS Code，缓存目录默认为仓库下 `.vscode-test/`。 |
| 缓存清理 | 两组桌面测试通过后，`posttest:desktop` 会按平台保留最新的完整稳定版，跳过运行中的实例、未完成的下载和用户数据。用 `npm run clean:vscode-test -- --dry-run` 预览，或用 `npm run clean:vscode-test` 手动清理。 |
| 调试入口 | 使用 VS Code `Run Extension Tests` 启动配置，读取 `.vscode-test.js`。 |
| Web 调试 | 使用 VS Code `Run Web Extension` 启动浏览器扩展宿主；该配置会加载 `out/extension.web.js`。 |
| 打包影响 | `npm run package:vsix` 和 `package:vsix:pre` 只在临时目录构建 Node/Web 入口，不扫描测试缓存，也不清空开发用的 `out/test/`。Web 仅允许外部依赖 `vscode`，Node 还允许内置模块。 |

### 历史配置升级集成验证

复用单元/契约 runner 的真实 ConfigStore、provider 与 adapter，检查历史协议、能力字段、80/20 预算和同名供应商密钥贯通三种协议的成功请求；验证 Secret Storage 优先、显式清除密钥、模型显式写回保留预算，以及缩小窗口后沿用宿主保存的 Context Size。提交选项覆盖用户、工作区、文件夹合并及当前字段优先，并连接真实提示词构建。所有新增场景均为正向集成，网络响应使用本地模拟。
