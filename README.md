# CodeCosmic

CodeCosmic 是一款面向代码阅读与系统理解的轻量级桌面 IDE（Electron + React + TypeScript），将交互式项目架构图、代码编辑器与只读源码检索式 AI Agent 集成在同一工作台中，让开发者能够沿着架构关系快速定位并验证源码实现。

## 核心能力

- **工作区与源码编辑**
  - 支持打开本地代码仓库（内置示例仓库 [`sample-repos/ecommerce-mini`](sample-repos/ecommerce-mini)），提供文件树浏览、全文搜索与多标签源码编辑。
  - 集成 Monaco Editor 与文件脏状态管理，通过 `PathGuard` 约束所有文件读写严格限定在当前工作区目录边界内。

- **交互式架构图视图**
  - 支持离线静态依赖分析与基于 AI 模型的架构生成，可切换横向（`LR`）或纵向（`TB`）布局。
  - 工具栏支持在 **流程图**（Mermaid，支持缩放、拖拽、搜索过滤、悬停预览及 `PNG` / `SVG` 导出）与 **卡片图**（模块分组与卡片视图）之间切换。
  - 单击模块或依赖连线可查看节点详情、相关文件与代码依据/推断标记，并可直接点击 `evidencePath` 跳转对应源码；双击模块直接打开其源码。
  - 左侧可开关「项目架构概述」抽屉，展示结构说明、主要入口文件、模块列表与依赖关联清单；源码保存变更后会自动标记架构图需重新分析。

- **CodeCosmic Agent（只读源码问答助手）**
  - 基于 Pi Agent 运行时（`@earendil-works/pi-agent-core` / `@earendil-works/pi-coding-agent`），配备只读检索工具集（`read`、`grep`、`find`、`get_architecture_overview`、`get_node_details`、`highlight_graph`）。
  - 自动关联当前仓库、已选中架构模块与当前编辑文件上下文；支持渲染 Markdown（含 GFM 表格）与可点击的文内源码行号引用。
  - 回答底部提供可折叠展开的「源码引用」列表（区分已保存版本与未保存编辑器缓冲区内容），并支持一键在架构图中高亮定位相关模块。

- **安全与本地持久化**
  - Electron 窗口启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true` 与 `webSecurity: true`，并在渲染进程注入 CSP 策略。
  - 模型 API Key 仅存储于主进程并通过 Electron `safeStorage` 加密保存，不暴露至渲染进程。
  - 架构快照、最近工作区列表与会话数据持久化在系统应用数据目录（Windows: `%APPDATA%\CodeCosmic`，macOS: `~/Library/Application Support/CodeCosmic`，Linux: `~/.config/CodeCosmic`）。

## 环境要求

- **Node.js**: `>= 22.19.0`
- **npm**: 随 Node.js 22 附带

## 快速开始

```bash
# 安装依赖
npm install

# 启动开发环境（electron-vite dev）
npm run dev
```

构建与运行生产包预览：

```bash
npm run build
npm start
```

## 常用脚本与验证

```bash
# TypeScript 类型检查（主进程/preload/tests 与渲染进程双配置）
npm run typecheck

# 运行 Vitest 测试套件
npm test

# 监听模式运行测试
npm run test:watch

# 构建主进程、preload 与渲染进程产物（输出至 out/）
npm run build
```

Electron 启动冒烟测试（构建后执行）：

- Bash / zsh：
  ```bash
  CODECOSMIC_SMOKE_TEST=1 npx electron ./out/main/index.js
  ```
- PowerShell：
  ```powershell
  $env:CODECOSMIC_SMOKE_TEST='1'; npx electron ./out/main/index.js
  ```

启动并加载完成窗口后会输出 `CODECOSMIC_SMOKE_TEST_OK` 并自动退出。

## 快捷键速查

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl/Cmd + O` | 打开项目文件夹 |
| `Ctrl/Cmd + ,` | 打开 AI 模型设置 |
| `Ctrl/Cmd + S` | 保存当前文件 |
| `Ctrl/Cmd + Alt + S` | 保存所有已修改文件 |
| `Ctrl/Cmd + W` | 关闭当前标签页 |
| `Ctrl/Cmd + B` | 显示/隐藏左侧边栏 |
| `Ctrl/Cmd + Shift + E` | 切换到资源管理器 |
| `Ctrl/Cmd + Shift + F` | 聚焦全局搜索 |
| `Ctrl/Cmd + L` | 聚焦 Agent 输入框 |
| `Ctrl/Cmd + J` | 显示/隐藏 Agent 面板 |
| `Ctrl/Cmd + 1` | 切换到架构图标签页 |
| `Ctrl/Cmd + Tab` / `Shift + Tab` | 循环切换已打开标签页 |

## 项目结构

```text
.
├── .github/workflows/ci.yml   # GitHub Actions CI（Typecheck / Test / Build）
├── src/
│   ├── main/                  # Electron 主进程（工作区、持久化、分析器、Agent、IPC 与设置）
│   ├── preload/               # 受控 Preload IPC 桥接
│   ├── renderer/              # React 前端界面（架构图、Monaco 编辑器、Agent 面板）
│   └── shared/                # 主/渲染进程共享类型定义、图表编译与 IPC 契约
├── sample-repos/
│   └── ecommerce-mini/        # 内置示例 TypeScript 仓库
├── tests/                     # Vitest 单元测试与集成测试
├── electron.vite.config.ts    # electron-vite 构建配置
├── tsconfig.json              # 主进程 / Preload / 后端测试 TypeScript 配置
├── tsconfig.web.json          # 渲染进程 TypeScript 配置
└── vitest.config.ts           # Vitest 测试配置
```

## CI 检查

仓库配置了 GitHub Actions 工作流 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)，在 `main` 分支的 `push`、`pull_request` 以及手动 `workflow_dispatch` 时自动并行执行以下检查：

- **Typecheck**: `npm run typecheck`（执行 `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.web.json`）
- **Test**: `npm test`
- **Build**: `npm run build`
