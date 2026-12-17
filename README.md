# 社团活动信息摘录台

将社团活动策划书或活动预告表中的信息原样摘录为结构化字段，支持多文档批量排队处理、流式预览、逐项复制、制表符整表复制以及 `.xlsx` 导出。

## 功能特性

- **多格式文档解析**：支持上传 `.docx`、`.doc`、`.pdf`、`.txt`、`.md`（单个 20MB 以内，超过 4MB 的 `.docx` / `.txt` / `.md` 在浏览器端直接提取正文），也支持粘贴 `http://` / `https://` 文档或网页链接。
- **结构化字段摘录**：自动提取 `社团名称`、`活动名称`、`活动内容`、`活动时间`、`活动地点`，严格保留原文措辞。
- **流式展示与快捷取数**：支持流式逐字呈现、单项复制、单行复制为表格列、一键复制全文、复制多行制表符文本以及导出带日期的 `.xlsx` 表格。

## 本地开发

1. 安装依赖：

   ```bash
   npm install
   ```

2. 配置环境变量：复制 `.env.example` 为 `.env.local` 并填写大模型接口凭证：

   ```bash
   cp .env.example .env.local
   ```

3. 启动本地开发服务：

   ```bash
   npm run dev
   ```

   启动后访问 `http://localhost:3000`。

## 环境变量

优先使用 EdgeOne Makers AI Gateway，未配置网关变量时自动回退到 OpenAI 兼容接口：

| 变量名 | 说明 | 默认值 / 备注 |
| --- | --- | --- |
| `AI_GATEWAY_API_KEY` | AI Gateway API 密钥 | 必填（使用 AI Gateway 时；EdgeOne Makers 部署可自动注入） |
| `AI_GATEWAY_BASE_URL` | AI Gateway 基础地址 | 必填（使用 AI Gateway 时；EdgeOne Makers 部署可自动注入） |
| `AI_GATEWAY_MODEL` | AI Gateway 模型名称 | `@makers/deepseek-v4-flash` |
| `OPENAI_API_KEY` | OpenAI 兼容接口密钥（回退项） | 也支持 `LLM_API_KEY` |
| `OPENAI_BASE_URL` | OpenAI 兼容接口基础地址（回退项） | 默认 `https://api.openai.com/v1`，也支持 `LLM_BASE_URL` |
| `OPENAI_MODEL` | OpenAI 兼容接口模型（回退项） | 默认 `gpt-4o-mini`，也支持 `LLM_MODEL` |

## 部署到腾讯云 EdgeOne Makers

可通过 GitHub 仓库关联部署至 **Tencent EdgeOne Makers**：

1. 将代码推送至 GitHub 仓库，并在 EdgeOne Makers 控制台选择导入该仓库。
2. 构建配置保持如下设置：
   - **构建命令**：`npm run build`
   - **输出目录**：`.next`
3. 在项目环境变量中配置 `AI_GATEWAY_API_KEY`、`AI_GATEWAY_BASE_URL`（或 `AI_GATEWAY_MODEL`；若已声明 `.env.example`，通过 EdgeOne CLI / Makers 部署时会自动注入网关凭证），也可按需配置 `OPENAI_*` 回退变量。
4. **域名与合规提示**：
   - 默认分配的预览域名用于部署验证；在中国内地访问或对外分享时，受域名 ICP 备案状态与 CDN 策略影响，默认预览域名可能会出现访问受限（如返回 401）的情况。
   - 如需长期稳定的公开访问，请在控制台绑定已完成 **ICP 备案** 的自定义域名。
