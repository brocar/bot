import { omit, toRecord } from '@sim/utils/object'
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import { PENDING_CHAT_KEY_PREFIX } from '@/lib/desktop/chat-scope'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'

interface MothershipExecutionTargetState {
  localModels: Record<string, string>
  setLocalModel: (scope: string, model: string | undefined) => void
  workerIds: Record<string, string>
  workerDirectories: Record<string, string>
  setWorkerId: (scope: string, workerId: string | null) => void
  setWorkerDirectory: (scope: string, directory: string | null) => void
  migrate: (fromScope: string, toScope: string) => void
  clearScope: (scope: string) => void
  reset: () => void
}

/** Remember models per chat, but never restore permission to run on a machine from browser storage. */
export const useMothershipExecutionTargetStore = create<MothershipExecutionTargetState>()(
  devtools(
    persist(
      (set) => ({
        localModels: {},
        setLocalModel: (scope, model) =>
          set((state) => ({
            localModels: model
              ? { ...state.localModels, [scope]: model }
              : omit(state.localModels, [scope]),
          })),
        workerIds: {},
        workerDirectories: {},
        setWorkerId: (scope, workerId) =>
          set((state) => ({
            workerIds: workerId
              ? { ...state.workerIds, [scope]: workerId }
              : omit(state.workerIds, [scope]),
            workerDirectories:
              state.workerIds[scope] === workerId
                ? state.workerDirectories
                : omit(state.workerDirectories, [scope]),
          })),
        setWorkerDirectory: (scope, directory) =>
          set((state) => ({
            workerDirectories:
              state.workerIds[scope] && directory
                ? { ...state.workerDirectories, [scope]: directory }
                : omit(state.workerDirectories, [scope]),
          })),

        migrate: (fromScope, toScope) =>
          set((state) => {
            const model = state.localModels[fromScope]
            const workerId = state.workerIds[fromScope]
            const directory = state.workerDirectories[fromScope]
            return {
              localModels: model
                ? { ...omit(state.localModels, [fromScope]), [toScope]: model }
                : state.localModels,
              workerIds: workerId
                ? { ...omit(state.workerIds, [fromScope]), [toScope]: workerId }
                : state.workerIds,
              workerDirectories: workerId
                ? directory
                  ? { ...omit(state.workerDirectories, [fromScope]), [toScope]: directory }
                  : omit(state.workerDirectories, [fromScope, toScope])
                : state.workerDirectories,
            }
          }),
        clearScope: (scope) =>
          set((state) => ({
            localModels: omit(state.localModels, [scope]),
            workerIds: omit(state.workerIds, [scope]),
            workerDirectories: omit(state.workerDirectories, [scope]),
          })),
        reset: () => set({ localModels: {}, workerIds: {}, workerDirectories: {} }),
      }),
      {
        name: 'mothership-chat-models',
        partialize: ({ localModels }) => ({
          localModels: Object.fromEntries(
            Object.entries(localModels)
              .filter(([scope]) => !scope.includes(`:${PENDING_CHAT_KEY_PREFIX}`))
              .slice(-200)
          ),
        }),
        merge: (saved, current) => {
          const localModels: Record<string, string> = {}
          for (const [scope, model] of Object.entries(toRecord(toRecord(saved).localModels))) {
            if (typeof model === 'string' && model.startsWith('omniroute/'))
              localModels[scope] = model
          }
          return { ...current, localModels }
        },
      }
    ),
    { name: 'mothership-execution-target-store' }
  )
)

registerUserDataReset('mothership-execution-target', () =>
  useMothershipExecutionTargetStore.getState().reset()
)
