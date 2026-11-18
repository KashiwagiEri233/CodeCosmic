# AGENTS.md

Guidelines for coding agents working in **CodeCosmic**.

## Project Architecture & Module Boundaries

CodeCosmic is an Electron + React + TypeScript desktop IDE built around workspace exploration, architecture visualization, source editing, and a read-only source-citing AI Agent.

- **`src/shared/`**: Types, IPC contracts, and shared diagram compilation logic (`app.ts`, `ipc.ts`, `graph.ts`, `workspace.ts`, `agent.ts`, `diagram-compiler.ts`). Must remain runtime-agnostic (no Node-only or DOM-only imports) and satisfy **both** `tsconfig.json` (`NodeNext`) and `tsconfig.web.json` (`Bundler`).
- **`src/main/`**:
  - `app/main.ts` & `app/settings-service.ts`: Electron bootstrap, window security, native dialogs, encrypted API key storage via `safeStorage`, and `ModelRuntime` configuration. Never expose decrypted API keys over IPC (`AppSettings` exposes `hasApiKey: boolean` only).
  - `backend.ts`: Composes `PersistenceService`, `WorkspaceService`, `AnalyzerService`, and `CodeCosmicAgentService`.
  - `workspace/`: Workspace indexing, file search, file read/write, and `PathGuard` confinement. Every file system operation on user workspaces must go through `PathGuard` validation.
  - `analyzer/`: Repository scanning (`repository-context.ts`), static dependency extraction, and AI-assisted two-pass architecture synthesis + schema/evidence validation.
  - `agent/`: Read-only Pi Agent integration (`@earendil-works/pi-agent-core`, `@earendil-works/pi-coding-agent`) with `codecosmic-tools.ts` (`read`, `grep`, `find`, `get_architecture_overview`, `get_node_details`, `highlight_graph`) and citation parsing. Keep agent tools strictly read-only.
  - `persistence/`: Atomic JSON persistence for architecture snapshots, recent workspaces, and Pi session directories under app data dir.
  - `ipc/handlers.ts`: Main-process IPC handlers wired through `handleSafe` error envelopes (`IpcEnvelope`).
- **`src/preload/index.ts`**: Minimal `contextBridge` (`window.codecosmic`) allowing only channels listed in `IPC_CHANNELS` and `APP_CHANNELS`. When adding a new channel, define it in `src/shared/`, register it in `src/main/`, and verify `INVOKE_CHANNELS` / `EVENT_CHANNELS` allowlisting works seamlessly.
- **`src/renderer/`**: React UI, Zustand store (`src/renderer/src/store/app.ts`), typed IPC client (`src/renderer/src/lib/api.ts`), Monaco editor components, Mermaid flowchart (`MermaidDiagram.tsx`) + module card graph (`CardDiagram.tsx`) + `NodeDetails.tsx` evidence inspector + `AgentPanel.tsx`.
- **`sample-repos/ecommerce-mini/`**: Fixture repository used by automated tests. Do not break its structure or symbols unless updating corresponding tests.
- **`ref/`**: Local gitignored reference materials. **Never modify files under `ref/`, and never import from `ref/` in `src/` or `tests/`.**

## Key Conventions & Test-Enforced Constraints

1. **User-facing Chinese UI copy (`tests/frontend-store-and-ui.test.ts`)**:
   - An automated test checks every Chinese string literal and JSX text node inside `src/renderer/` against `forbiddenUiPatterns` (`/prompt/i`, `/实现方案/`, `/内部技术/`, `/\bLLM\b/`, `/\bIPC\b/`, `/\bMonaco\b/`, `/\bReact\s*Flow\b/i`, `/\bGitDiagram\b/i`, `/\bAST\b/`).
   - Keep all UI labels, tooltips, and user-facing error messages (`src/renderer/src/lib/errors.ts`) free of internal implementation jargon.
2. **TypeScript module resolution**:
   - `tsconfig.json` uses `moduleResolution: "NodeNext"` with `allowImportingTsExtensions: true` and `noEmit: true` for `src/main/`, `src/preload/`, `src/shared/`, and backend tests. Keep explicit `.ts` extensions on relative imports in main/preload/shared.
   - `tsconfig.web.json` uses `moduleResolution: "Bundler"` with `@renderer/*` and `@shared/*` path aliases for `src/renderer/src/` and `tests/frontend-store-and-ui.test.ts`.
3. **Security & Rendering Hygiene**:
   - Maintain `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, and the CSP policy in `electron.vite.config.ts`.
   - Mermaid SVG markup rendered in `MermaidDiagram.tsx` must stay sanitized with DOMPurify and `stripUnsafeMermaidLinks`.
   - In SVG pointer handlers (`MermaidDiagram.tsx`), only capture pointers after drag distance exceeds click threshold so click/double-click on nodes and edges keeps resolving accurately.
   - Inside narrow flex sidebars (`AgentPanel`), maintain `min-inline-size: 0` on flex items and keep Markdown tables inside `.chat-table-wrap` so wide content never pushes surrounding prose off-screen.

## Verification & CI

GitHub Actions CI (`.github/workflows/ci.yml`) runs `typecheck`, `test`, and `build` on Node.js 22 (`engines.node >= 22.19.0`):

```bash
npm run typecheck   # tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.web.json
npm test            # vitest run (tests/*.test.ts)
npm run build       # electron-vite build
```

When modifying Electron main, preload, or renderer runtime behavior, also run the packaged smoke test after `npm run build`:

- PowerShell: `$env:CODECOSMIC_SMOKE_TEST='1'; npx electron ./out/main/index.js`
- Bash / zsh: `CODECOSMIC_SMOKE_TEST=1 npx electron ./out/main/index.js`

Expect `CODECOSMIC_SMOKE_TEST_OK` on stdout and exit code `0`.
