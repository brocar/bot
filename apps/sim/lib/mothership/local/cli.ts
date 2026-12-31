import { resolveEmbeddedCliCommand } from 'sim/embed'
import { z } from 'zod'
import { cliCommandToolName } from '@/lib/mothership/agent-cli/approval'
import { AgentCliCliInvocation, type AgentCliRequest } from '@/lib/mothership/generated/agent-cli'

const COMMAND_GROUPS = new Set([
  'blocks',
  'cli',
  'files',
  'issues',
  'knowledge',
  'logs',
  'tables',
  'tools',
  'workflows',
])

/** Only CLI arguments come from the model. Chat supplies the workspace and identity. */
export const cliInput = z.strictObject({ args: AgentCliCliInvocation.shape.argv })

/** Semantic operations accept unknown keys but ignore raw canvas configuration. */
const workflowEdits = z.array(
  z.object({
    params: z
      .record(z.string(), z.unknown())
      .refine((params) => !('data' in params || 'subBlocks' in params || 'position' in params), {
        message:
          'Put block fields in params.inputs, not params.data or params.subBlocks. Omit params.position and use the default targeted layout.',
      })
      .optional(),
  })
)

/** Build the same request for the permission checkpoint and the embedded CLI handler. */
export function translateCli(args: Record<string, unknown>): {
  name: string
  displayName?: string
  params: Record<string, unknown>
} {
  const { args: argv } = cliInput.parse(args)
  if (argv.some((token) => /^(?:-[wP]|--(?:workspace|profile|endpoint)(?:=|$))/.test(token))) {
    throw new Error('Local sim_cli uses the current workspace and connection')
  }

  const command = resolveEmbeddedCliCommand(argv)
  const help = command === null && (argv.at(-1) === '--help' || argv.at(-1) === '-h')
  if (
    !help &&
    (!command ||
      !COMMAND_GROUPS.has(command.path[0]) ||
      command.operations.includes('copyFileItems'))
  ) {
    throw new Error(
      'Unsupported local sim_cli command. Check the command and its flags with --help.'
    )
  }

  if (command?.operations.includes('applyWorkflowOperations')) {
    const index = argv.findIndex((token) => /^--operations(?:=|$)/.test(token))
    if (index >= 0) {
      const value =
        argv[index] === '--operations' ? argv[index + 1] : argv[index].slice('--operations='.length)
      if (value && !value.startsWith('@')) workflowEdits.parse(JSON.parse(value))
    }
  }

  const request: AgentCliRequest = { invocation: { kind: 'cli', argv } }
  return {
    name: 'sim_cli',
    displayName: cliCommandToolName(request),
    params: { args: argv, request },
  }
}
