import { generateShortId } from '@sim/utils/id'
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type { ContractJsonResponse, copilotToolPermissionContract } from '@/lib/api/contracts'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'

type PermissionResults = ContractJsonResponse<typeof copilotToolPermissionContract>['results']

interface PermissionPrompt {
  chatId?: string
  toolCallId: string
  mounts: number
  requestId?: string
  decision?: PermissionResults[number]['decision'] | 'expired'
}

interface ToolPermissionState {
  prompts: PermissionPrompt[]
  register: (chatId: string | undefined, toolCallId: string) => () => void
  beginSubmission: (chatId: string | undefined, ids: string[]) => string | undefined
  finishSubmission: (requestId: string, results?: PermissionResults) => void
  reset: () => void
}

/** Shares a single pending answer across cards and reconnects, in mount order for bulk actions. */
export const useToolPermissionStore = create<ToolPermissionState>()(
  devtools(
    (set, get) => ({
      prompts: [],
      register: (chatId, toolCallId) => {
        const matches = (prompt: PermissionPrompt) =>
          prompt.chatId === chatId && prompt.toolCallId === toolCallId
        set(({ prompts }) => ({
          prompts: prompts.some(matches)
            ? prompts.map((p) => (matches(p) ? { ...p, mounts: p.mounts + 1 } : p))
            : [...prompts, { chatId, toolCallId, mounts: 1 }],
        }))
        return () =>
          set(({ prompts }) => ({
            prompts: prompts
              .map((p) => (matches(p) ? { ...p, mounts: p.mounts - 1 } : p))
              .filter((p) => p.mounts || p.requestId),
          }))
      },
      beginSubmission: (chatId, ids) => {
        const targets = get().prompts.filter(
          (p) =>
            p.chatId === chatId &&
            p.mounts &&
            !p.requestId &&
            !p.decision &&
            ids.includes(p.toolCallId)
        )
        if (targets.length !== ids.length) return
        const requestId = generateShortId()
        set(({ prompts }) => ({
          prompts: prompts.map((p) => (targets.includes(p) ? { ...p, requestId } : p)),
        }))
        return requestId
      },
      finishSubmission: (requestId, results) =>
        set(({ prompts }) => ({
          prompts: prompts
            .map<PermissionPrompt>((p) => {
              if (p.requestId !== requestId) return p
              // A transient failure has no results; an omitted ID in a successful response is gone.
              const decision =
                results &&
                (results.find((r) => r.toolCallId === p.toolCallId)?.decision ?? 'expired')
              return { ...p, requestId: undefined, decision }
            })
            .filter((p) => p.mounts || p.requestId),
        })),
      reset: () => set({ prompts: [] }),
    }),
    { name: 'tool-permission-store' }
  )
)

registerUserDataReset('tool-permission', () => useToolPermissionStore.getState().reset())
