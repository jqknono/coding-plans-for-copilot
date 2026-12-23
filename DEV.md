# Development Guide

## Quick Commands

```bash
# Install dependencies
npm install

# Compile
npm run compile

# Verify the Web bundle and VSIX allowlist
npm run test:vsix

# Lint
npm run lint

# Full extension tests (unit + VS Code Desktop)
npm test

# Run only the VS Code Desktop smoke tests
npm run test:desktop

# GitHub Pages smoke test
npm run test:pages

# Package the release build
npm run package:vsix

# Package the pre-release build
npm run package:vsix:pre
```

## Extension Tests

| Command | Description |
| --- | --- |
| `npm run test:unit` | Runs the pure code regression tests in `src/test/runTest.ts`. |
| `npm run test:desktop` | Runs `desktop` then `desktop-native` via `@vscode/test-cli` / `@vscode/test-electron`. Stable VS Code is cached in `.vscode-test/`; each cold start uses a fresh temporary user-data directory. |
| `Run Web Extension` | VS Code debug entry that launches the browser extension host using `out/extension.web.js`. |
| `npm test` | Runs `test:unit` first, then `test:desktop`. |
| `Run Extension Tests` | VS Code debug entry; reads `.vscode-test.js` in the repository root. |

The npm `posttest:desktop` hook runs after both suites pass. It keeps the newest complete stable download per platform in `.vscode-test/` and skips running instances, incomplete downloads, user data, extensions and Web caches. Cleanup errors are warnings in the hook. Run `npm run clean:vscode-test -- --dry-run` to preview or `npm run clean:vscode-test` to clean manually and report failures via the exit code.

More test layers and execution chains: see [docs/testing.md](docs/testing.md).

## Packaging and Publishing

`npm run compile` builds both extension hosts and tests into `out/`. `npm run package` produces only `out/extension.node.js` and `out/extension.web.js` there. Use `npm run compile` again before running standalone unit or desktop tests after a production build.

Use the npm VSIX commands below rather than invoking `vsce` in the checkout. `scripts/package-vsix.js` builds both production entries once in a fresh system temporary directory, copies the allowlisted resources and `.vscodeignore`, and removes `vscode:prepublish` only from the temporary manifest. This keeps test installations, development output and unrelated files out of VSCE's directory walk. Temporary files are removed on success and failure.

`npm run test:vsix` works without a prior compile. It exercises the same validation as packaging: one dependency-free VSCE listing with unlisted files present, an exact eight-file allowlist, and checks for unbundled imports. Only `vscode` is allowed on the Web; Node also allows built-ins. VSCE packaging and local Marketplace publishing use `--no-dependencies` because esbuild bundles third-party modules. VSCE's normal manifest, license and secret checks still run. Update the staged resources, `.vscodeignore` and the independent test expectation together when adding a runtime file.

In VS Code for the Web, configured upstream endpoints must support CORS. Commit-message generation can use a host-provided SCM/Git API, but recent-commit style sampling remains a desktop-only enhancement because it runs `git log` locally.

```bash
npm run package:vsix
```

Package a pre-release build:

```bash
npm run package:vsix:pre
```

Both commands default to `<name>-<version>.vsix` in the project root. Use `npm run package:vsix -- --out ./custom.vsix` for another path or `npm run package:vsix -- -h` for help. Set the version in the repository before packaging; the staging directory is disposable. Neither VSIX command publishes anything.

Marketplace publishing is manual. Use the **Publish Marketplace** workflow described below for an existing Release VSIX.

Pre-release channel conventions:

- This project uses the same extension `Pre-Release` channel on the VS Code Marketplace; no separate extension ID.
- Only after at least one pre-release version already exists on the Marketplace can users switch between `Switch to Pre-Release Version` / `Switch to Release Version` from the gear menu on the extension details page.
- If that entry is missing from the details page, no switchable pre-release package exists on the marketplace yet; this is usually not a manifest issue but a missing one-time `publish --pre-release`.
- Pre-release and release must use different version numbers; the recommended convention is "odd minor for pre-release, even minor for release", e.g. `0.7.x` is the preview channel and `0.8.x` is the release channel.

## Release Notes Assembly

`create-version-tag.yml` builds the VSIX and creates a GitHub Release when the package version changes and the tag is new. It does not publish to the Marketplace. Release notes come from GitHub's `generate-notes` API and are passed to `gh release create --notes-file` after local composition.

In [Marketplace publisher management](https://marketplace.visualstudio.com/manage), select `techfetch-dev`, open **Trusted Publishing**, and create a policy with repository owner `jqknono`, repository `coding-plans-for-copilot`, workflow `publish-marketplace.yml`, and an empty environment. The publishing job uses OIDC; no `VSCE_PAT` secret is needed.

After a publishing failure, use **Re-run failed jobs** to retry just the publishing job. Run **Publish Marketplace** via **Run workflow** on the default branch with `tag` empty for the latest stable release or enter a specific tag, for example `v0.20.5`. The workflow publishes the existing `coding-plans-for-copilot-<version>.vsix` asset with pinned `@vscode/vsce@4.1.1`; the package determines the release/pre-release channel. It validates the package identity and version and treats an already-published version as success with `--skip-duplicate`. Other publishing errors fail the job so it can be retried.

Before starting the publishing job, the workflow verifies that the target GitHub Release is published and contains the exact versioned VSIX asset in the uploaded state with a nonzero size. If the selected Release lacks this asset, the workflow stops with a clear error so it can be completed and retried; it keeps the selected version instead of falling back to an older Release. If an earlier run stopped after pushing the tag but before uploading the package, first build from that tag and restore its Release/VSIX, then run **Publish Marketplace**. The standalone publishing workflow uses the existing asset without rebuilding or changing the tag or Release notes.

The previous tag is the nearest reachable `v[0-9]*` tag before the target commit. The same tag bounds both generated notes and the migration-document diff. With no previous version tag, the empty Git tree is the comparison base and GitHub receives the target tag alone. The workflow appends the target tag's `docs/configuration-migration.md` only when that file appears in the tag diff and exists at the target. Later releases with an unchanged document receive generated notes alone; deliberate edits to that document trigger an updated migration appendix.

`docs/releases/next.md` is an editorial draft, with no automatic inclusion in releases. Choose a version separately when preparing publication. Keep ongoing changes in Git tags/releases rather than a maintained changelog.

## Commit Message Advanced Configuration

Configurable in VS Code `settings.json`:

```json
{
  "coding-plans.commitMessage.options": {
    "prompt": "FORMAT REQUIREMENT:\nFollow the Conventional Commits format...",
    "maxDiffLines": 3000,
    "pipelineMode": "single",
    "summaryTriggerLines": 1200,
    "summaryChunkLines": 800,
    "summaryMaxChunks": 12,
    "maxBodyBulletCount": 7,
    "subjectMaxLength": 72,
    "requireConventionalType": true,
    "warnOnValidationFailure": true,
    "llmMaxPromptLength": 20000
  }
}
```

## Coding Plans Price Fetching

Run `npm run pricing:fetch` to fetch coding plan prices; results are written to:

- `assets/provider-pricing.json` (the unified data source for the extension and GitHub Pages)

On GitHub Pages deployment, `assets/provider-pricing.json` is synced to `pages/provider-pricing.json` as a site build artifact (not committed).

Pricing fetches run with three provider workers. Each provider has a 120-second budget starting when its worker begins; queued providers do not consume that budget. HTTP requests retain their 15-second default. Rendered-page helpers allow 30 seconds for navigation by default and, when a content predicate is supplied, wait for navigation commit followed by the required pricing content. Provider-specific limits still apply. Timed-out tasks abort HTTP requests and close their browsers; subsequent browser launches are rejected. CUCloud failures retain both browser and HTTP error details.

Zhipu readiness depends on populated price cards, not marketing copy. The parser switches to the monthly tab before extracting prices. Run `node --test tests/scripts/pricing-execution.test.js tests/scripts/fetch-provider-pricing.test.js` for execution and parser regressions.

## OpenRouter Data Fetching

When fetching performance data, use the environment variable `APIKEY` as the OpenRouter API Key:

```bash
npm run metrics:fetch
```

Optional environment variables:
- `OPENROUTER_BASE_URL`: OpenRouter API Base URL (default `https://openrouter.ai/api/v1`).
- `OPENROUTER_MODEL_ORGS`: comma-separated list of organizations (default `deepseek,qwen,moonshotai,z-ai,minimax,bytedance,bytedance-seed,kwaipilot,meituan,mistralai,stepfun`).
- `OPENROUTER_MODEL_LIMIT`: number of latest models to fetch per organization (default `5`).
- `OPENROUTER_MODEL_MAX_AGE_DAYS`: only fetch models released within the last N days (default `180`; set to `0` to skip the release-day filter).
- `OPENROUTER_ENDPOINT_CONCURRENCY`: concurrency for fetching endpoints (default `4`).
- `OPENROUTER_REQUEST_TIMEOUT_MS`: request timeout in milliseconds (default `20000`).
- `OPENROUTER_METRICS_VALIDATION_RETRY_COUNT`: whole-collection retries when every endpoint has empty performance metrics (default `2`; total attempts `3`).
- `OPENROUTER_METRICS_VALIDATION_RETRY_DELAY_MS`: delay between those validation retries in milliseconds (default `30000`).

`metrics:fetch` retries a whole collection when OpenRouter temporarily returns empty performance metrics for every endpoint. It then uses a fail-closed strategy: if an endpoint request fails, no provider endpoint is captured, or the `latency_last_30m` / `throughput_last_30m` performance percentiles of all endpoints remain empty, the script exits with a non-zero status and does not overwrite the existing `assets/openrouter-provider-metrics.json`. OpenRouter latency/throughput fields require an API Key that can view endpoint performance metrics; without auth or with insufficient permissions, usually only uptime/status is returned.

Fetch OpenRouter provider plan pages (for the Overseas Provider tab):

```bash
npm run openrouter:plans:fetch
```

Preview the GitHub Pages dashboard locally (static server, default `http://127.0.0.1:4173`):

```bash
npm run serve:page
```

Run the GitHub Pages smoke tests (starts/reuses the local preview server automatically):

```bash
npm run test:pages
```

## Copilot Chat Context

- Configuration UX separates **Model capability** (`contextWindow`, optional `maxInputTokens`, `maxOutputTokens`) from **Usage policy** (`contextBudget`) through localized schema titles and descriptions, retaining existing JSON paths. Capability token fields use integer schemas. When input capability is omitted, the ceiling follows known total capacity minus reserved output.
- Configuration reads convert known historical fields through `src/config/configCompatibility.ts`, then validate and preserve stored settings. Unknown fields and invalid values produce field-path notifications; vendor errors isolate the vendor, and model errors isolate only the model. Current fields win within each scope; commit options merge user, workspace and folder scopes after conversion. See [configuration migration](docs/configuration-migration.md).
- `contextBudget.defaultSnippets` offers a 64K/16K example; it is completion assistance rather than a runtime default. Capability fields are integers: `contextWindow ≥ 2`, `maxInputTokens ≥ 1`, `maxOutputTokens ≥ 1`; budget fields and presets are integers ≥ 1.

- Minimum host: VS Code `1.142.0`; `@types/vscode` remains `^1.120.0`. Native context integration adapts unpublished runtime fields, isolated from public API guarantees.
- Model capabilities are `contextWindow=C`, independent `maxInputTokens=I` / `maxOutputTokens=O`, and `limitSource: configured | endpoint | models.dev`. Budget policy is `contextBudget { inputTokens, outputTokens, presets }`: default input `P=400000`, actual output `R=50000`, constrained by known capabilities and `P+R ≤ C`.
- Window setting `coding-plans.maxContextWindowOverride` accepts `0` or an integer ≥ 2. `0` uses each model's declared capability; a positive value replaces `C` for every Coding Plans runtime model in the current VS Code window. It triggers a local model rebuild, constrains registered/request budgets, and never writes the override into `vendors` or discovery artifacts. It cannot increase the upstream model's actual capacity.
- Native `schema.contextSize` is a **number** in `group: "tokens"`, representing input `P`. Its default is resolved default input; presets default to 32000/64000/128000/256000/512000 plus Default/Maximum. VS Code persists the per-model selection. Register `maxInputTokens=min(I,C-R)` as the selectable ceiling, `maxOutputTokens=R`, and hidden `maxContextWindowTokens=C`; the effective UI denominator is `P+R`, constrained by `C`.
- Static inspection of the installed stable VS Code `1.149.0` workbench, extension-host bridge and bundled Copilot confirms native numeric context selection and hidden total-window support. Manual UI acceptance is pending. The third-party Copilot wrapper internally reserves only `8192` output tokens; native UI, compaction and actual request budgets have separate semantics and unverified equivalence.
- Details and follow-up: [context window](docs/copilot-chat-context-window.md), [Chat API investigation](todo/vscode-chat-api-follow-up.md).

## Context Panel Semantics

- System instructions, tool definitions, history and tool results contribute to prompt input; Reserved Output is budget `R`, separate from generated completion.
- `provideTokenCount()` now delegates to local text/message estimation for the current request. It is a token-counting contract, not an upstream response-usage reporting channel; previous usage is never substituted for current input.
- The host manages the native Context Window numerator. Public `LanguageModelChatProvider` / response progress APIs expose no upstream usage-detail reporting contract.
- Unified `CodingPlans` status shows the latest completed request's real usage: input / `P`, generation / `R`; occupied context is `prompt + max(R,completion)` over `P+R`, retaining over-limit percentages. Missing upstream usage stays missing rather than being filled with local estimates.
- A configured `usageUrl` adds plan quota, including supported Zhipu hourly and MCP/request-count quotas.

## VS Code `configurationSchema` Groups and Agent Host Bridge

Verified by static inspection of the installed stable VS Code `1.149.0` bundles (first written against `1.147.0`) (`workbench.desktop.main.js`, `vs/platform/agentHost/node/agentHostMain.js`) and the matching upstream commit `fd90a6deb021003d28f232fd2199a70348aa3d28`. The rules below describe host behavior; the plugin side lives in [createModelConfigurationSchema](src/providers/lmChatProviderAdapter.ts).

**Groups in the model card / picker**

| `group` | Preferred keys (first match wins) | UI |
| --- | --- | --- |
| `navigation` | `tier`, `autoTier`, `thinkingLevel`, `reasoningEffort` | Effort segment control |
| `tokens` | `contextSize`, `contextTier` | Context choice segment control |

- The host looks up a group by preferred key first and falls back to any property in that group. A property renders as a selector only when it has `enum.length >= 2`; the current value is the persisted `modelConfiguration[key]`, otherwise `schema.default`. Labels come from `enumItemLabels`, then numeric `JC()` formatting (for example `1M`).
- With no selectable `tokens` property, the card shows a read-only **Max context** row computed as `min(maxContextWindowTokens, maxInputTokens + maxOutputTokens)` (`maxContextWindowTokens` alone when input/output are absent).
- The hover lists "Configurable" buttons for each group with a selectable `enum`, using the property `title`.

**Agent Host (Copilot CLI / Claude agent sessions)**

- The BYOK bridge forwards only `vendor`, `id`, `name`, `maxContextWindowTokens` (computed as above), `maxPromptTokens`, `maxOutputTokens`, `supportsVision`, `supportedReasoningEfforts` (the `enum` of `configurationSchema.properties.reasoningEffort`) and `defaultReasoningEffort`.
- The Agent Host rebuilds the model schema with only `thinkingLevel` ("Effort Level"). `contextSize` and other plugin schema properties are dropped, so BYOK models in Agent Host sessions show **Max context** as a fixed value with no selector. Change it through model capabilities (`contextWindow`, `maxInputTokens`, `maxOutputTokens`).
- Host-generated `contextSize` / `contextTier` (two entries: default vs long context) exists only for Copilot-hosted models that publish `tokenPrices.longContext.contextMax`.
- Regular Chat sessions use the plugin schema directly, so `contextSize` stays selectable there and arrives as `modelOptions.contextSize`.

**Re-verifying after a VS Code update**

```bash
APP=$(dirname "$(readlink -f "$(which code)")")/../resources/app/out
# Group key preference and the rendered value lookup
grep -o 'function Lw(.\{700\}' "$APP/vs/workbench/workbench.desktop.main.js"
# Max context computation
grep -o 'function nY(.\{200\}' "$APP/vs/workbench/workbench.desktop.main.js"
# Fields forwarded by the BYOK bridge and the rebuilt Agent Host schema
grep -o '_refreshByokModels(.\{900\}' "$APP/vs/platform/agentHost/node/agentHostMain.js"
```

Minified identifiers (`Lw`, `nY`) change between releases; when they miss, search for the stable strings `"contextTier"`, `maxContextWindowTokens:` or `supportedReasoningEfforts`. Update this section and the version above when behavior changes.

## Chat provider modes

- `coding-plans.useNativeCustomEndpoint` is an experimental application-scoped setting and defaults to `false`. Only boolean `true` opts in. `activate` snapshots the setting and publishes `coding-plans.activeMode` (`extension` or `native`). The setting listener only offers a window reload; it does not dispose providers or change menus. A provider contribution's `when` controls visibility, not registration. The native branch returns before provider creation, registration recovery, inventory listeners and UI synchronization.
- In the default mode, keep the protocol, grouping, stream monitoring, Commit Message, context and Terminal Intent contracts below. In native mode, do not register a provider (including a dummy `customendpoint`), read Git history/diffs, proxy chat, or infer native usage from `selectChatModels`. VS Code owns native chat behavior, including retries and any Agent Host routing.
- The native guide remains accessible from the Command Palette and the first item in `coding-plans.manage`. Only choosing a setup action or explicitly opting out acknowledges the reminder, not merely showing it. Feature-detect `workbench.action.chat.manage` and `workbench.action.openLanguageModelsJson`; provide manual instructions when unavailable.
- `coding-plans.setupNativeCustomEndpoint` helps the user reuse an existing group or manually import a `models` array. It never writes Profile resources or invokes internal group mutations. Batch export uses `resolveModelBudget` and per-model fields, not the legacy single-copy template's fixed reasoning, edit-tool or ZDR values. Validate host `/v1` resolution, auth overrides and stateful Responses before using a proxy. Group-level `url` can override explicit models. Native groups and plugin secrets remain separate on rollback.
- `ModelDiscoveryService` is shared GET-only discovery. Only the extension provider publishes models. Native manual refresh updates the plugin list through `ConfigStore.updateVendorModels`, not native groups; disabled, missing-key, failed, empty and stale results do not replace the list. The plugin key is never sent to models.dev. The native setup/export path does not trigger discovery.
- `NativePlanUsage` pins a user-confirmed vendor and endpoints in `workspaceState`. Its Bearer `usageUrl` poller starts after one second, repeats every five minutes and does not fall back to other vendors. Selection changes cancel old requests. Deleted, ambiguous or changed endpoints and missing credentials stop tracking. Native mode shows the selected vendor, not `Ctx`. Re-enable the default mode and reload to restore provider-based quota selection.

## Configuration Contract

- Root settings include `useNativeCustomEndpoint`, `logLevel`, `locale`, `autoRefreshModels`, the stream deadlines and warning, `maxContextWindowOverride`, `terminalIntent.enabled`, `terminalIntent.maxEntries`, `commitMessage`, and `vendors`.
- 提交消息生成及模型选择通过 `logger` 写入 Output → Coding Plans 日志通道。生成进度使用 `ProgressLocation.Window` 并逐阶段记录日志；模型选择继续使用 Quick Pick。
- Commit-message settings retain `showGenerateCommand`, `language`, `useRecentCommitStyle`, `modelVendor`, `modelId`, and `options` under `coding-plans.commitMessage`.
- `options` accepts `prompt`, `maxDiffLines`, `pipelineMode`, `summaryTriggerLines`, `summaryChunkLines`, `summaryMaxChunks`, `maxBodyBulletCount`, `subjectMaxLength`, `requireConventionalType`, `warnOnValidationFailure`, and `llmMaxPromptLength`. Numeric options and `terminalIntent.maxEntries` use integer schemas with the validator's minimums.
- `locale` accepts empty, `zh-CN`, or `en-US`. `logLevel` defaults to `warn`.
- Vendor, model, capabilities, context-budget, price, and commit options objects use closed property sets. Optional capability flags may be supplied individually. `editTools` accepts non-empty tool identifiers.
- Keep manifest fields and `src/config/configValidation.ts` rules aligned. The remaining runtime handoff is tracked in [Chat API follow-up](todo/vscode-chat-api-follow-up.md).

## Multi-Protocol Vendor Integration Notes

- Native **Language Models → Add Models → Coding Plans** collects required `vendorName`, optional `baseUrl` (provide when adding or updating a vendor endpoint; omit to reuse an existing vendor in `coding-plans.vendors` without triggering `chatLanguageModels.json` schema warnings), and optional secret `apiKey`. The adapter saves metadata through `ConfigStore.savePickerVendor()` to `ConfigurationTarget.Global` when `baseUrl` is provided, reading the explicit global array (or built-in defaults), never copying workspace overrides. Existing vendor fields/models and unrelated entries are retained; repeat queries with unchanged values do not write. New vendors omit `defaultApiStyle` for automatic inference, use `useModelsEndpoint: true`, and start with an empty model list. With a stored key, the adapter awaits endpoint discovery scoped to that vendor before returning model information, regardless of `autoRefreshModels`. Connection signatures exclude model writeback and hash credentials; concurrent/repeated queries share one attempt per connection per session, including failures. Endpoint/auth/key changes trigger a new attempt; the manual refresh command remains available for retries. Previously saved native groups also discover on their first query after reload. Refresh scheduling merges scoped requests without discovering unrelated vendors; unscoped manual refresh still discovers all enabled vendors. Workspace arrays retain normal precedence. Invalid HTTP(S) base URLs are rejected before settings/key writes; credentials, query strings and fragments are not accepted in the base URL.
- Prefer the `Coding Plans: Manage Vendor Configuration` command as the config entry. It generates a vendor QuickPick dynamically from `coding-plans.vendors`; after selecting a vendor you can set the API Key, refresh models, or open vendor settings.
- Store API keys in VS Code Secret Storage by vendor name through Manage Vendor Configuration. Native provider `configuration.apiKey` also writes to Secret Storage. Existing plaintext keys are read only from the effective same-name vendor when Secret Storage has no record; an explicit empty record preserves key removal. Runtime vendor objects omit plaintext keys.
- Since VS Code 1.120, provider models are enumerated directly via the public `LanguageModelChatProvider` interface; the current implementation declares vendors through the `languageModelChatProviders` contribution and registers `registerLanguageModelChatProvider('coding-plans', adapter)` at runtime, without relying on `managementCommand`.
- When debugging the request chain, set the `Coding Plans` native output channel level via `coding-plans.logLevel`, or adjust it temporarily with Set Log Level in the Output panel. Keep `Info` for daily use and `Debug` for detailed diagnostics; only `Trace` logs the first 1,000 characters of system/user/assistant message text per message (tool content and image data are not logged), and logs may contain sensitive context.
- `coding-plans.vendors[].strictMode` defaults to `true` and sets `strict` on **every** Responses function tool of that vendor, including models overriding the vendor protocol. Strict mode closes object schemas and requires all declared keys. Optional non-nullable typed fields can use `null` for omission; those placeholders are removed before tool dispatch for both SSE and JSON. Set `false` to send `strict: false` without these conversions, e.g. for dynamic keys or incompatible tool schemas. Chat Completions and Messages do not receive this field.
- For strict Responses `skill` calls with optional selectors, omit empty-string placeholders only when the other selector is complete and unambiguous. Keep conflicting selectors for the host to validate. Never strip empty strings from unrelated tools.
- Strict conversion covers object type unions (including `object | null`), array items, composition branches and local definitions. It keeps references intact and removes synthetic null placeholders on the return path. It does not make unsupported JSON Schema keywords legal on every endpoint.
- The host executes tools. When the adapter receives a pending `Failed to load skill` result matching a `skill` call ID, it shows a localized error and returns terminal text without contacting the model. Previous turns and unrelated tools do not trigger this guard.
- For HTTP 400/422 or explicit invalid-request/parameter errors, including JSON and SSE error envelopes, the chat adapter shows a localized dialog and returns terminal text instead of throwing an error the host could retry as a 502. Ordinary 429 and transient server failures retain their retry policy. Provider diagnostics stay in Output, not in the dialog or chat text.
- `coding-plans.vendors[].defaultApiStyle` declares the vendor's default protocol style; models can override it individually via `coding-plans.vendors[].models[].apiStyle`:
  - `chat-completions`: requests `baseUrl + /chat/completions`
  - `responses`: requests `baseUrl + /responses`
  - `messages`: requests `baseUrl + /messages`
- When `coding-plans.vendors[].authType` is omitted, default request headers match native Custom Endpoint: `chat-completions` / `responses` send `Authorization: Bearer`; `messages` sends `x-api-key` plus `anthropic-version: 2023-06-01` and does not send `Authorization`. Optional `authType: "bearer" | "x-api-key"` overrides authentication for all three chat protocols and `/models` discovery, sending mutually exclusive auth headers. Anthropic always keeps its version header, including with Bearer. Validation accepts only these exact values; invalid values isolate the affected vendor and trigger a field-path notification. Omitted auth follows the actual model-level protocol for chat, and `defaultApiStyle` for discovery. The discovery signature includes `authType` so an auth change invalidates failed-discovery suppression and stale in-flight discovery writes. This does not change Secret Storage or `usageUrl` authentication and adds no implicit retry.
- The built-in `火山引擎` template uses `https://ark.cn-beijing.volces.com/api/coding/v3`, `defaultApiStyle: "responses"`, `useModelsEndpoint: false`, and ten static model IDs: `doubao-seed-evolving`, `doubao-seed-2.1-turbo`, `doubao-seed-2.0-lite`, `minimax-m3`, `glm-5.3`, `glm-5.3-flash`, `deepseek-v4-flash`, `deepseek-v4-pro`, `kimi-k2.7-code`, `kimi-k3`. The template only declares IDs, without unverified per-model vision/context/thinking metadata. The complete URL is `/api/coding/v3/responses`; `/api/coding/v3/chat/completions` is also supported. Responses is recommended, not mandatory. Static models remain visible under the explicit vendor group and even forced discovery refresh must not request `/models` when disabled.
- For Volcano Engine Anthropic compatibility, use `defaultApiStyle: "messages"`, `authType: "bearer"`, and extension `baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v1"`, keeping static models and discovery disabled. This extension only appends `/messages`, giving `/api/coding/v1/messages`; Claude Code's documented `/api/coding` base is not interchangeable. Its `ANTHROPIC_AUTH_TOKEN` setting indicates Bearer auth; this extension instead uses its configured/stored key. Existing explicit vendor settings require manual endpoint/protocol/model updates; `models[].apiStyle` overrides the vendor default and must also be removed or updated when switching protocols. Keep the vendor name to preserve the stored key association. Never fall back to general `/api/v3`, which may incur additional usage charges outside the Coding Plan. Discovery failure falls back to configured/cached models rather than necessarily clearing them. Upstream 401, `/models` availability and model access are not independently verified without a real Volcano Engine key.
- The request path is fixed to native Custom Endpoint behavior: thinking parameters and thinking-output display are kept; plugin extras such as temperature / topP / personality are not sent; there is no reasoning/tool-continuation cache; chat-path compatibility auto-fallbacks (`/v1`, non-stream, missing max_tokens, unsupported reasoning) are not triggered. `/models` discovery still uses `withOptionalV1Retry`.
- `coding-plans.locale` is an optional, global locale override for this extension's model requests. When non-empty, the provider inserts a system message after existing system messages asking for natural-language reasoning/thinking text emitted by the model and the final response to use that locale, while preserving code and literal identifiers. This applies to OpenAI Chat, OpenAI Responses, and Anthropic requests; it is a prompt-level instruction, so compliance and hidden reasoning behavior depend on the upstream model.
- `coding-plans.vendors[].usageUrl` is an optional plan usage API; currently it polls with `Authorization: Bearer <API Key>` by default and shows recognized hourly, weekly, or request-count quotas as percentages in the status bar.
- Copying a model to `chatLanguageModels.json` exports resolved default `P+R` as `contextWindow` and `R` as `maxOutputTokens`. The native export retains its `apiType` field with `chat-completions` / `responses` / `messages` values.
- `coding-plans.vendors[].models[].price.inputCost` / `cacheCost` / `outputCost` are Copilot-style metadata read by the VS Code Manage Language Models cost column, in credits / 1M tokens.
- After a successful `/models` refresh, the extension prefers `https://models.dev/catalog.json` and falls back to `https://models.dev/api.json`, matching by model ID/name only and enriching newly discovered models with `description`, `capabilities`, `contextWindow`, `maxInputTokens`, `maxOutputTokens`, `limitSource`, `price`; matching ignores tags after `:` in the final model path segment (e.g. `:free`); a model whose final path segment ends in `-fast` uses its own models.dev entry when present, otherwise it uses the entry without that suffix and doubles `input` / `output` prices, including long-context input and output, while cache prices stay unchanged; the `description` format is `id | Lab | Family | Weights | ReleaseDate`, where `Lab` comes from the model ID prefix; `capabilities.thinking` maps to models.dev `reasoning`; prices use the median across all matching model sources, without matching the local vendor name to a models.dev provider; on fetch failure or no match, the upstream `/models` results and the project's preset values are kept.
- `coding-plans.vendors[].models[].enabled` defaults to `true`; when `false`, the model stays in the config but is not exposed in the final Language Model list, so it does not appear in VS Code `Manage Language Models`.
- Resolve output budget first against `maxOutputTokens` and total capacity, then resolve input against `maxInputTokens` and remaining capacity. Unknown limits remain unknown metadata rather than being inferred from the selected budget.
- Automatic capability refresh applies to `limitSource: "endpoint" | "models.dev"`; `configured` retains explicit limits. Refresh preserves `contextBudget`.
- Actual output budget `R` is sent as `max_tokens` for `chat-completions` / `messages`, and `max_output_tokens` for `responses`; it is independent of model output capability `O`.
- Sampling parameters:
  - `request.modelOptions.temperature` / `personality` may still be forwarded by the adapter if a caller supplies them; the provider does not write them into the upstream payload. The model row `More Actions` menu includes thinking controls and native Context Size (no Temperature / Personality).
  - `responses` aligns with native Custom Endpoint Responses body shape: keep system messages in `input` and do not send top-level `instructions`. This is protocol alignment with VS Code Custom Endpoint, not a vendor-specific workaround.
- Thinking effort:
  - All protocol schemas prefer `high` as the default effort, falling back to the first supported option when `high` is unavailable. Saved user selections are not rewritten.
  - All protocol menus expose `configurationSchema.properties.reasoningEffort` with the `Thinking Effort` title. Requests use `modelOptions.reasoningEffort`; the adapter normalizes `thinkingEffort` / `effort` aliases to this field and removes duplicate alias keys. Canonical values take precedence over aliases; explicit `modelOptions.reasoningEffort` overrides `modelConfiguration.reasoningEffort`. Copilot's private `_enableThinking: false` disables thinking when `thinkingType` is missing or still the schema default (`default` / `think`); an explicit `enabled` / `disabled` / `non-think` choice is kept. `_enableThinking: true` does not change `thinkingType` and does not force thinking on. Adapter info logs include the forwarded thinking fields. `_enableThinking` is adapter/provider input only and is not sent upstream. Model-level `capabilities.thinking: false` hides and forbids sending thinking/reasoning parameters, and `supportsReasoningEffort` restricts model-row options and blocks undeclared values from the payload.
  - `editTools` defaults to `["apply-patch","multi-find-replace","find-replace","code-rewrite"]`, passed through as Copilot-style model metadata to `capabilities.editToolsHint` for VS Code/Copilot to choose edit-tool preferences; this extension itself does not filter request tools by this field.
  - `reasoningEffortFormat` and `zeroDataRetentionEnabled` are kept as Copilot-style metadata; the latter does not represent the upstream's real data retention policy.
  - VS Code 1.149.0 Agent Host reads only `configurationSchema.properties.reasoningEffort` when building BYOK effort options; top-level `supportsReasoningEffort` metadata does not replace this schema. The BYOK bridge forwards fixed context limits, while `contextSize` enum/default are currently used only by regular Chat. The plugin preserves that native schema and request-budget handling for hosts that forward it; see [VS Code `configurationSchema` Groups and Agent Host Bridge](#vs-code-configurationschema-groups-and-agent-host-bridge). Source: [AgentHostByokLmHandler.listModels](https://github.com/microsoft/vscode/blob/fd90a6deb021003d28f232fd2199a70348aa3d28/src/vs/workbench/contrib/chat/browser/agentSessions/agentHost/agentHostByokLmHandler.ts) and [CopilotAgent._refreshByokModels](https://github.com/microsoft/vscode/blob/fd90a6deb021003d28f232fd2199a70348aa3d28/src/vs/platform/agentHost/node/copilot/copilotAgent.ts).
  - Protocol mapping:
    - `chat-completions`: uses `request.modelOptions.reasoningEffort` (caller alias `thinkingEffort`), options `none` / `low` / `medium` / `high` / `xhigh` / `max`; the model row `More Actions` default is `high`; `none` sends `thinking: { type: "disabled" }`. The rest send top-level `reasoning_effort` only by default (native Custom Endpoint Chat Completions shape). Uses `request.modelOptions.thinkingType` as the thinking switch; the More Actions default is `default` (omit `thinking`, A11/A12). Explicit `enabled` also sends `thinking: { type: "enabled" }` (A13) for vendors that require that field. Response parts emit thinking before output text (native Custom Endpoint order).
    - `responses`: uses `request.modelOptions.reasoningEffort` (caller alias `thinkingEffort`), options `low` / `medium` / `high` / `xhigh` / `max`; the model row `More Actions` default is `high`. Also exposes `reasoningSummary` (`none` / `auto` / `concise` / `detailed`, default `auto`) and sends `reasoning: { effort, summary }` when summary is not `none`. Copilot `_enableThinking: false` or an explicit disabled `thinkingType` omits `reasoning`. Response parts emit thinking before output text.
    - `messages`: uses `request.modelOptions.thinkingType` as the switch; `true` / `enabled` / `adaptive` / schema default `think` send `thinking: { type: "enabled", budget_tokens, display: "summarized" }`, `false` / `disabled` / `non-think` send `thinking: { type: "disabled" }`; `_enableThinking: true` alone does not force thinking on. Uses `request.modelOptions.reasoningEffort` (caller aliases `effort` / `thinkingEffort`) both for `output_config.effort` and for mapping `budget_tokens` (`low=1024`, `medium=4096`, `high=8192`, `xhigh=12288`, `max=16384`, always `< max_tokens`, minimum `1024`). Options: `low` / `medium` / `high` / `xhigh` / `max`. Response parts emit thinking before output text.
  - Moonshot/Kimi Anthropic-compatible entrypoints may require the previous assistant tool-call history message to carry the non-standard `reasoning_content` in thinking + tool continuation scenarios, otherwise they return `thinking is enabled but reasoning_content is missing in assistant tool call message`; the current implementation does not echo that field on the Anthropic path, so disable thinking or switch to the `chat-completions` compatible API.
- Preserve an omitted `defaultApiStyle` through configuration reads and discovery signatures. Static models without a protocol and `/models` authentication still fall back to `chat-completions` when the vendor has no default.
- New `/models` entries inherit an explicit vendor protocol, including `chat-completions`, without persisting a model-level override. Otherwise check the model ID path segments from left to right, case-insensitively: `openai`, `gpt`, `xai`, `grok` prefixes select `responses`; `anthropic`, `claude` select `messages`. Only then use models.dev source metadata, finally `chat-completions`. Refresh preserves existing model protocols and budgets.
- `messages` and `responses` currently focus on chat and tool calling; model discovery is still recommended with `useModelsEndpoint: false` and manually maintained `models`.
- All three protocols send `stream: true` unless the model snapshot sets `streaming: false`. Stream errors do not override this setting on retries or subsequent requests. If the upstream returns a non-SSE response, parse that body directly without resending the request.
- `coding-plans.streamFirstTokenTimeout`, `coding-plans.streamIdleTimeout` and `coding-plans.streamTotalTimeout` all default to `0` (disabled). Each accepts nonnegative integer seconds; `0` disables only that limit. First output switches to idle tracking. Only nonempty text, thinking or tool argument deltas count as model output. Explicit non-stream requests are exempt. Upstream stream failures such as `server_error` / `request_timeout` propagate to the host, not through the local timeout path.
- Despite its historical name, `streamTotalTimeout` limits network silence, not elapsed duration. Before the first body data it covers time since request start, including headers and HTTP retries. Every nonempty stream read resets this limit, including partial frames, heartbeats and lifecycle events. `StreamMonitor.schedule()` rechecks the latest read time before aborting. Total elapsed time still drives progress and warnings.
- `coding-plans.streamWarningTimeout` (180 s) logs a warning at that elapsed time and once more 120 s later; `0` disables both. Hard deadlines take precedence. The adapter reports a local `StreamTimeoutError` as terminal text and a dialog rather than throwing a retryable error to the host. Cancellation and upstream errors retain their original handling.
- Stream progress is logged at `info` every 30 s and on completion. Timeout warnings include the setting, limit, `traceId`, `durationMs`, `firstTokenMs`, `receivedBytes` (SSE body bytes after HTTP decoding), `thinkingDeltaCount`, `textDeltaCount`, `toolArgumentDeltaCount` and `responseCompleted` (Responses event only). Progress logs do not contain model output. Stream failures include the counters at `error`. `response.completed` and `message_stop` end the respective streams without waiting for EOF.
- Each snapshot distinguishes `lastNetworkDataAt` (nonempty body read), `lastSseEventAt` (parsed event or `[DONE]`), `lastEffectiveEventAt` (text, thinking or meaningful tool input) and `lastToolArgumentProgressAt`. Outside-string padding does not affect first-token/idle limits. Quoted whitespace is data and advances tool progress.
- `toolArguments[]` tracks each call separately. Lengths use UTF-16 units. Diagnostics add sanitized `toolName`, assembled `jsonState`, `firstAbnormalWhitespaceAt`, `lastProgressAt`, `progressLength` and the existing raw/effective/final lengths; never log arguments. `streamToolLargeArgumentWarning` defaults to 65536 and is warning-only; 0 disables it.
- Configurable defaults are `streamToolWhitespaceLimit=4096`, `streamToolRepetitionLimit=32768`, `streamToolRepetitionDeltas=64`, and `streamToolRecovery=retryOnce`. The adapter can replay the first generation for whitespace only, without cancellation or previously delivered parts other than plain reasoning. The request options retain endpoint, key and budget, and `recoveryOf` links traces internally. Never stack HTTP or empty-response retries. `stop` disables replay. Other loops never retry.
- Responses stream tools require an object-valued final snapshot from `function_call_arguments.done`, `output_item.done` or `response.completed`; assembled deltas alone do not authorize execution. Valid final corrections still take precedence.
- Copilot's native Custom Endpoint uses internal `beginToolCalls` / `copilotToolCallStreamUpdates` for partial input. Stable `LanguageModelResponsePart` has no preview type; `LanguageModelToolCallPart` is executable. Do not emit partial calls or invent a substitute UI without an explicit product decision.
- Compare Responses `function_call_arguments.done`, `output_item.done` and `response.completed` with the original assembled arguments, not the last override. Chat `message.tool_calls` can also provide final snapshots. Ignore formatting and key order differences, warn once per call on substantive changes, and accept nonempty final corrections without concatenating them. Empty snapshots or malformed corrections to parseable deltas do not erase usable input.
- `capabilities` is optional; normalization fills in `tools=true` and `vision=defaultVision`.
- When `useModelsEndpoint: true`, refreshing the model list syncs add/remove by `name`; existing manual attributes and budgets stay unchanged; automatically sourced capabilities may refresh according to `limitSource`. Only models not present in settings are added, filled with auto metadata such as `description`, `capabilities`, `contextWindow`, `maxInputTokens`, `maxOutputTokens`, `limitSource`, `price`; existing legacy fallback structures generated by the extension can be replaced by new models.dev metadata.
- Settings/API-key changes always rebuild configured runtime models locally, including budgets, even with `autoRefreshModels: false`. This flag controls automatic picker synchronization and empty-query refresh. Remote `/models` discovery and model-list writeback remain behind the manual `Coding Plans: Update Coding Plans Models List` command.
- If you modify protocol-related behavior, check in sync:
  - `src/providers/genericProvider.ts`
  - `src/config/configStore.ts`
  - `package.json`
  - `README.md`
  - `README.zh-CN.md`
