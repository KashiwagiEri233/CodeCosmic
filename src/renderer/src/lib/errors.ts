import { AppError } from "./api";

export interface FriendlyError {
  title: string;
  detail?: string;
  code?: string;
  needsSettings?: boolean;
}

const MESSAGES: Record<string, Omit<FriendlyError, "code">> = {
  NO_MODEL_CONFIGURED: {
    title: "尚未配置 AI 模型",
    detail: "请先在设置中选择服务提供方与模型，并填写访问密钥。",
    needsSettings: true,
  },
  LLM_NOT_CONFIGURED: {
    title: "尚未配置 AI 模型",
    detail: "请先在设置中选择服务提供方与模型，并填写访问密钥。",
    needsSettings: true,
  },
  AGENT_PROVIDER_ERROR: {
    title: "AI 服务暂时无法响应",
    detail: "请检查网络连接或访问密钥是否有效后再试。",
  },
  LLM_REQUEST_FAILED: {
    title: "AI 服务暂时无法响应",
    detail: "请检查网络连接或访问密钥是否有效后再试。",
  },
  AGENT_EXECUTION_FAILED: {
    title: "回答未能完成",
    detail: "请稍后重试，或换一种方式提问。",
  },
  NO_ASSISTANT_MESSAGE: {
    title: "本次未收到有效回答",
    detail: "请稍后重试，或换个问法再试一次。",
  },
  AGENT_ABORTED: { title: "已停止生成回答" },
  EMPTY_PROMPT: { title: "请输入要提问的内容" },
  WORKSPACE_PATH_OUT_OF_BOUNDS: {
    title: "无法访问项目文件夹以外的路径",
    detail: "出于安全保护，仅支持访问当前已打开项目内的文件。",
  },
  ANALYSIS_CANCELLED: { title: "已取消架构分析" },
  ANALYSIS_FAILED: {
    title: "架构分析未能完成",
    detail: "请确认项目文件夹可正常读取后重试。",
  },
  GRAPH_VALIDATION_FAILED: {
    title: "未能生成完整的架构图",
    detail: "请点击重试再次分析项目结构。",
  },
  LLM_EMPTY_RESPONSE: {
    title: "AI 服务未返回内容",
    detail: "请稍后重试。",
  },
  NO_SNAPSHOT_TO_SAVE: {
    title: "暂无可保存的架构分析",
    detail: "请先完成项目架构分析后再保存。",
  },
  BRIDGE_UNAVAILABLE: {
    title: "桌面服务不可用",
    detail: "请在 CodeCosmic 桌面应用中打开。",
  },
  MISSING_PROVIDER_NAME: {
    title: "请填写提供商名称",
  },
  INVALID_PROVIDER_API: {
    title: "请选择有效的接口协议",
  },
  INVALID_PROVIDER_BASE_URL: {
    title: "接口地址格式不正确",
    detail: "请输入有效的 http:// 或 https:// 接口地址。",
  },
  MISSING_PROVIDER_MODELS: {
    title: "请至少添加一个模型 ID",
  },
  PROVIDER_ID_CONFLICT: {
    title: "提供商标识冲突",
    detail: "该标识与内置提供商重名，请更换提供商名称。",
  },
  PROVIDER_MODELS_FETCH_FAILED: {
    title: "无法获取模型列表",
    detail: "请检查接口地址、接口协议、网络连接和 API 密钥；也可以继续手动添加模型。",
  },
};

const BY_NAME: Record<string, Omit<FriendlyError, "code">> = {
  WorkspaceNotFoundError: {
    title: "项目已关闭或路径不存在",
    detail: "请重新选择并打开本地项目文件夹。",
  },
  WorkspaceFileError: {
    title: "无法读取或保存该文件",
    detail: "请确认文件存在且具有读写权限。",
  },
  WorkspaceSecurityError: {
    title: "无法访问项目文件夹以外的路径",
    detail: "出于安全保护，仅支持访问当前已打开项目内的文件。",
  },
};

export function toFriendlyError(error: unknown, fallback = "操作未能完成，请重试。"): FriendlyError {
  if (error instanceof AppError) {
    const known = error.code ? MESSAGES[error.code] : undefined;
    if (known) return { ...known, code: error.code };
    const byName = BY_NAME[error.originalName];
    if (byName) return { ...byName, code: error.code };
    return { title: fallback, code: error.code };
  }
  return { title: fallback };
}

export function friendlyFromCode(
  code: string | undefined,
  fallback = "操作未能完成，请重试。",
): FriendlyError {
  const known = code ? MESSAGES[code] : undefined;
  return known ? { ...known, code } : { title: fallback, code };
}
