import type { MermaidConfig } from "mermaid";
import type { ThemeColors } from "../../lib/theme";

export function buildMermaidConfig(options?: {
  backgroundColor?: string;
  layout?: "elk" | "dagre";
  colors?: ThemeColors;
}): MermaidConfig {
  const colors = options?.colors;
  const backgroundColor = options?.backgroundColor ?? colors?.bgCanvas ?? "#f6f4ee";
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
      primaryColor: colors?.diagramNode ?? "#f1ede2",
      primaryBorderColor: colors?.diagramNodeBorder ?? "#3a362f",
      primaryTextColor: colors?.textPrimary ?? "#1c1a17",
      textColor: colors?.textPrimary ?? "#1c1a17",
      titleColor: colors?.textPrimary ?? "#1c1a17",
      lineColor: colors?.diagramLine ?? "#6b655a",
      secondaryColor: colors?.bgCanvas ?? "#f6f4ee",
      tertiaryColor: colors?.bgApp ?? "#ebe7de",
      clusterBkg: colors?.diagramCluster ?? "#f1eee6",
      clusterBorder: colors?.diagramLineDashed ?? "#c3bba8",
      edgeLabelBackground: colors?.bgSurface ?? "#fbfaf6",
      fontFamily: "Segoe UI Variable Text, Segoe UI, PingFang SC, HarmonyOS Sans SC, Microsoft YaHei UI, system-ui, sans-serif",
    },
    themeCSS: `
      g.node > rect {
        rx: 8px;
        ry: 8px;
      }
      g.cluster > rect {
        rx: 10px;
        ry: 10px;
      }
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
        stroke: ${colors?.accent ?? "#1e6b52"} !important;
        stroke-width: 3px !important;
      }
      g.node.cc-related > rect,
      g.node.cc-related > polygon,
      g.node.cc-related > circle,
      g.node.cc-related > path {
        stroke: ${colors?.related ?? "#6f9c86"} !important;
        stroke-width: 2.2px !important;
      }
      g.node.cc-highlighted > rect,
      g.node.cc-highlighted > polygon,
      g.node.cc-highlighted > circle,
      g.node.cc-highlighted > path {
        stroke: ${colors?.mark ?? "#b7791f"} !important;
        stroke-width: 3px !important;
      }
      g.node.cc-dimmed,
      g.cluster.cc-dimmed {
        opacity: 0.28;
      }
      path.cc-edge-active {
        stroke: ${colors?.accent ?? "#1e6b52"} !important;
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
