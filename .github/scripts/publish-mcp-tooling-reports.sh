#!/usr/bin/env bash
# Publish a numeric/boolean projection, never raw MCP diagnostics, identities or server logs.
# Usage: publish-mcp-tooling-reports.sh <private-stage> <public-reports> <runner-exit>
set -euo pipefail
stage=${1:?private staging directory required}
public=${2:?public report directory required}
runner_exit=${3:?runner exit required}
status=0
umask 077
mkdir -p "$public"

for mode in response-limits tooling scope forced-failure; do
  name="mcp-$mode-report.json"
  source="$stage/$name"
  snapshot="$stage/publish-$name"
  if [ ! -e "$source" ] && [ ! -L "$source" ] && [ "$runner_exit" -ne 0 ]; then continue; fi
  if [ -f "$source" ] && [ ! -L "$source" ] && [ "$(stat -c %s -- "$source")" -le 1048576 ] &&
    jq -es --arg mode "$mode" '
      def uint: type == "number" and . >= 0 and . <= 2147483647 and floor == .;
      if length == 1 and (.[0] | type == "object") then .[0] else error("invalid report") end
      | if $mode == "response-limits" then
          if .suite == "P5 MCP response limits" and
            (.checks | type == "array") and
            ([.checks[].name] == ["normal", "exact", "oversized", "interrupted", "aborted", "status", "content-type"]) and
            all(.checks[]; type == "object" and (.passed | type == "boolean")) and
            (.passed == all(.checks[]; .passed))
          then {
            status: (if .passed then "passed" else "failed" end),
            checks: [.checks | to_entries[] | {index: .key, passed: .value.passed}]
          } else error("unsafe report") end
        else
        ($mode == "forced-failure") as $forced
      | (if $mode == "scope" then 17 else 10 end) as $count
      | if
          .suite == (if $mode == "scope" then "P3 MCP scope decision" else "P1 MCP tooling" end) and
          .passed == ($forced | not) and .credentialsRemoved == true and
          .evidence.cleanup == {keys: 0, users: 0, workspaces: 0, projects: 0} and
          .evidence.fixtureRequests == (if $mode == "scope" then 8 else 4 end) and
          (.checks | type == "array" and length == $count) and
          all(.checks[]; type == "object" and (.durationMs | uint) and
            (.status == "passed" or ($forced and .status == "failed" and
              .name == "forced failure report control"))) and
          ([.checks[] | select(.status == "failed")] | length == (if $forced then 1 else 0 end)) and
          (.checks[-1] | .name == "remove disposable identities, workspaces and credentials" and .status == "passed") and
          ($forced or any(.checks[]; .name == "delete both temporary credentials and require immediate MCP/direct rejection" and .status == "passed"))
        then {
          status: (if $forced then "failed" else "passed" end),
          expectedFailure: $forced,
          credentialsRemoved: true,
          fixtureRequests: .evidence.fixtureRequests,
          cleanup: .evidence.cleanup,
          checks: [.checks | to_entries[] | {index: .key, passed: (.value.status == "passed"), durationMs: .value.durationMs}]
        } else error("unsafe report") end
        end
    ' "$source" > "$snapshot" 2>/dev/null; then
    (set -o noclobber; jq . "$snapshot" > "$public/$name") 2>/dev/null || status=1
    if [ "$mode" = response-limits ] && [ "$runner_exit" -eq 0 ] &&
      jq -e '.status == "failed"' "$snapshot" > /dev/null; then
      status=1
    fi
  else
    (set -o noclobber; printf '%s\n' '{"status":"failed","publication":"rejected","error":"Report missing, malformed or unsafe; raw diagnostics withheld"}' > "$public/$name") 2>/dev/null || true
    status=1
  fi
  rm -f -- "$snapshot"
done
if [ "$runner_exit" -ne 0 ] || [ "$status" -ne 0 ]; then
  outcome=failed
else
  outcome=passed
fi
(set -o noclobber; printf '{"status":"%s"}\n' "$outcome" > "$public/mcp-runner-report.json") 2>/dev/null || status=1
exit "$status"
