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
import {
  APP_CHANNELS,
  type CompleteOnboardingRequest,
  type DeleteProviderRequest,
  type FetchProviderModelsRequest,
  type IpcEnvelope,
  isCustomProviderApi,
  isThemeId,
  type SaveProviderRequest,
  type SaveSettingsRequest,
  type SetThemeRequest,
  THEME_CHROME,
  type ThemeId,
} from "../../shared/app.ts";
import { CodeCosmicBackend } from "../backend.ts";
import { registerIpcHandlers } from "../ipc/handlers.ts";
import { PersistenceService } from "../persistence/persistence-service.ts";
import { fetchProviderModels } from "./provider-models.ts";
import { SettingsService } from "./settings-service.ts";

const mainDir = path.dirname(fileURLToPath(import.meta.url));
/** Matches `.titlebar` (40px) cleanly in the frameless shell. */
const TITLEBAR_OVERLAY_HEIGHT = 40;

app.setName("CodeCosmic");
if (process.platform === "win32") {
  app.setAppUserModelId("com.codecosmic.ide");
}

let mainWindow: BrowserWindow | null = null;
let backend: CodeCosmicBackend | null = null;
let settingsService: SettingsService | null = null;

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

function applyWindowTheme(win: BrowserWindow | null, theme: ThemeId): void {
  const chrome = THEME_CHROME[theme];
  nativeTheme.themeSource = chrome.dark ? "dark" : "light";
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(chrome.bgApp);
  if (process.platform !== "darwin" && typeof win.setTitleBarOverlay === "function") {
    try {
      win.setTitleBarOverlay({
        color: chrome.bgApp,
        symbolColor: chrome.symbolColor,
        height: TITLEBAR_OVERLAY_HEIGHT,
      });
    } catch {
      // Window Controls Overlay may be unavailable on some window managers.
    }
  }
}

function createWindow(theme: ThemeId): BrowserWindow {
  const isMac = process.platform === "darwin";
  const chrome = THEME_CHROME[theme];
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: "CodeCosmic",
    backgroundColor: chrome.bgApp,
    titleBarStyle: "hidden",
    ...(isMac
      ? { trafficLightPosition: { x: 14, y: 12 } }
      : {
          titleBarOverlay: {
            color: chrome.bgApp,
            symbolColor: chrome.symbolColor,
            height: TITLEBAR_OVERLAY_HEIGHT,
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

function openMainWindow(theme: ThemeId): BrowserWindow {
  const win = createWindow(theme);
  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });
  mainWindow = win;
  return win;
}

async function bootstrap(): Promise<void> {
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
  settingsService = settings;

  const initialTheme = settings.getTheme();
  nativeTheme.themeSource = THEME_CHROME[initialTheme].dark ? "dark" : "light";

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
  handleSafe(APP_CHANNELS.SAVE_PROVIDER, (_e, req: SaveProviderRequest) =>
    settings.saveProvider(req),
  );
  handleSafe(APP_CHANNELS.DELETE_PROVIDER, (_e, req: DeleteProviderRequest) =>
    settings.deleteProvider(req.id),
  );
  handleSafe(APP_CHANNELS.OPEN_CONFIG_FILE, async () => {
    const filePath = await settings.ensurePersistedFile();
    const err = await shell.openPath(filePath);
    if (err) {
      shell.showItemInFolder(filePath);
    }
    return true;
  });
  handleSafe(APP_CHANNELS.SET_THEME, async (_e, req: SetThemeRequest) => {
    if (!isThemeId(req?.theme)) {
      throw new Error("Invalid theme.");
    }
    const theme = await settings.setTheme(req.theme);
    applyWindowTheme(mainWindow, theme);
    return theme;
  });
  handleSafe(APP_CHANNELS.COMPLETE_ONBOARDING, (_e, req: CompleteOnboardingRequest) =>
    settings.setOnboardingCompleted(req?.completed ?? true),
  );
  handleSafe(APP_CHANNELS.LIST_MODELS, () => settings.listModels());
  handleSafe(APP_CHANNELS.FETCH_PROVIDER_MODELS, async (_e, req: FetchProviderModelsRequest) => {
    if (!req || typeof req.baseUrl !== "string" || !isCustomProviderApi(req.api)) {
      throw new Error("请填写有效的接口地址并选择接口协议。");
    }
    return fetchProviderModels({
      baseUrl: req.baseUrl,
      api: req.api,
      apiKey: settings.getProviderApiKey(req.id, req.apiKey),
    });
  });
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

  const win = openMainWindow(initialTheme);

  if (process.env.CODECOSMIC_SMOKE_TEST === "1") {
    win.webContents.once("did-finish-load", () => {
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
  if (BrowserWindow.getAllWindows().length === 0 && backend && settingsService) {
    openMainWindow(settingsService.getTheme());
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
