import path from "node:path";
import { fileURLToPath } from "node:url";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  shell,
} from "electron";
import { APP_CHANNELS, type IpcEnvelope, type SaveSettingsRequest } from "../../shared/app.ts";
import { CodeCosmicBackend } from "../backend.ts";
import { registerIpcHandlers } from "../ipc/handlers.ts";
import { PersistenceService } from "../persistence/persistence-service.ts";
import { SettingsService } from "./settings-service.ts";

const mainDir = path.dirname(fileURLToPath(import.meta.url));

app.setName("CodeCosmic");
if (process.platform === "win32") {
  app.setAppUserModelId("com.codecosmic.ide");
}

let mainWindow: BrowserWindow | null = null;
let backend: CodeCosmicBackend | null = null;

function toEnvelopeError(error: unknown): IpcEnvelope<never> {
  if (error instanceof Error) {
    return {
      ok: false,
      error: {
        name: error.name,
        code: (error as { code?: string }).code,
        message: error.message,
      },
    };
  }
  return { ok: false, error: { name: "Error", message: String(error) } };
}

/** Wraps every handler so errors keep their `code` across the IPC boundary. */
function handleSafe(
  channel: string,
  listener: (event: Electron.IpcMainInvokeEvent, payload: any) => unknown,
): void {
  ipcMain.handle(channel, async (event, payload) => {
    if (!isTrustedSender(event)) {
      return toEnvelopeError(new Error("Untrusted sender."));
    }
    try {
      const data = await listener(event, payload ?? {});
      return { ok: true, data };
    } catch (error) {
      return toEnvelopeError(error);
    }
  });
}

function isTrustedSender(event: Electron.IpcMainInvokeEvent): boolean {
  return Boolean(mainWindow && event.sender === mainWindow.webContents);
}

function createWindow(): BrowserWindow {
  const isMac = process.platform === "darwin";
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: "CodeCosmic",
    backgroundColor: "#f6f7fb",
    titleBarStyle: "hidden",
    ...(isMac
      ? { trafficLightPosition: { x: 14, y: 12 } }
      : {
          titleBarOverlay: {
            color: "#f6f7fb",
            symbolColor: "#475569",
            height: 40,
          },
        }),
    webPreferences: {
      preload: path.join(mainDir, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  win.once("ready-to-show", () => win.show());

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    const current = win.webContents.getURL();
    if (url !== current) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url) && !url.startsWith(process.env.ELECTRON_RENDERER_URL ?? "\u0000")) {
        void shell.openExternal(url);
      }
    }
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(mainDir, "../renderer/index.html"));
  }

  return win;
}

async function bootstrap(): Promise<void> {
  nativeTheme.themeSource = "light";

  const dataDir = new PersistenceService().dataDir;
  const agentDir = path.join(dataDir, "pi-agent");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(agentDir, { recursive: true });

  const modelRuntime = await ModelRuntime.create({
    authPath: path.join(agentDir, "auth.json"),
    modelsPath: path.join(agentDir, "models.json"),
    refreshOnCreate: false,
  });

  const settings = new SettingsService(dataDir, modelRuntime);
  await settings.load();

  backend = new CodeCosmicBackend({
    dataDir,
    modelRuntime,
    securityLogger: {
      warn: (event) => console.warn("[security]", JSON.stringify(event)),
    },
  });

  registerIpcHandlers(
    {
      handle: (channel, listener) =>
        handleSafe(channel, (event, payload) => listener(event, payload)),
      removeHandler: (channel) => ipcMain.removeHandler(channel),
    },
    backend,
    (channel, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, payload);
      }
    },
  );

  handleSafe(APP_CHANNELS.SELECT_FOLDER, async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: "打开文件夹",
      buttonLabel: "打开",
      properties: ["openDirectory"],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  handleSafe(APP_CHANNELS.GET_SETTINGS, () => settings.get());
  handleSafe(APP_CHANNELS.SAVE_SETTINGS, (_e, req: SaveSettingsRequest) =>
    settings.save(req),
  );
  handleSafe(APP_CHANNELS.LIST_MODELS, () => settings.listModels());
  handleSafe(APP_CHANNELS.REVEAL_IN_FOLDER, (_e, req: { workspaceId: string; path?: string }) => {
    const info = backend!.workspace.getWorkspaceRecord(req.workspaceId);
    const root = info.realRootPath;
    const target = req.path ? path.resolve(root, req.path) : root;
    const rel = path.relative(root, target);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error("Path is outside of the workspace.");
    }
    shell.showItemInFolder(target);
    return true;
  });
  handleSafe(APP_CHANNELS.GET_PLATFORM, () => ({
    platform: process.platform,
    versions: {
      electron: process.versions.electron ?? "",
      chrome: process.versions.chrome ?? "",
      node: process.versions.node ?? "",
      app: app.getVersion(),
    },
  }));

  mainWindow = createWindow();
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  if (process.env.CODECOSMIC_SMOKE_TEST === "1") {
    mainWindow.webContents.once("did-finish-load", () => {
      console.log("CODECOSMIC_SMOKE_TEST_OK");
      setTimeout(() => app.quit(), 200);
    });
  }
}

app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

app.whenReady().then(bootstrap).catch((error) => {
  console.error("Failed to start CodeCosmic", error);
  dialog.showErrorBox("CodeCosmic 启动失败", error instanceof Error ? error.message : String(error));
  app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && backend) {
    mainWindow = createWindow();
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  backend?.dispose();
});
