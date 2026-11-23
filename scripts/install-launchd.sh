#!/bin/bash
# Install miYutu as a macOS LaunchAgent (com.miyutu.agent).
#
# Renders scripts/com.miyutu.agent.plist.template into
# ~/Library/LaunchAgents/com.miyutu.agent.plist with the absolute node path,
# the repo path and the log dir, then loads it with launchctl.
#
# Environment:
#   MIYUTU_PORT       port for the service (default 8765)
#   MIYUTU_DATA_DIR   data dir (default ~/Library/Application Support/miYutu)
set -euo pipefail

LABEL="com.miyutu.agent"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TEMPLATE="$SCRIPT_DIR/com.miyutu.agent.plist.template"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST="$PLIST_DIR/$LABEL.plist"

PORT="${MIYUTU_PORT:-8765}"
DATA_DIR="${MIYUTU_DATA_DIR:-$HOME/Library/Application Support/miYutu}"
LOG_DIR="$DATA_DIR/logs"

if ! NODE_BIN="$(command -v node)"; then
  echo "error: node was not found on PATH (Node.js >= 22.18 is required)" >&2
  exit 1
fi

if [ ! -f "$TEMPLATE" ]; then
  echo "error: plist template not found: $TEMPLATE" >&2
  exit 1
fi

# Escape the XML special characters of values substituted into the template.
# The & must be replaced first so the entities themselves are not re-escaped.
xml_escape() {
  local value="$1"
  value="${value//&/&amp;}"
  value="${value//</&lt;}"
  value="${value//>/&gt;}"
  printf '%s' "$value"
}

NODE_XML="$(xml_escape "$NODE_BIN")"
REPO_XML="$(xml_escape "$REPO_DIR")"
DATA_DIR_XML="$(xml_escape "$DATA_DIR")"
LOG_DIR_XML="$(xml_escape "$LOG_DIR")"
PORT_XML="$(xml_escape "$PORT")"

mkdir -p "$LOG_DIR" "$PLIST_DIR"

# Render the template line by line. Values are already XML-escaped, and no
# escaping tool has to be told about the substitution syntax.
while IFS= read -r line || [ -n "$line" ]; do
  line="${line//__NODE__/$NODE_XML}"
  line="${line//__REPO__/$REPO_XML}"
  line="${line//__DATA_DIR__/$DATA_DIR_XML}"
  line="${line//__LOGDIR__/$LOG_DIR_XML}"
  line="${line//__PORT__/$PORT_XML}"
  printf '%s\n' "$line"
done < "$TEMPLATE" > "$PLIST"

# Unload any previously loaded copy so a fresh plist is always installed.
# bootout returns before the old job is fully gone; bootstrapping too early
# fails with "Input/output error", so wait (up to ~10 s) until it is unloaded.
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
for _ in $(seq 1 20); do
  launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || break
  sleep 0.5
done

if ! launchctl bootstrap "gui/$(id -u)" "$PLIST"; then
  echo "error: launchctl bootstrap failed; inspect $PLIST" >&2
  exit 1
fi

echo "miYutu LaunchAgent installed and started: $PLIST"
echo "Repo: $REPO_DIR"
echo "Data dir: $DATA_DIR"
echo "Port: $PORT"
echo "Logs: $LOG_DIR"
echo "Remove it with scripts/uninstall-launchd.sh"
