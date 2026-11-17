import type { MermaidConfig } from "mermaid";

export function buildMermaidConfig(options?: {
  backgroundColor?: string;
  layout?: "elk" | "dagre";
}): MermaidConfig {
  const backgroundColor = options?.backgroundColor ?? "#f9fafc";
  const layout = options?.layout ?? "elk";

  return {
    startOnLoad: false,
    suppressErrorRendering: true,
    securityLevel: "antiscript",
    secure: ["securityLevel", "startOnLoad", "maxTextSize"],
    theme: "base",
    htmlLabels: false,
    layout,
    look: "classic",
    flowchart: {
      wrappingWidth: 220,
      curve: "linear",
      nodeSpacing: 46,
      rankSpacing: 56,
      padding: 15,
    },
    themeVariables: {
      background: backgroundColor,
      primaryColor: "#eef2ff",
      primaryBorderColor: "#334155",
      primaryTextColor: "#0f172a",
      lineColor: "#475569",
      secondaryColor: "#f8fafc",
      tertiaryColor: "#f1f5f9",
      clusterBkg: "#f8fafc",
      clusterBorder: "#cbd5e1",
      edgeLabelBackground: "#ffffff",
      fontFamily: "Inter, Segoe UI, PingFang SC, Microsoft YaHei, system-ui, sans-serif",
    },
    themeCSS: `
      .clickable > * {
        transform-box: fill-box;
        transform-origin: center;
        transition: transform 150ms cubic-bezier(0.23, 1, 0.32, 1), filter 150ms ease;
      }
      .clickable {
        cursor: pointer;
      }
      .clickable:hover > * {
        filter: brightness(0.95);
      }
      g.node.cc-selected > rect,
      g.node.cc-selected > polygon,
      g.node.cc-selected > circle,
      g.node.cc-selected > path {
        stroke: #5b5bf6 !important;
        stroke-width: 2.8px !important;
        filter: drop-shadow(0 0 8px rgba(91, 91, 246, 0.35));
      }
      g.node.cc-related > rect,
      g.node.cc-related > polygon,
      g.node.cc-related > circle,
      g.node.cc-related > path {
        stroke: #4f46e5 !important;
        stroke-width: 2.2px !important;
      }
      g.node.cc-highlighted > rect,
      g.node.cc-highlighted > polygon,
      g.node.cc-highlighted > circle,
      g.node.cc-highlighted > path {
        stroke: #5b5bf6 !important;
        stroke-width: 2.6px !important;
        filter: drop-shadow(0 0 10px rgba(91, 91, 246, 0.42));
      }
      g.node.cc-dimmed,
      g.cluster.cc-dimmed {
        opacity: 0.28;
      }
      path.cc-edge-active {
        stroke: #5b5bf6 !important;
        stroke-width: 2.5px !important;
        opacity: 1 !important;
      }
      path.cc-edge-dimmed {
        opacity: 0.22 !important;
      }
      g.edgeLabel.cc-edge-active {
        opacity: 1 !important;
        font-weight: 600;
      }
      g.edgeLabel.cc-edge-dimmed {
        opacity: 0.25 !important;
      }
    `,
  } satisfies MermaidConfig;
}

export const MERMAID_SVG_SANITIZE_OPTIONS = {
  USE_PROFILES: { html: true, svg: true, svgFilters: true },
  FORBID_TAGS: ["script"],
};
