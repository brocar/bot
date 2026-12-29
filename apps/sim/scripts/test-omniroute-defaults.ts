import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { openProbeReport } from '@/scripts/probe-report'

/**
 * Exercises fresh block creation through the real registry and initializer, without mocks,
 * model overrides, provider calls or a database. Run with the overlay's DEFAULT_MODEL and
 * OMNIROUTE_BASE_URL in a self-hosted process, using --no-env-file. Writes a new redacted
 * JSON report to OMNIROUTE_DEFAULTS_REPORT_PATH under the repo's .tmp/omniroute directory.
 */
const logger = createLogger('OmniRouteDefaults')
const MODEL = 'omniroute/sim-o2'
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const startedAt = new Date().toISOString()
const checks: {
  name: string
  status: 'passed' | 'failed'
  durationMs: number
  model?: string
  error?: string
}[] = []

async function main() {
  const configuredPath = process.env.OMNIROUTE_DEFAULTS_REPORT_PATH
  assert(configuredPath, 'OMNIROUTE_DEFAULTS_REPORT_PATH must be explicitly provided')
  const reportPath = resolve(configuredPath)
  const report = await openProbeReport({
    path: reportPath,
    approvedRoots: [resolve(repoRoot, '.tmp/omniroute')],
  })

  async function check(name: string, run: () => Promise<string | undefined>) {
    const start = performance.now()
    try {
      const model = await run()
      checks.push({
        name,
        status: 'passed',
        durationMs: Math.round(performance.now() - start),
        ...(model ? { model } : {}),
      })
    } catch {
      process.exitCode = 1
      checks.push({
        name,
        status: 'failed',
        durationMs: Math.round(performance.now() - start),
        error: 'Check failed; raw diagnostics withheld',
      })
    }
  }

  try {
    await check('explicit self-hosted overlay configuration', async () => {
      assert.equal(process.env.DEFAULT_MODEL, MODEL)
      assert.equal(process.env.OMNIROUTE_BASE_URL, 'http://omniroute:20128/v1')
      const { getDeploymentShape } = await import('@/lib/core/config/deployment-shape')
      assert.equal(getDeploymentShape().hosted, false)
      return undefined
    })
    if (!process.exitCode) {
      await check('independent resolved metadata is correct (not initializer proof)', async () => {
        const { DEFAULT_BLOCK_MODEL } = await import('@/providers/default-model')
        const { resolveModelDefaults } = await import('@/providers/deployment-default-model')
        assert.equal(resolveModelDefaults()[DEFAULT_BLOCK_MODEL], MODEL)
        return undefined
      })
      await check(
        'block pickers offer discovered gateway IDs and remove stale options',
        async () => {
          const { useProvidersStore } = await import('@/stores/providers')
          const { getAgentModelOptions, getDecisionModelOptions } = await import('@/blocks/utils')
          const { setProviderModels } = useProvidersStore.getState()
          const models = [MODEL, 'omniroute/vendor/second']
          for (const ids of [models, []]) {
            setProviderModels('omniroute', ids)
            for (const options of [getAgentModelOptions(), getDecisionModelOptions()]) {
              assert.deepEqual(
                options.filter(({ id }) => id.startsWith('omniroute/')).map(({ id }) => id),
                ids
              )
            }
          }
          return undefined
        }
      )
      const { prepareBlockState } = await import('@/stores/workflows/prepare-block-state')
      for (const type of ['agent', 'router_v2', 'evaluator']) {
        await check(
          `fresh ${type} initializer applies the deployment default without a model override`,
          async () => {
            const block = prepareBlockState({
              id: generateId(),
              type,
              name: type,
              position: { x: 0, y: 0 },
            })
            assert.equal(block.type, type)
            assert.equal(block.subBlocks.model?.value, MODEL)
            return MODEL
          }
        )
      }
    }
  } catch {
    process.exitCode = 1
    checks.push({
      name: 'load real block initializer',
      status: 'failed',
      durationMs: 0,
      error: 'Import failed; raw diagnostics withheld',
    })
  } finally {
    try {
      await report.writeFile(
        `${JSON.stringify(
          {
            startedAt,
            finishedAt: new Date().toISOString(),
            status: process.exitCode ? 'failed' : 'passed',
            boundary:
              'real registry and prepareBlockState in a self-hosted overlay-configured process; not browser or HTTP execution',
            checks,
          },
          null,
          2
        )}\n`
      )
    } finally {
      await report.close()
    }
  }
  if (process.exitCode) logger.error('OmniRoute defaults E2E failed; inspect redacted report')
  else logger.info('OmniRoute defaults E2E passed')
}

try {
  await main()
} catch {
  process.exitCode = 1
  logger.error('OmniRoute defaults E2E could not initialize or write its report')
}
