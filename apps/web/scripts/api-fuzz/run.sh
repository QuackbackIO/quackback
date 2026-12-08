#!/usr/bin/env bash
# Fuzz the REST API of a running server against its own OpenAPI document.
#
#   API_BASE_URL=http://acme.localhost:3000/api/v1 API_KEY=qb_... \
#     apps/web/scripts/api-fuzz/run.sh [extra schemathesis options]
#
# Use a throwaway database: the run creates, changes and deletes rows. It
# sends far more than the default rate limit allows, so raise the limit first
# (the nightly workflow shows how).
#
# Prints the counts only. The full report, with every failing request, is
# written to $API_FUZZ_REPORT_DIR (default: ./api-fuzz-report) and stays on
# the machine that ran it. To look into a failed nightly run, repeat it here
# with the seed that run printed: `run.sh --seed <seed>`. The seed fixes the
# generated inputs, not the order requests arrive in or the rows earlier ones
# left behind, so a repeat is close to the failed run and not always the same.
set -uo pipefail

: "${API_BASE_URL:?set API_BASE_URL, e.g. http://acme.localhost:3000/api/v1}"
: "${API_KEY:?set API_KEY to an admin API key for that server}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
report="${API_FUZZ_REPORT_DIR:-$PWD/api-fuzz-report}"
version="${SCHEMATHESIS_VERSION:-4.35.0}"
mkdir -p "$report"

(cd "$repo" && bun apps/web/scripts/api-fuzz/spec.ts "$report/openapi.json") || exit 2

if command -v uvx > /dev/null; then
  runner=(uvx "schemathesis@$version")
else
  runner=(pipx run "schemathesis==$version")
fi

# The hooks module is found from the working directory, and the tool writes
# its own files there, so the run happens inside the report directory.
cp "$here/hooks.py" "$report/hooks.py"
cd "$report" || exit 2
SCHEMATHESIS_HOOKS=hooks "${runner[@]}" run "$report/openapi.json" \
  --url "$API_BASE_URL" \
  --header "Authorization: Bearer $API_KEY" \
  --checks not_a_server_error,status_code_conformance,response_schema_conformance \
  --max-examples "${API_FUZZ_MAX_EXAMPLES:-25}" \
  --workers 4 \
  --continue-on-failure \
  --generation-database none \
  --no-color \
  "$@" > "$report/output.txt" 2>&1
status=$?

# The counts and the seed, and nothing that names an operation or a request.
grep -E '^(Seed: [0-9]+|  (Selected|Tested): [0-9/]+|  [^ ]+ ST[0-9]+ [A-Za-z ]+: [0-9]+)$' "$report/output.txt"

# No counts means the tool stopped before it tested anything. What it printed
# then is about the run itself, not about a request.
if ! grep -q '^  Tested: ' "$report/output.txt"; then
  echo 'The fuzz run stopped before testing anything:'
  head -n 40 "$report/output.txt"
fi

if [ "$status" -eq 0 ]; then
  echo 'API fuzz: passed'
else
  echo "API fuzz: failed (exit $status). Repeat it locally with the seed above for the details."
fi
exit "$status"
