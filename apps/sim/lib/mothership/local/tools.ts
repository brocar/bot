import type { ChatCompletionTool } from 'openai/resources/chat/completions'
import { z } from 'zod'
import { CodeLanguage } from '@/lib/execution/languages'
import { cliCommandToolName } from '@/lib/mothership/agent-cli/approval'
import { AgentCliCliInvocation, type AgentCliRequest } from '@/lib/mothership/generated/agent-cli'
import { RunCode } from '@/lib/mothership/generated/tool-catalog-v1'

const cliInput = z.strictObject({ args: AgentCliCliInvocation.shape.argv })
const codeInput = z.strictObject({
  code: z.string().regex(/\S/, 'Provide non-empty code'),
  language: z.enum(CodeLanguage).optional(),
})

/** Model-facing inputs only. Chat supplies the execution scope and worker. */
export const localTools: ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'sim_cli',
      description:
        'List workflows in the current workspace or show CLI help. Omit the sim executable.',
      parameters: z.toJSONSchema(cliInput),
    },
  },
  {
    type: 'function',
    function: {
      name: RunCode.id,
      description: 'Run JavaScript (default), Python, or Bash in the Chat execution environment.',
      parameters: z.toJSONSchema(codeInput),
    },
  },
]

/** Guidance for the local Chat system prompt. */
export const localToolInstructions = `Use sim_cli with {"args":["workflows","list"]} to list workflows. Append "--help" for options. Use run_code for requested code execution, not to bypass CLI restrictions. Return a value in JavaScript, set __sim_result__ in Python, or print to stdout in shell.`

/** Build the executable call before Chat checks approval; the display name is never a handler. */
export function translateLocalTool(
  name: string,
  args: Record<string, unknown>
): { name: string; displayName?: string; params: Record<string, unknown> } {
  if (name === RunCode.id) return { name, params: codeInput.parse(args) }
  if (name !== 'sim_cli') throw new Error('Unsupported local Chat tool')

  const { args: argv } = cliInput.parse(args)
  // Embedded CLI ignores these overrides; reject them rather than report on the wrong workspace.
  if (argv.some((token) => /^(?:-[wP]|--(?:workspace|profile|endpoint)(?:=|$))/.test(token))) {
    throw new Error('Local sim_cli uses the current workspace and connection')
  }
  const request: AgentCliRequest = { invocation: { kind: 'cli', argv } }
  const displayName = cliCommandToolName(request)
  // Help never dispatches a command, so the embedded parser returns no command name.
  const command = ['workflows', 'list']
  const help =
    (argv.at(-1) === '--help' || argv.at(-1) === '-h') &&
    argv.slice(0, -1).every((token, index) => token === command[index])
  const list =
    displayName === 'cli_workflows_list' && command.every((token, i) => argv[i] === token)
  if (!help && !list) {
    throw new Error('Local sim_cli supports only workflows list and help')
  }
  return { name, displayName, params: { args: argv, request } }
}
