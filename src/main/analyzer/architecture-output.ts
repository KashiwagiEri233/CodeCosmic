import { z } from "zod";
import { diagramGraphSchema, type DiagramGraph } from "../../shared/graph.ts";

export const architectureGraphSchema = z.object({
  groups: z
    .array(
      diagramGraphSchema.shape.groups.element.pick({ id: true, label: true }),
    )
    .max(10),
  nodes: z
    .array(
      diagramGraphSchema.shape.nodes.element.omit({
        type: true,
        description: true,
      }),
    )
    .min(1)
    .max(34),
  edges: z
    .array(diagramGraphSchema.shape.edges.element.omit({ description: true }))
    .max(48),
});

export const architectureOutputSchema = z.object({
  explanation: z.string().trim().min(1),
  graph: architectureGraphSchema,
});

export type ArchitectureOutput = z.infer<typeof architectureOutputSchema>;

export function expandArchitectureGraph(
  graph: z.infer<typeof architectureGraphSchema>,
): DiagramGraph {
  return {
    groups: graph.groups.map((group) => ({ ...group, description: null })),
    nodes: graph.nodes.map((node) => ({
      ...node,
      type: "component",
      description: null,
    })),
    edges: graph.edges.map((edge) => ({ ...edge, description: null })),
  };
}

export function extractJsonFromModelText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced) return fenced[1]!.trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}
