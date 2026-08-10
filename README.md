# Code Atlas

<p align="center">
  <img src="public/code-atlas-mark.svg" width="88" alt="Code Atlas mark" />
</p>

<p align="center">
  A local-first AI workbench for tracing file structure, dependencies, symbol calls, AI-generated responsibilities, and project conversations in one place.
</p>

<p align="center">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-6c8b75" />
  <img alt="Node.js 20.12+" src="https://img.shields.io/badge/Node.js-20.12%2B-43853d" />
  <img alt="React 18" src="https://img.shields.io/badge/React-18-61dafb" />
</p>

<p align="center">
  <a href="README_ZH.md">中文</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a>
</p>

<p align="center">
  <img src="docs/assets/code-atlas-data-flow.svg" width="100%" alt="Code Atlas data-flow view tracing inputs, transformations, state writes, side effects, and outputs" />
</p>

## Capabilities

- Import a local directory, local ZIP, or GitHub repository.
- Preserve the complete file tree and distinguish core, source, binary, sensitive, and oversized files.
- Analyze internal references across JavaScript/TypeScript, Python, Go, Rust, Java/Kotlin, C/C++, Vue/Svelte, Shell, YAML, notebooks, and more.
- Search dependency maps by path, symbol, responsibility, input, or output; trace direct/full chains, cycles, and isolated files.
- Explore classes, functions, methods, and cross-file calls at project or current-file scope.
- Follow function parameters through transformations, state writes, side effects, and returns, with a source line retained on every data node.
- Generate file roles, symbol contracts, file explanations, and a project-specific reading route with the selected model.
- Keep per-file AI conversations and restore their context.
- Generate prerequisites, simulate selected code, and visualize common tensor/shape transformations.
- Persist project structure, AI analysis, open files, and conversations in browser IndexedDB until explicitly deleted.
- Switch between Chinese/English and complete light/dark themes.

Project imports, static analysis, and project memory stay local by default. Code context is sent only when an AI action is explicitly requested.

## Quick start

Requirements:

- Node.js 20.12+
- npm
- Git for GitHub repository reads
- A working Codex CLI for the Codex subscription connection

```bash
cd code-atlas
npm ci
cp .env.example .env
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). Vite proxies `/api` to [http://localhost:3001](http://localhost:3001).

For a local ChatGPT/Codex session:

```bash
npx codex login
npm run dev
```

The model settings also support the OpenAI API and compatible Responses / Chat Completions services.

## Project layout

```text
code-atlas/
├── src/                    # React client
│   ├── components/         # Workspace, graphs, editor, guide, and settings
│   ├── hooks/              # Project state, loading, and interaction orchestration
│   ├── lib/                # Browser cache, import, search, and graph utilities
│   └── styles/             # Product-surface styles
├── server/
│   ├── app.js              # Express application and API composition root
│   ├── index.js            # Process entry point
│   ├── routes/             # Project, file, AI, and configuration endpoints
│   └── lib/                # Providers, GitHub access, cache, and analysis services
├── shared/analysis/        # Pure analysis shared by browser and server
├── public/                 # Brand assets and web metadata
├── data/                   # Local runtime configuration/cache (ignored)
└── docs/ARCHITECTURE.md    # Module boundaries and data flow
```

See [the architecture guide](docs/ARCHITECTURE.md) for the detailed boundaries.

## Commands

```bash
npm run dev          # Start React and Express
npm run dev:client   # Start Vite only
npm run dev:server   # Start Express only
npm test             # Run Node tests
npm run build        # Build the production client
npm run check        # Test and build
npm start            # Serve the production build with Express
```

## Configuration

Create local configuration from the template:

```bash
cp .env.example .env
```

Important variables:

| Variable | Default | Purpose |
|---|---|---|
| `AI_PROVIDER` | `codex` | `codex`, `openai`, or `compatible` |
| `AI_BASE_URL` | Provider default | API root URL |
| `AI_API_KEY` | empty | OpenAI / compatible API key |
| `AI_MODEL` | empty | API model; empty uses the provider default |
| `AI_API_PROTOCOL` | automatic | `responses` or `chat-completions` |
| `CODEX_MODEL` | empty | Codex model; empty uses the subscription default |
| `CODEX_REASONING_EFFORT` | `low` | Codex reasoning effort |
| `CODEX_WORKSPACE_ROOT` | current directory | Codex workspace boundary |
| `CODEX_TIMEOUT_MS` | `180000` | Per-call Codex timeout |
| `AI_CORE_SELECTION` | `false` | Ask AI to validate core-file selection |
| `AI_AUTO_FILE_OVERVIEW` | `true` | Generate file roles automatically after Standard imports; can be disabled in model settings |
| `PORT` | `3001` | Express port |
| `CACHE_STORAGE` | `file` | Persistent `file` or process-only `memory` cache |
| `CODE_ATLAS_DATA_DIR` | `./data` | Server configuration and cache directory |
| `GITHUB_TOKEN` | empty | Raise GitHub API limits |
| `DEPENDENCY_MAX_FILES` | `1500` | GitHub dependency-analysis file limit |
| `GITHUB_MIRROR_URL` | `ghfast.top` | GitHub archive mirror prefix; empty connects directly |

`.env`, `data/`, `node_modules/`, `dist/`, and logs are ignored. `data/config.json` may contain an API key or GitHub token and must not be committed or distributed.

## Containers

```bash
cp .env.example .env
docker compose up --build
```

The container serves the client and API at [http://localhost:3001](http://localhost:3001) and writes runtime state to the host `data/` directory. Container deployments normally use OpenAI or compatible API credentials because the Codex subscription mode depends on a local login session.

## Import limits

Local imports skip secrets, dependency folders, and build output by default. Current limits are 3,000 project files, 400 KB per text file, 6 MB total text, and 25 MB per ZIP. ZIP traversal and paths outside the project root are rejected.

Static analysis never executes the imported project. Runtime reflection, dynamic loading, and complex build aliases can remain unresolved.

## License

[MIT](LICENSE)
