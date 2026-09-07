# pi-codex-search

`pi-codex-search` 为 Pi 与 OMP 提供同一个 `codex_search` 工具：自动检测宿主中可用的 OpenAI Responses 接口，始终用其 provider 的 `gpt-5.6-luna` 通过 Codex Search 接口查询公开网页，并返回综合答案与来源。当前激活的聊天模型不再影响搜索。

> 本扩展不会自行写入或修改配置。凭据全部来自宿主已配置的 provider 认证；已知的已配置凭据会在 HTTP 错误消息中脱敏，宿主侧错误则使用通用描述。

## 前置条件

- 已安装 **Pi** 或 **OMP**。
- 宿主中至少有一个已完成认证配置的 `openai-responses` provider（激活模型本身使用该 API，或目录中存在该 API 的模型）。目录中的 `openai` provider 即包含 `gpt-5.6-luna`。
- 所选 provider 的 `baseUrl` 对应服务必须支持 `POST /v1/alpha/search`。例如，若 `baseUrl` 为 `https://example.invalid/v1`，扩展会请求 `https://example.invalid/v1/alpha/search`；末尾的 `/responses` 也会被规范化移除。
- Bun `>=1.3.14`（从源码开发或运行项目检查命令时需要）。

扩展复用宿主已配置的 `provider`、`baseUrl` 与凭据，搜索请求一律以 `model: gpt-5.6-luna` 发出；它不是任意 provider 的通用搜索代理。

## 安装

仓库地址：<https://github.com/wmsyw/pi-codex-search>

`package.json` 同时声明了 `pi.extensions` 和 `omp.extensions`，因此 Pi 与 OMP 都可以直接从 GitHub 安装；宿主会克隆仓库、安装运行时依赖并加载 `src/index.ts`。

> 插件以当前用户权限执行代码。安装前请先审查仓库内容。

### Pi

直接从 GitHub 安装：

```sh
pi install https://github.com/wmsyw/pi-codex-search
```

也可以使用 Pi 的 Git source 写法：

```sh
pi install git:github.com/wmsyw/pi-codex-search
```

只在当前运行中临时加载，不写入 packages 配置：

```sh
pi -e https://github.com/wmsyw/pi-codex-search
```

更新或卸载：

```sh
pi update --extensions
pi remove git:github.com/wmsyw/pi-codex-search
```

### OMP

直接从 GitHub 安装：

```sh
omp plugin install https://github.com/wmsyw/pi-codex-search
```

OMP 也支持 GitHub shorthand：

```sh
omp plugin install github:wmsyw/pi-codex-search
```

更新时重新执行安装命令；卸载时使用 package name：

```sh
omp plugin install https://github.com/wmsyw/pi-codex-search
omp plugin uninstall pi-codex-search
```

### 本地开发

```sh
git clone https://github.com/wmsyw/pi-codex-search
cd pi-codex-search
bun install
```

Pi 临时加载：

```sh
pi -e ./src/index.ts
```

OMP 链接本地 package：

```sh
omp plugin link "$PWD"
```

## 模型配置示例

以下是需要合并到现有配置中的**字段示例**，不是完整配置文件。请按宿主现有格式填写，并通过宿主支持的环境变量、密钥存储或认证流程提供凭据。

### Pi `models.json`

```json
{
  "providers": {
    "my-responses": {
      "baseUrl": "https://example.invalid/v1",
      "models": [
        {
          "id": "responses-search-model",
          "api": "openai-responses",
          "name": "Responses Search Model"
        }
      ]
    }
  }
}
```

在 Pi 中将 `responses-search-model` 设为当前模型；实际凭据由 Pi 的 provider auth 配置解析，不要把真实 token 放进示例或提交到仓库。

### OMP `models.yml`

```yaml
providers:
  my-responses:
    baseUrl: https://example.invalid/v1
    models:
      - id: responses-search-model
        api: openai-responses
        name: Responses Search Model
```

在 OMP 中选择该模型为 active model，并按 OMP 的认证配置提供凭据。若你的 OMP 版本使用不同的模型列表外形，请保留等价的 `provider`、`id`、`api` 和 `baseUrl` 字段。

## Provider 与模型选择

搜索使用的 provider 按以下顺序确定：

1. 激活模型的 API 为 `openai-responses` 时，直接使用该模型所属 provider（即使聊天用的是其他模型 id，搜索仍发 `gpt-5.6-luna`）。
2. 否则扫描宿主模型目录（先 `getAvailable()`——已配置认证的模型，再 `getAll()`），筛选 API 为 `openai-responses` 的模型，优先级：恰好为 `gpt-5.6-luna` 的条目 > 激活模型所属 provider > `openai` > 目录中的第一个。
3. 目录中没有任何 `openai-responses` 模型时，工具调用失败并返回明确错误。

凭据解析与之前一致：优先 `getProviderAuth(provider)`；否则 `getApiKeyAndHeaders(model)`，未解析出 key 时回退 `getApiKey(model, ...)`。解析出的 auth `baseUrl`（若有）覆盖模型配置的 `baseUrl`。请求 headers 先合并所选模型的静态 headers，再合并解析出的 provider headers；同名解析结果优先。只有在最终 headers 尚无 `authorization` 时，才把解析出的 API key 作为 `Authorization: Bearer ...` 添加。

## `codex_search` 参数

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `query` | `string`，必填 | 网页搜索问题，不能为空。 |
| `domains` | `string[]`，可选 | 限制域名，最多 20 个非空字符串。 |
| `recencyDays` | `integer`，可选 | 只搜索最近指定天数；必须至少为 1。 |
| `responseLength` | `"short" \| "medium" \| "long"`，可选 | 期望的答案长度，默认 `medium`。 |

示例：

```json
{
  "query": "2026 年 TypeScript 发布说明",
  "domains": ["typescriptlang.org"],
  "recencyDays": 30,
  "responseLength": "short"
}
```

## 请求与响应行为

扩展向规范化后的 `<baseUrl>/alpha/search` 发送 JSON `POST` 请求。请求体包含：

- 随机 `id`；
- 固定的 `model: gpt-5.6-luna`；
- `input: query`；
- `commands.search_query`，其中 `q` 来自 `query`，`recency` 来自 `recencyDays`，`domains` 来自 `domains`；
- `commands.response_length`（未提供时为 `medium`）；
- `settings.allowed_callers: ["direct"]` 与 `settings.external_web_access: true`；
- `max_output_tokens: 8000`。

成功响应必须是 JSON 对象且包含字符串 `output`。可选的字符串 `encrypted_output` 与数组 `results` 会原样保留；工具正文显示 `output`，来源等附加数据放在工具 details 中。响应体流式读取最多允许 8 MiB（`8 * 1024 * 1024` 字节），超过上限会取消读取并失败。HTTP 错误消息保留状态码/状态文本，并附带经脱敏且最多 1000 个字符的服务端消息；扩展会对已知的已配置 API key 和敏感 header 值进行脱敏，也不会暴露原始 `cause`。无效 JSON、缺少或错误类型的响应字段都会失败；取消信号和响应体读取错误会原样传播。

## 限制

- 激活模型或宿主目录中必须存在 `openai-responses` 的模型；否则调用失败。
- 搜索请求的 `model` 固定为 `gpt-5.6-luna`；所选 provider 的服务端必须支持该模型 id 与 `/v1/alpha/search`。
- 不能在 `codex_search` 调用中指定任意 provider、model、endpoint 或凭据；provider 由上述检测顺序决定。
- 搜索服务、网络、宿主认证 resolver 或 provider headers 出错时，工具调用会返回错误，不会静默改用另一个 provider。

## 开发

```sh
bun install
bun run check
bun test
```

源码入口为 `src/index.ts`；`package.json` 中的 `check` 使用 `tsc --noEmit`，`test` 使用 `bun test`。

## 安全提示

不要将 API key、`Authorization` header、私有 endpoint 或真实认证响应提交到 Git、README、日志或 issue。使用 Pi/OMP 的官方密钥存储、环境变量或 provider auth 机制；共享配置示例时只使用占位域名和模型名。对于已知的已配置凭据，扩展会在 HTTP 错误消息中进行脱敏；宿主 credential resolver 的公开错误使用 provider 上下文和通用操作失败描述，不包含任意上游文本、对象或 cause。扩展会把搜索请求发送到当前 provider 的服务端，请确认该服务的隐私、数据保留和外部网页访问政策符合你的要求。
