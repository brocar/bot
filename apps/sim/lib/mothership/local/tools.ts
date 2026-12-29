import type { ChatCompletionTool } from 'openai/resources/chat/completions'
import { z } from 'zod'
import { LoadSkill, RunCode, RunFunction } from '@/lib/mothership/generated/tool-catalog-v1'
import { cliInput, translateCli } from '@/lib/mothership/local/cli'
import { codeInput, codeInstructions, functionInput } from '@/lib/mothership/local/code'
import { loadSkill, skillInput, skillInstructions } from '@/lib/mothership/local/skills'

function tool(name: string, description: string, schema: z.ZodType): ChatCompletionTool {
  return {
    type: 'function',
    function: { name, description, parameters: z.toJSONSchema(schema, { io: 'input' }) },
  }
}

/** Model-facing inputs only. Chat supplies the execution scope and worker. */
export const localTools = [
  tool(LoadSkill.id, 'Load task instructions before working with workspace resources.', skillInput),
  tool(
    'sim_cli',
    'Run a Sim CLI command in the current workspace. Omit the sim executable.',
    cliInput
  ),
  tool(
    RunCode.id,
    'Run JavaScript, Python or shell code in the selected execution environment.',
    codeInput
  ),
  tool(
    RunFunction.id,
    'Run code with declared input resources and output files or table.',
    functionInput
  ),
]

/** Guidance for the local Chat system prompt. */
export const localToolInstructions = `${skillInstructions}
Use sim_cli with an argument array, for example {"args":["workflows","list"]}. Use cli search and --help to discover commands for blocks, files, knowledge, logs, tables, tools and workflows. Only make changes requested by the user. Prefer workspace tools over code. Never bypass approvals or restrictions using code. If a call fails, correct the arguments or explain the blocker. Verify writes before reporting success.
${codeInstructions}`

const argumentsSchema = z.record(z.string(), z.unknown())

/** Only static skills resolve inline. Workspace actions always go through Sim's checkpoint. */
export function translateLocalTool(name: string, raw: string) {
  const args = argumentsSchema.parse(JSON.parse(raw))
  if (name === LoadSkill.id) {
    const params = skillInput.parse(args)
    return { name, params, content: loadSkill(params) }
  }
  if (name === 'sim_cli') return translateCli(args)
  if (name === RunCode.id) return { name, params: codeInput.parse(args) }
  if (name === RunFunction.id) return { name, params: functionInput.parse(args) }
  throw new Error('Unsupported local Chat tool')
}
