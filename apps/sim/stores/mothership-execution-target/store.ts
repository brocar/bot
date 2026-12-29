import { omit } from '@sim/utils/object'
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'

interface MothershipExecutionTargetState {
  workerIds: Record<string, string>
  workerDirectories: Record<string, string>
  setWorkerId: (scope: string, workerId: string | null) => void
  setWorkerDirectory: (scope: string, directory: string | null) => void
  migrate: (fromScope: string, toScope: string) => void
  clearScope: (scope: string) => void
  reset: () => void
}

/** Session-only execution picks, keyed by workspace and durable or provisional chat id. */
export const useMothershipExecutionTargetStore = create<MothershipExecutionTargetState>()(
  devtools(
    (set) => ({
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
          const workerId = state.workerIds[fromScope]
          const directory = state.workerDirectories[fromScope]
          return {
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
          workerIds: omit(state.workerIds, [scope]),
          workerDirectories: omit(state.workerDirectories, [scope]),
        })),
      reset: () => set({ workerIds: {}, workerDirectories: {} }),
    }),
    { name: 'mothership-execution-target-store' }
  )
)

registerUserDataReset('mothership-execution-target', () =>
  useMothershipExecutionTargetStore.getState().reset()
)
