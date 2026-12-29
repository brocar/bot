#!/usr/bin/env bash
# Source this file; the callback accepts a rejected report path and a private log path.
check_report_paths() (
  set -euo pipefail
  local label=$1 stage=$2 target_root=$3 outside_root=$4 existing_report=$5
  local rejection=$6 refuse=$7 refusal_error=$8
  local guards='' target='' outside=''
  finish_report_path_controls() {
    local status=$?
    trap - EXIT
    if [ -n "$guards" ]; then rm -rf -- "$guards" || status=1; fi
    if [ -n "$target" ]; then rm -rf -- "$target" || status=1; fi
    if [ -n "$outside" ]; then rm -rf -- "$outside" || status=1; fi
    exit "$status"
  }
  trap finish_report_path_controls EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  guards=$(mktemp -d "$stage/path-controls.XXXXXX")
  target=$(mktemp -d "$target_root/report-path-target.XXXXXX")
  outside=$(mktemp -d "$outside_root/report-path-outside.XXXXXX")
  printf '%s report-path sentinel\n' "$label" > "$target/target.json"
  cp "$target/target.json" "$guards/sentinel.before"
  cp "$existing_report" "$guards/report.before"
  reject_report_path() {
    local name=$1 path=$2
    "$refuse" "$path" "$guards/$name.log"
    if ! grep -Fq "$rejection" "$guards/$name.log"; then
      echo "$refusal_error"
      return 1
    fi
  }
  reject_report_path overwrite "$existing_report"
  cmp "$existing_report" "$guards/report.before"
  reject_report_path missing-parent "$guards/missing/report.json"
  test ! -e "$guards/missing"
  # The writable parent ensures the root guard, not a filesystem failure, rejects this path.
  printf 'writable\n' > "$outside/writable"
  reject_report_path outside "$outside/report.json"
  test ! -e "$outside/report.json"
  test -f "$outside/writable"
  ln -s "$target" "$guards/parent-link"
  reject_report_path parent-symlink "$guards/parent-link/report.json"
  test ! -e "$target/report.json"
  ln -s "$target/target.json" "$guards/output-link.json"
  reject_report_path output-symlink "$guards/output-link.json"
  cmp "$target/target.json" "$guards/sentinel.before"
)
