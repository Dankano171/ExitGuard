#!/usr/bin/env bash
# Telegram alert for mints that are EXIT in the new export but were not EXIT in the previous published export.
set -uo pipefail
NEW_FILE="${NEW_FILE:-web/data/live-summary.json}"
PREV_FILE="${PREV_FILE:-/tmp/prev-live-summary.json}"
PREV_URL="${PREV_URL:-https://dankano171.github.io/ExitGuard/data/live-summary.json}"
NARRATIVES_FILE="${NARRATIVES_FILE:-web/data/narratives.json}"
SITE_URL="https://dankano171.github.io/ExitGuard/"

[ -s "$NEW_FILE" ] || { echo "No new export; skipping"; exit 0; }
if [ ! -s "$PREV_FILE" ]; then
  curl -fsS --max-time 20 "$PREV_URL" -o "$PREV_FILE" || { echo "Previous export not available; skipping to avoid false alerts"; exit 0; }
fi
for F in "$NEW_FILE" "$PREV_FILE"; do
  jq -e '.executorPreviews | type == "array"' "$F" >/dev/null 2>&1 || { echo "Export unreadable: skipping"; exit 0; }
done

EXITS='[.executorPreviews[] | select(.snapshotEvaluation.verdict == "EXIT") | .tokenAddress] | unique | .[]'
jq -r "$EXITS" "$NEW_FILE" | sort > /tmp/exit-now.txt
jq -r "$EXITS" "$PREV_FILE" | sort > /tmp/exit-prev.txt
comm -23 /tmp/exit-now.txt /tmp/exit-prev.txt | head -n 3 > /tmp/exit-new.txt
[ -s /tmp/exit-new.txt ] || { echo "No new EXIT verdicts"; exit 0; }

optional_evidence_note() {
  local note_json summary model
  [ -s "$NARRATIVES_FILE" ] || return 0
  note_json="$(jq -ce --arg mint "$MINT" '
    . as $document
    | if (($document.entries | type) != "array") or
         (($document.fallbacks | type) != "array") or
         any($document.fallbacks[]?; .mint == $mint)
      then empty
      else
        (first($document.entries[]?
          | select(
              .mint == $mint and
              .validation.passed == true and
              (.text.summary | type == "string") and
              (.text.summary | test("\\S"))
            )
        ) // null) as $entry
        | if $entry == null then empty else {
            summary: (
              $entry.text.summary
              | gsub("[\u0000-\u001F\u007F]"; " ")
              | gsub("\\s+"; " ")
              | .[0:800]
              | gsub("^\\s+|\\s+$"; "")
            ),
            model: (
              ($document.model // $entry.model // "unavailable")
              | tostring
              | gsub("[\u0000-\u001F\u007F]"; " ")
              | gsub("\\s+"; " ")
              | .[0:100]
              | gsub("^\\s+|\\s+$"; "")
            )
          } end
      end
  ' "$NARRATIVES_FILE" 2>/dev/null)" || return 0
  [ -n "$note_json" ] || return 0
  summary="$(jq -r '.summary' <<< "$note_json" 2>/dev/null)" || return 0
  model="$(jq -r '.model' <<< "$note_json" 2>/dev/null)" || return 0
  [ -n "$summary" ] || return 0
  local secret
  for secret in \
    "${TELEGRAM_BOT_TOKEN:-}" \
    "${TELEGRAM_CHAT_ID:-}" \
    "${LLM_API_KEY:-}" \
    "${COINGECKO_API_KEY:-}" \
    "${JUPITER_API_KEY:-}" \
    "${SOLANA_RPC_URL:-}" \
    "${AGENT_WALLET_SECRET:-}"; do
    if [ -n "$secret" ] && [[ "${summary}${model}" == *"$secret"* ]]; then
      return 0
    fi
  done
  printf '\n\nOptional Evidence Note (Non-Decision):\n%s\nModel: %s' "$summary" "${model:-unavailable}"
}

while read -r MINT; do
  [ -n "$MINT" ] || continue
  TEXT="ExitGuard alert: ${MINT:0:6}...${MINT: -4} is now EXIT.
Full mint: ${MINT}
The deterministic engine found 2 or more structural factors past threshold. Data trail: ${SITE_URL}
Dry-run monitor only. Not financial advice."
  OPTIONAL_NOTE="$(optional_evidence_note)"
  TEXT="${TEXT}${OPTIONAL_NOTE}"
  if [ "${DRY_RUN:-0}" = "1" ]; then echo "--- DRY RUN ---"; echo "$TEXT"; continue; fi
  if [ -z "${TELEGRAM_BOT_TOKEN:-}" ] || [ -z "${TELEGRAM_CHAT_ID:-}" ]; then echo "Telegram secrets not set; skipping send"; exit 0; fi
  curl -fsS --max-time 20 "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" --data-urlencode "text=${TEXT}" -o /dev/null 2>/dev/null && echo "alert sent for ${MINT:0:6}" || echo "send failed for ${MINT:0:6}"
done < /tmp/exit-new.txt
exit 0
