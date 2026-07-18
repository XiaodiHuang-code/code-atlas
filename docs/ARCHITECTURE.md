# Code Atlas architecture

## Design goals

Code Atlas is a local-first desktop-style web application. Its architecture follows four constraints:

1. Import and static analysis stay local.
2. Browser code never reads server secrets or provider credentials.
3. Client and server share only pure analysis modules with no browser or Node side effects.
4. Every exposed server route corresponds to a visible product capability.
5. Review comments are read-only annotations; review actions never mutate imported source.

## Runtime flow

```text
Local directory / ZIP / GitHub repository
                    │
                    ▼
          project import and filtering
                    │
          ┌─────────┴─────────┐
          ▼                   ▼
  dependency analysis   symbol-call analysis
          │                   │
          └─────────┬─────────┘
                    ▼
      React workspace + IndexedDB memory
                    │
          explicit AI action only
                    ▼
       Express provider abstraction
                    │
       Codex / OpenAI / compatible API
```

## Module boundaries

### `src/` — browser client

- `App.jsx` composes the application shell and primary workspace surfaces.
- `hooks/useAppState.js` owns workspace-level product state.
- `hooks/useAppActions.js` orchestrates imports, persistence, file loading, graph construction, and AI actions.
- `components/` owns rendering and component-local interaction state.
- `components/ReviewSidebar.jsx` renders manual and AI review threads anchored to source lines.
- `lib/projectCache.js` is the browser IndexedDB boundary.
- `lib/reviewThreads.js` normalizes, sorts, and reconciles persisted review anchors when file content changes.
- `api.js` is the only HTTP boundary used by the client.

The client may import `shared/analysis`, but it must not import from `server/`.

### `server/` — local service

- `app.js` composes middleware and API routers.
- `index.js` only starts the HTTP process.
- `routes/` validates HTTP input and delegates to services.
- `lib/providers/` isolates provider-specific transport.
- `lib/ai.js` selects the active provider.
- `lib/aiResponse.js` normalizes structured and streaming responses.
- `lib/cache.js` persists analysis results in the configured cache storage.
- GitHub access, import, dependency analysis, overviews, guides, and prerequisites are implemented as focused services.

The server may import `shared/analysis`, but it must not import browser components or hooks.

### `shared/analysis/` — pure shared code

Shared analysis accepts values and returns values. It must not access the DOM, HTTP, environment variables, credentials, or the filesystem. This keeps browser fallback analysis and full server analysis consistent without coupling the server to the React source tree.

### `data/` — runtime state

- `config.json` stores the local provider configuration written by the settings UI.
- `cache.json` stores server-side AI analysis cache entries.

The directory is ignored by Git and may contain credentials. Browser project memory is separate and remains in IndexedDB.

## API surface

```text
GET  /health
GET  /api/search
GET  /api/search/trending
GET  /api/repo/code
GET  /api/repo/dependencies
POST /api/repo/local
GET  /api/file/content
POST /api/file/explain
POST /api/file/prerequisites
DELETE /api/file/overview-cache
POST /api/chat/code
POST /api/review/file
POST /api/review/reply
GET|POST /api/config/ai
GET|POST /api/config/models
GET  /api/config/status
```

`POST /api/review/file` returns structured findings for a file or selected line range. `POST /api/review/reply` revalidates the source anchor and streams an AI follow-up for an existing thread.

## Verification contract

`npm run check` is the minimum release gate. It runs the static-analysis/provider/unit/API-surface tests and then creates the production Vite bundle. Production serving and Docker should additionally be smoke-tested through `/health` and the root HTML response.
