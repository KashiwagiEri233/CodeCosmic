import { AppError } from "./api";

export interface FriendlyError {
  title: string;
  detail?: string;
  code?: string;
  needsSettings?: boolean;
}

const MESSAGES: Record<string, Omit<FriendlyError, "detail" | "code">> = {
  NO_MODEL_CONFIGURED: {
    title: "尚未连接 AI 模型，请先在设置中选择模型并填写密钥。",
    needsSettings: true,
  },
  LLM_NOT_CONFIGURED: {
    title: "尚未连接 AI 模型，请先在设置中选择模型并填写密钥。",
    needsSettings: true,
  },
  AGENT_PROVIDER_ERROR: { title: "AI 服务暂时无法响应，请检查网络连接或密钥后重试。" },
  LLM_REQUEST_FAILED: { title: "AI 服务暂时无法响应，请检查网络连接或密钥后重试。" },
  AGENT_EXECUTION_FAILED: { title: "回答过程中出现问题，请稍后重试。" },
  NO_ASSISTANT_MESSAGE: { title: "这次没有得到回答，请换个问法再试一次。" },
  AGENT_ABORTED: { title: "已停止回答。" },
  EMPTY_PROMPT: { title: "请输入问题。" },
  WORKSPACE_PATH_OUT_OF_BOUNDS: { title: "无法访问当前项目文件夹以外的内容。" },
  ANALYSIS_CANCELLED: { title: "架构分析已取消。" },
  ANALYSIS_FAILED: { title: "架构分析未能完成。" },
  GRAPH_VALIDATION_FAILED: { title: "未能生成可靠的架构图。" },
  LLM_EMPTY_RESPONSE: { title: "AI 服务没有返回内容，请稍后重试。" },
  BRIDGE_UNAVAILABLE: { title: "桌面服务不可用，请在 CodeCosmic 应用中打开。" },
};

const BY_NAME: Record<string, string> = {
  WorkspaceNotFoundError: "项目已关闭或不存在，请重新打开文件夹。",
  WorkspaceFileError: "无法读取或写入该文件。",
  WorkspaceSecurityError: "无法访问当前项目文件夹以外的内容。",
};

export function toFriendlyError(error: unknown, fallback = "操作未能完成，请重试。"): FriendlyError {
  if (error instanceof AppError) {
    const known = error.code ? MESSAGES[error.code] : undefined;
    if (known) return { ...known, detail: error.message, code: error.code };
    const byName = BY_NAME[error.originalName];
    if (byName) return { title: byName, detail: error.message, code: error.code };
    return { title: fallback, detail: error.message, code: error.code };
  }
  if (error instanceof Error) return { title: fallback, detail: error.message };
  return { title: fallback, detail: String(error) };
}

export function friendlyFromCode(code: string | undefined, detail?: string, fallback = "操作未能完成，请重试。"): FriendlyError {
  const known = code ? MESSAGES[code] : undefined;
  return known ? { ...known, detail, code } : { title: fallback, detail, code };
}
