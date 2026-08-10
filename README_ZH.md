# Code Atlas

<p align="center">
  <img src="public/code-atlas-mark.svg" width="88" alt="Code Atlas 标志" />
</p>

<p align="center">
  本地优先的 AI 代码库理解工作台：在一处追踪文件结构、依赖关系、符号调用、AI 职责说明和项目对话。
</p>

<p align="center">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-6c8b75" />
  <img alt="Node.js 20.12+" src="https://img.shields.io/badge/Node.js-20.12%2B-43853d" />
  <img alt="React 18" src="https://img.shields.io/badge/React-18-61dafb" />
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/ARCHITECTURE.md">架构说明</a>
</p>

<p align="center">
  <img src="docs/assets/code-atlas-data-flow.svg" width="100%" alt="Code Atlas 数据流视图：从输入追踪变量变换、状态写入、副作用与输出" />
</p>

## 产品能力

- 从本地文件夹、本地 ZIP 或 GitHub 仓库导入项目。
- 保留完整文件树，并标识核心文件、源码类型和不可读取文件。
- 分析 JavaScript/TypeScript、Python、Go、Rust、Java/Kotlin、C/C++、Vue/Svelte、Shell、YAML、Notebook 等项目内引用。
- 在依赖图中搜索路径、符号、职责、输入和输出，追踪直接关系、完整链路、循环依赖与孤立文件。
- 在项目级或当前文件范围查看类、函数、方法及跨文件调用关系。
- 从函数参数继续追踪变量变换、状态写入、副作用和返回值；每个数据节点都保留源码行号。
- 让所选模型生成文件职责、符号级上下游契约、文件解读和项目阅读路线。
- 针对当前文件持续对话，并按文件恢复历史上下文。
- 在源码行上添加只读评论，或让 AI 审查当前文件/选中代码；审查线程支持回复、定位与标记已处理，但不会修改源码。
- 生成前置知识、模拟选中代码，并可视化常见张量和维度变化。
- 将项目结构、AI 分析、审查评论、已打开文件和对话永久保存在浏览器 IndexedDB 中，直到用户主动删除。
- 支持中文/English 与完整亮色、暗色主题。

项目导入、静态分析和项目记忆默认保存在本机；只有用户主动触发 AI 功能时，相关代码上下文才会发送给所配置的模型服务。

## 快速开始

环境要求：

- Node.js 20.12+
- npm
- Git（用于 GitHub 仓库读取）
- Codex 订阅模式需要本机可用的 Codex CLI

```bash
cd code-atlas
npm ci
cp .env.example .env
npm run dev
```

浏览器打开 [http://localhost:5173](http://localhost:5173)。Vite 会把 `/api` 请求代理到 [http://localhost:3001](http://localhost:3001)。

使用本机 ChatGPT/Codex 登录态时：

```bash
npx codex login
npm run dev
```

也可以在 Code Atlas 的“模型设置”中连接 OpenAI API 或实现 Responses / Chat Completions 协议的兼容服务。

## 项目结构

```text
code-atlas/
├── src/                    # React 客户端
│   ├── components/         # 工作台、图谱、编辑器、导览和设置界面
│   ├── hooks/              # 项目状态、加载和交互编排
│   ├── lib/                # 浏览器缓存、导入、搜索和图谱工具
│   └── styles/             # 按产品界面拆分的样式
├── server/
│   ├── app.js              # Express 应用与唯一 API 注册入口
│   ├── index.js            # 进程启动入口
│   ├── routes/             # 项目、文件、AI、配置 API
│   └── lib/                # Provider、GitHub、缓存和分析服务
├── shared/analysis/        # 浏览器与服务端共用的纯静态分析
├── public/                 # 品牌图标和 Web 元数据
├── data/                   # 本机运行时配置与 AI 缓存（不提交）
└── docs/ARCHITECTURE.md    # 模块边界与数据流
```

详细边界见 [架构说明](docs/ARCHITECTURE.md)。

## 常用命令

```bash
npm run dev          # 同时启动 React 与 Express
npm run dev:client   # 只启动 Vite
npm run dev:server   # 只启动 Express
npm test             # Node 测试
npm run build        # 生产构建
npm run check        # 测试 + 生产构建
npm start            # 用 Express 提供生产构建
```

## 配置

从模板创建本机配置：

```bash
cp .env.example .env
```

主要环境变量：

| 变量 | 默认值 | 用途 |
|---|---|---|
| `AI_PROVIDER` | `codex` | `codex`、`openai` 或 `compatible` |
| `AI_BASE_URL` | Provider 默认值 | API 根地址 |
| `AI_API_KEY` | 空 | OpenAI / compatible 模式密钥 |
| `AI_MODEL` | 空 | API 模型；留空使用 Provider 默认值 |
| `AI_API_PROTOCOL` | 自动 | `responses` 或 `chat-completions` |
| `CODEX_MODEL` | 空 | Codex 模型；留空使用订阅默认值 |
| `CODEX_REASONING_EFFORT` | `low` | Codex 推理强度 |
| `CODEX_WORKSPACE_ROOT` | 当前目录 | Codex 调用的工作区边界 |
| `CODEX_TIMEOUT_MS` | `180000` | 单次 Codex 调用超时 |
| `AI_CORE_SELECTION` | `false` | 是否用 AI 再校验核心文件 |
| `AI_AUTO_FILE_OVERVIEW` | `true` | 标准模式导入后是否自动生成文件职责；可在模型设置中关闭 |
| `PORT` | `3001` | Express 端口 |
| `CACHE_STORAGE` | `file` | `file` 持久化或 `memory` 进程内缓存 |
| `CODE_ATLAS_DATA_DIR` | `./data` | 服务端配置和缓存目录 |
| `GITHUB_TOKEN` | 空 | 提高 GitHub API 限额 |
| `DEPENDENCY_MAX_FILES` | `1500` | GitHub 依赖分析文件上限 |
| `GITHUB_MIRROR_URL` | `ghfast.top` | GitHub 归档镜像前缀；留空直连 |

`.env`、`data/`、`node_modules/`、`dist/` 和本地日志均已忽略。`data/config.json` 可能包含 API Key 或 GitHub Token，不应提交或分发。

## 容器运行

```bash
cp .env.example .env
docker compose up --build
```

容器在 [http://localhost:3001](http://localhost:3001) 提供前端和 API，运行数据写入宿主机 `data/`。Codex 订阅模式依赖本机登录态；容器部署通常使用 OpenAI 或 compatible API 配置。

## 导入限制

本地导入默认跳过密钥、依赖目录和构建产物。当前安全上限为 3000 个项目文件、单个文本文件 400 KB、文本总量 6 MB、ZIP 25 MB。ZIP 路径穿越和项目根目录外路径会被拒绝。

静态分析不会执行导入项目。运行时反射、动态加载和复杂构建别名可能显示为未解析引用。

## 开源许可证

[MIT](LICENSE)
