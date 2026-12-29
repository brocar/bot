#!/usr/bin/env bash
# Real MCP modes share an app but never identities; P2/model variables cannot enter CI probes.
# Usage from apps/sim: mcp-tooling-probes.sh <loopback-app> <disposable-db> <private-stage>
set -euo pipefail
base=${1:?loopback app URL required}
database=${2:?disposable database URL required}
stage=${3:?private staging directory required}

run_probe() {
  local scope=$1 forced=$2 path=$3 log=$4 expected=$5 actual=0
  env -u MCP_TOOLING_E2E_MODEL_URL -u MCP_TOOLING_E2E_MODEL \
    MCP_TOOLING_E2E_SCOPE_PROBE="$scope" MCP_TOOLING_E2E_FORCE_FAILURE="$forced" \
    MCP_TOOLING_E2E_BASE_URL="$base" MCP_TOOLING_E2E_DATABASE_URL="$database" \
    MCP_TOOLING_E2E_REPORT_PATH="$path" \
    bun --no-env-file scripts/test-mcp-tooling-e2e.ts > "$log" 2>&1 || actual=$?
  if [ "$actual" -ne "$expected" ]; then
    echo '::error::MCP probe returned an unexpected exit; private diagnostics withheld.'
    return 1
  fi
}

MCP_RESPONSE_LIMITS_E2E_REPORT_PATH="$stage/mcp-response-limits-report.json" \
  bun --no-env-file scripts/test-mcp-response-limits-e2e.ts > "$stage/response-limits.log" 2>&1

run_probe false false "$stage/mcp-tooling-report.json" "$stage/tooling.log" 0
run_probe true false "$stage/mcp-scope-report.json" "$stage/scope.log" 0
run_probe false true "$stage/mcp-forced-failure-report.json" "$stage/forced-failure.log" 1

reject_mcp_report_path() {
  run_probe false false "$1" "$2" 1
}
source "$GITHUB_WORKSPACE/.github/scripts/report-path-controls.sh"
check_report_paths MCP "$stage" "$RUNNER_TEMP" "$RUNNER_TEMP" \
  "$stage/mcp-tooling-report.json" \
  'MCP tooling report path rejected before initialization' reject_mcp_report_path \
  '::error::MCP report path failed without a pre-initialization refusal.'
