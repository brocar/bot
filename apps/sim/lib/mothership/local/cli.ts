import { resolveEmbeddedCliCommand } from 'sim/embed'
import { z } from 'zod'
import { cliCommandToolName } from '@/lib/mothership/agent-cli/approval'
import { AgentCliCliInvocation, type AgentCliRequest } from '@/lib/mothership/generated/agent-cli'

const COMMAND_GROUPS = new Set([
  'blocks',
  'cli',
  'files',
  'knowledge',
  'logs',
  'tables',
  'tools',
  'workflows',
])

/** Only CLI arguments come from the model. Chat supplies the workspace and identity. */
export const cliInput = z.strictObject({ args: AgentCliCliInvocation.shape.argv })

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

  const request: AgentCliRequest = { invocation: { kind: 'cli', argv } }
  return {
    name: 'sim_cli',
    displayName: cliCommandToolName(request),
    params: { args: argv, request },
  }
}
