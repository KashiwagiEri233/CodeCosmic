import type { AnalysisStage } from "@shared/graph";

export function stageLabel(stage: AnalysisStage | undefined): string {
  switch (stage) {
    case "cached":
      return "正在载入上次的分析结果";
    case "scanning":
      return "正在读取项目文件";
    case "explanation_sent":
    case "explanation":
    case "explanation_chunk":
      return "正在梳理项目概况";
    case "graph_sent":
    case "graph":
      return "正在生成架构图";
    case "graph_retry":
      return "正在完善架构图";
    case "complete":
      return "分析完成";
    case "started":
    default:
      return "正在准备分析";
  }
}

export const ANALYSIS_STEPS: Array<{ label: string; stages: AnalysisStage[] }> = [
  { label: "读取项目文件", stages: ["started", "cached", "scanning"] },
  { label: "梳理模块关系", stages: ["explanation_sent", "explanation", "explanation_chunk"] },
  { label: "生成架构图", stages: ["graph_sent", "graph", "graph_retry", "complete"] },
];
