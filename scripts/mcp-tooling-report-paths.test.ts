import { registerReportPathChecks } from '@scripts/report-path-checks'

registerReportPathChecks({
  probe: 'apps/sim/scripts/test-mcp-tooling-e2e.ts',
  scratch: '.tmp/P6',
  privateRoot: 'mcp-tooling-private',
  environmentPrefix: 'MCP_TOOLING_E2E',
  databaseName: 'sim_p6_test',
  rejection: 'MCP tooling report path rejected before initialization',
  configurationReport: {
    passed: false,
    credentialsRemoved: false,
    checks: [],
  },
})
