import { OrchestrationError } from '@/lib/core/orchestration/types'
import { observePrivateFile } from '@/lib/mothership/agent-cli/engines/observe-private-file'
import type { AgentCliFlags, AgentCliRuntime } from '@/lib/mothership/agent-cli/types'
import { readChatSandboxFile } from '@/lib/mothership/chat/application/read-sandbox-file'

/** Absolute sandbox paths name the chat's scratch filesystem, never a workspace file. */
export function isScratchReference(reference: string): boolean {
  return reference.startsWith('/tmp/') || reference.startsWith('/home/user/')
}

/** The authorized scratch snapshot never becomes a workspace file or resource-panel entry. */
export async function readScratchFile(
  reference: string,
  runtime: AgentCliRuntime,
  flags: AgentCliFlags,
  options: { maxBytes?: number; offset?: number; limit?: number }
) {
  if (!runtime.principal || !runtime.chatId)
    throw new OrchestrationError('unauthorized', 'Scratch reads require an authenticated chat')
  const principal = runtime.chatPrincipal ?? runtime.principal
  const chatId = runtime.chatId
  const read = () =>
    readChatSandboxFile.execute({
      principal,
      input: {
        chatId,
        ...(runtime.chatOrganizationId
          ? { organizationId: runtime.chatOrganizationId }
          : { workspaceId: runtime.workspaceId }),
        path: reference,
        maxBytes: options.maxBytes,
        signal: runtime.signal,
      },
    })
  const file = await (runtime.withWorkbenchTarget ? runtime.withWorkbenchTarget(read) : read())
  return observePrivateFile({ ...file, source: 'sandbox' }, flags, options, runtime)
}
