// `?raw` embeds the resource in the main-process bundle, including production
// builds; the Agent never reads or writes a skill inside the user's workspace.
import explainBusinessFlow from "./skills/explain-business-flow/SKILL.md?raw";

export interface BuiltinAgentSkill {
  name: string;
  description: string;
  /** Read-only Markdown instructions shipped with CodeCosmic. */
  content: string;
}

/** Catalog metadata is small enough to include in every Agent system prompt. */
export const BUILTIN_AGENT_SKILLS: ReadonlyArray<
  Omit<BuiltinAgentSkill, "content">
> = [
  {
    name: "explain-business-flow",
    description:
      "用用户操作顺序解释软件业务流程、代码审查发现和变更影响。适用于用户问流程怎么走、某个问题什么意思、在哪一步发生、会不会阻断，或要求对照修改前后的业务行为。",
  },
];

const SKILL_CONTENT: Readonly<Record<string, string>> = {
  "explain-business-flow": explainBusinessFlow,
};

export function loadBuiltinAgentSkill(name: string): BuiltinAgentSkill | null {
  const skill = BUILTIN_AGENT_SKILLS.find((candidate) => candidate.name === name);
  const content = SKILL_CONTENT[name];
  if (!skill || !content) return null;
  return { ...skill, content };
}
