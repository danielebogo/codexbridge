# Shared macOS service lifecycle for installation, start, stop and restart.

# Serializes every command that changes the service until the calling script exits.
# Call it before reading service state. The kernel releases the lock if the script dies.
# bash cannot lock a descriptor itself, so perl locks the one this shell keeps open.
lock_service() {
  local directory="$HOME/Library/LaunchAgents"
  mkdir -p "$directory"
  exec 9< "$directory"
  /usr/bin/perl -e '$SIG{ALRM} = sub { exit 1 }; alarm 120; flock(STDIN, 2) or exit 1' <&9 && return 0
  printf 'Error: Another bridge command is still running. Try again when it finishes.\n' >&2
  return 1
}

# launchd's own disabled flag records an intentional stop. It survives login and
# app replacement, and keeps RunAtLoad and KeepAlive from bringing the service back.
agent_disabled() {
  local domain="$1" label="$2" services
  # Captured first: grep -q closing a pipe early would fail under pipefail.
  services="$(launchctl print-disabled "$domain" 2>/dev/null)" || return 1
  [[ "$services" =~ \"$label\"\ =\>\ (disabled|true) ]]
}

# Reads the runtime saved in the LaunchAgent into NODE. Callers define die.
read_agent_runtime() {
  local plist="$1" label="$2"
  command -v launchctl >/dev/null 2>&1 || die "This command requires a macOS LaunchAgent."
  [ -f "$plist" ] || die "Bridge LaunchAgent is not installed. Run codexbridge install."
  [ "$(plutil -extract Label raw -o - "$plist")" = "$label" ] || die "The saved LaunchAgent has an unexpected label."
  NODE="$(plutil -extract ProgramArguments.0 raw -o - "$plist")" || die "Could not read Node from the saved LaunchAgent."
}

# Checks everything the saved LaunchAgent needs to run, and sets NODE and PORT.
read_startable_agent() {
  local plist="$1" label="$2" directory="$3" server
  read_agent_runtime "$plist" "$label"
  server="$(plutil -extract ProgramArguments.1 raw -o - "$plist")" || die "Could not read the bridge server from the saved LaunchAgent."
  [[ "$NODE" = /* && -x "$NODE" ]] || die "The saved LaunchAgent's Node executable is unavailable. Run codexbridge install."
  [[ "$server" = /* && -f "$server" && -r "$server" ]] || die "The saved bridge server is unavailable. Run codexbridge install from the intended checkout."
  PORT="$("$NODE" "$DIR/scripts/bridge-endpoint.js" installed-port "$directory")" || die "Check the installed bridge configuration before starting the bridge."
}

port_in_use() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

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
