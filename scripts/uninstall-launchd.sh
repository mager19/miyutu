#!/bin/bash
# Uninstall the miYutu LaunchAgent (com.miyutu.agent): bootout and remove the
# plist. Data in the miYutu data dir is kept.
set -euo pipefail

LABEL="com.miyutu.agent"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true

if [ -f "$PLIST" ]; then
  rm -f "$PLIST"
  echo "Removed $PLIST"
else
  echo "No plist found at $PLIST (agent was not installed)"
fi

echo "miYutu LaunchAgent uninstalled."
echo "Data in ~/Library/Application Support/miYutu was kept."
