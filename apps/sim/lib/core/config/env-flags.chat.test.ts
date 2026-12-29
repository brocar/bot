import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/lib/core/config/env')
vi.unmock('@/lib/core/config/env-flags')

/**
 * The deployment shape a fresh server process with `vars` set resolves. The flags are module
 * constants, so each case re-evaluates the modules against its own environment.
 */
async function chatFlagsWith(vars: Record<string, string>) {
  vi.resetModules()
  for (const name of ['COPILOT_API_KEY', 'NEXT_PUBLIC_CHAT_DISABLED', 'SIM_AGENT_BACKEND']) {
    vi.stubEnv(name, undefined)
  }
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://sim.example.com')
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value)
  const { resolveDeploymentShape } = await import('@/lib/core/config/deployment-shape')
  const { isLocalAgentEnabled } = await import('@/lib/core/config/env-flags')
  const { chatEnabled, copilotEnabled } = resolveDeploymentShape()
  return { chatEnabled, copilotEnabled, isLocalAgentEnabled }
}

describe('Chat on a self-hosted deployment', () => {
  it('stays hidden without a Chat key', async () => {
    expect(await chatFlagsWith({})).toEqual({
      chatEnabled: false,
      copilotEnabled: false,
      isLocalAgentEnabled: false,
    })
  })

  it('opens standalone Chat without exposing key-dependent Copilot surfaces', async () => {
    expect(await chatFlagsWith({ SIM_AGENT_BACKEND: 'local' })).toEqual({
      chatEnabled: true,
      copilotEnabled: false,
      isLocalAgentEnabled: true,
    })
  })

  it('respects the Chat opt-out even with a local agent', async () => {
    const flags = await chatFlagsWith({
      SIM_AGENT_BACKEND: 'local',
      NEXT_PUBLIC_CHAT_DISABLED: 'true',
    })
    expect(flags.chatEnabled).toBe(false)
  })

  it('shows once COPILOT_API_KEY connects it', async () => {
    expect(await chatFlagsWith({ COPILOT_API_KEY: 'copilot-key' })).toEqual({
      chatEnabled: true,
      copilotEnabled: true,
      isLocalAgentEnabled: false,
    })
  })

  it('stays hidden with a key when the operator turns it off', async () => {
    const flags = await chatFlagsWith({
      COPILOT_API_KEY: 'copilot-key',
      NEXT_PUBLIC_CHAT_DISABLED: 'true',
    })
    expect(flags).toMatchObject({ chatEnabled: false, copilotEnabled: false })
  })
})

describe('Chat on Sim Cloud', () => {
  it('shows without a Chat key and ignores a local backend setting', async () => {
    expect(
      await chatFlagsWith({ NEXT_PUBLIC_APP_URL: 'https://www.sim.ai', SIM_AGENT_BACKEND: 'local' })
    ).toEqual({ chatEnabled: true, copilotEnabled: true, isLocalAgentEnabled: false })
  })
})
