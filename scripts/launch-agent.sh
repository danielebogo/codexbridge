# Shared macOS service lifecycle for installation and restart.

unload_agent() {
  local job="$1" attempt
  launchctl bootout "$job" 2>/dev/null || true
  # bootout can return while launchd is still tearing down the registration.
  for ((attempt = 0; attempt < 40; attempt++)); do
    if ! launchctl print "$job" >/dev/null 2>&1; then return 0; fi
    sleep 0.25
  done
  ! launchctl print "$job" >/dev/null 2>&1
}

load_agent() {
  # One retry covers a transient bootstrap failure just after teardown.
  if launchctl bootstrap "$1" "$2" 2>/dev/null; then return 0; fi
  sleep 1
  launchctl bootstrap "$1" "$2"
}

wait_for_bridge() {
  local runtime="$1" directory="$2" port="$3" attempt
  for ((attempt = 0; attempt < 20; attempt++)); do
    if "$runtime" "$DIR/scripts/bridge-endpoint.js" verify "$directory" "$port" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  "$runtime" "$DIR/scripts/bridge-endpoint.js" verify "$directory" "$port"
}
