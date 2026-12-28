# Security boundary lessons

- macOS can attribute a child tool's file access to Codex Bridge. Correlate the TCC accessing process and prompt time with the actual tool invocation. Reproduce broad searches as inert strings and verify that structured handoffs reject them before execution.
- Apply macOS filesystem restrictions at the provider executable, including discovery and compaction. Check links before parent-side probes and keep process supervision outside the sandbox so cleanup can inspect descendants.
- Loopback, Host and Origin checks do not authenticate local processes. Authenticate HTTP and WebSocket requests before reading prompts, opening upstream connections or launching native tools; message roles are input, not caller identity.
- Bound encoded bodies, decompressed output, receive time, concurrent work and aggregate WebSocket queues. A rejected local decode must not fall through to upstream forwarding.
- A disconnect cannot release capacity while decompression is still running. Release input-processing capacity after decoding settles, while allowing completed tool handoffs and their continuations to make progress at the capacity limit.
- At full WebSocket capacity, reserve the exact waiting turn's slot before cancelling it, and transfer that slot only after the original handler settles. Same-thread replacements and compaction must progress; concurrent replacements, unrelated threads and HTTP-owned turns cannot claim the same slot.
- Verify a newly launched listener with a fresh challenge bound to its private installation identity before changing client routes. Never send the bearer capability to an unverified health endpoint.
- Debugging output needs an allowlist that excludes free text, private modes, exclusive filenames and bounded retention. Field-name redaction cannot reliably remove secrets embedded in prompts.
- Native providers must scope session markers, durable ownership, process locks and pending tool continuations independently. Preserve legacy Claude markers, replay history on provider switches, and reject live slug reassignment to another provider.
- CLI output compatibility does not prove input, MCP, auth, fork or compaction compatibility. Verify those protocols with the installed CLI before describing installed-service support; unsupported fork operations must never mutate a parent session.
- Grok ACP resumes through a fresh native process. Loading an already-open session in the same ACP process can stall, and deferred MCP calls can use a use_tool wrapper whose real tool identity arrives in later sparse updates.
- Verify provider telemetry through response.completed, not only the CLI adapter. Preserve observed totals and sparse/final usage even without assistant output; do not infer missing token components or reuse Claude-specific cache arithmetic for another provider.
- Decode UTF-8 incrementally across stdin pipe chunks and enforce input limits on raw bytes. Regression tests must control chunk boundaries so a multibyte character actually spans separate reads.

- A supported optional provider must not require another provider's CLI. Discover catalogs through bounded metadata-only handshakes, preserve manual and hidden historical routes, and isolate installer tests from real provider binaries and the user's home directory.
- Validate provider readiness under the background service's credential environment, not shell-only overrides. Carry discovered model capabilities through request execution: an empty effort list must suppress the native effort flag, including Codex's default none.
- Keep model discovery available as a short command independent of service installation. Hot reload provider executable paths for future turns alongside their routes, preserve active process ownership, and never replace an unrelated command when registering a launcher.
- Provider limits and local buffering budgets are different contracts. Do not impose a small fixed cap on the complete Codex envelope; admit retained/decoded/queued memory explicitly, preserve optional operator caps, and test HTTP and both WebSocket routing paths above former ceilings. The public ws API buffers complete messages, so document its resource-derived receive ceiling and incomplete-receive accounting limits honestly.
- A resumed tool handler can return before its response ends: release input reservations only after both lifetimes finish. Apply send backpressure in both relay directions, and deliver local capacity errors directly to the client; resume closing sockets so a paused relay can complete its close handshake.

- Codex keeps idle/prewarmed WebSockets open. Do not impose a small default connection-count cap or evict seemingly idle sockets that may have requests in flight. Admit client and upstream transport overhead against the shared resource budget, preserve explicit operator caps, and verify more than 64 connections alongside an existing stream. Failed/aborted upgrades must release transport admission only after transport closure. Idle transport admission always uses the global budget, never a waiting turn's continuation credit; verify both HTTP and WebSocket tool results with unrelated prewarms held open.

- Diagnose the launcher, loaded process revision, selected route and provider executable availability separately. Use a fresh health proof on the same connection before sending the local bearer capability, and keep diagnostics read-only and free of provider prompts.

- CLI model removal is a picker visibility change. Preserve route IDs for existing chats and explicit user visibility settings; rediscovery restores only matching native models.

- Persist Homebrew's stable opt path for the selected Node formula in the CLI launcher and LaunchAgent. A versioned Cellar path can disappear on upgrade and prevent the bridge from starting at login.

- Record an intentional service stop only in launchd's own disabled flag, read through print-disabled. It already survives login, crashes and app replacement, so a second marker could only disagree with it. Anything that restarts the service unattended must check the flag; only an explicit start or install clears it.
- A stopped service alone leaves its local route and models in Codex. Pause the managed route back to ChatGPT's direct endpoint while stopped, preserve its marker and original custom route, and restore it only after an explicit Start verifies bridge health. Restart Codex to refresh the picker.
- Scripts that change the LaunchAgent take lock_service before reading its state. State read outside the lock can be stale by the time launchctl runs, and the app and the CLI are independent writers.
- A child in its own process group needs its parent's signal handlers to end it. Terminating only the parent also removes the timer that bounded the child.
- Publishing config.json is a service change: the saved port is what start and restart verify. Anything that rewrites it during installation belongs under lock_service.
- Install signal guards before creating the process they own, and keep them installed. Removing a handler drops a signal that has arrived but has not been delivered.
- State derived from polling must also accept what user actions prove between polls, and a result awaited across such a change must be checked against it before it is stored.
- Recheck that a user-visible effect is still wanted after its last await and immediately before it happens. Undoing it afterwards cannot take back a banner or a sound.
- An unattended read must prove it is still the newest before it publishes. Count panel reads as well as changes, because an older check can finish after either.
- Deliver notifications in the task that decided to send them, and compute their content at the submission boundary. Detached delivery outlives cancellation and announces stale data.
- Variable-length content in a popover needs a bounded, scrollable area, or it pushes the actions off screen.
- Work handed to the system owns its items from that moment: take them off the queue before suspending and return them only on failure. Clearing the queue after the await drops items queued meanwhile and lets another task send them twice.
- A finished command is not a published result. Until the state it changed has been read again, defer decisions that depend on it instead of using the last known value.
- Unattended service restarts require a successful, fresh enabled-state read; fail closed when status is missing, unknown or another operation is active. After disabling a LaunchAgent, verify launchd reports it disabled before claiming Stop succeeded.

- NSPopover.performClose does nothing while a child window is attached. Close a popover that opens side windows with close(), and test dismissal with the side window open.
- System switches and tinted buttons turn gray in an inactive window, which is the usual state of a menu bar panel. State that must stay readable there needs its own style.
- A command whose argument can name a group or one item is unsafe for a control that means one item. Give the control its own exact command.
- Serializing changes in the app does not cover the CLI. A command that reads state, waits and publishes must read it again under a lock when it publishes.
- Replacing a native control also replaces its keyboard and accessibility behavior. List both before drawing a custom one.
- Merging into fresh state does not refresh the results being merged. Before publishing slow work, check that what it was computed from still holds.
- A custom control drawn on the accent color must choose its label from that color. Check every system accent in light and dark.
- A protected project directory must not prevent conversation. Keep the native provider out of the folder, let Codex run approved work in its original workspace, and test that showing a question card never counts as user consent.
- A menu bar app can stay open across releases. Refresh stale release information when the panel opens, while letting explicit checks bypass the automatic interval.
- Check the actual file target before requesting project access. Saving a preview and launching its viewer need separate permission decisions. Test the exact command and the executor schema offered by the client.
- Validate provider-specific ACP tool names and effort selectors against the real CLI. Verify session continuity with a new process and a value available only through the test tool.
- Record a native fork only after the provider confirms a separate session ID. Test rejected forks and incomplete compaction before replacing any conversation marker.
- Attribute waiting CLI processes to specific terminal turn events before calling them abandoned. Measure socket traffic independently of open client counts and retain reconnection coverage when changing cancellation behavior.
- Tie each tool wait to the current Codex turn ID. Revoke its watcher on resume and never inherit an old ID when a continuation omits it. Test capacity across transports while a tool is pending.
- When draining a WebSocket handshake queue, enforce one byte cap across pending and in-flight data. Test already-decoded frames after pause and write failures that do not emit a close event.
- Keep budget enforcement alive when a Settings view closes. Test overlapping reads with reversed completions, including a failed or cancelled newer read, and use the same local Gregorian days as the bridge.
- Apply each account removal once. Replay a status with the same removal after a new sign-in starts, and verify that unrelated changes leave the new sign-in and current selection intact.
- Track the submitted name separately from the live draft. Test external renames during focus and a user reverting the text while the previous save is in flight.
- Test a tool call longer than any plausible default timeout against the real CLI before trusting an ACP or MCP integration. Copilot drops an MCP call after about three minutes unless the server configuration sets its own timeout, and the ACP form has no field for it.
- Usage reported for a turn can add up several requests. Use the reported conversation size for context limits, and the turn total only for consumption.
- A provider's CLI can repeat its credential in an error. Remove the account's key from everything the CLI prints before parsing it, and test chat, compaction and log with a sentinel key. Streamed text can split the key between two events, so hold back an ending that could begin it.
- Treat "the request without the key failed" as inconclusive unless it was refused with 401 or 403. An outage proves nothing about a key, and a check that was skipped must stay visible on every later screen.
- One permission answers one announced call. Consume it on the first decision and compare the tool it names.
- A test that saves a credential must set the bridge home before it imports any module that reads it, or it writes to the real one.
- An agent CLI has three doors besides its own tools: hooks, MCP servers and rules in the user's or the project's folder. Give it a settings folder and a working folder of the bridge's own, then watch each tool call it reports, because a flag that turns tools off can be ignored in ACP mode.
- Run the real CLI with the exact launch arguments before trusting a stand-in, even signed out. It showed that Qoder writes to the global git ignore list and that Droid ignores its tool flags.
- A sign-in open in Terminal outlives the app's wait, the window and the app itself. Save what it was opened for with the account, and never give its identifier or folder to another one.
- Check a tool's identity in every message about its call, not only in the first: a later update, a permission after the end, or the same title can belong to another tool. Compare identifiers, and use a title only where the CLI has nothing else. A request never vouches for itself, and two statements that disagree mean no.
- Isolate every launch of an agent's CLI, including its version and help checks. When it shares a settings file with the bridge, treat an unreadable file as an error, never as an empty one.
- State read before an `await` is old after it. Build a notification from the current state once macOS is ready, record it as announced only when macOS accepted it, and take it back when an account it names recovers or is removed.
- Keep one error per subject. A message shared by accounts, or by reads and exports, shows up in the wrong place or disappears at the next refresh. A failed read must not empty the list whose details are open.
- A check that is skipped because another one runs must be queued when its answer matters, and the running one must not answer for it. Test a key replaced during a discovery.
- A value kept from an earlier read is for display only. Never announce it as current, and announce the current one once a later read confirms it.
- Follow a replaced key through every place that remembers the old one: the check, the credit, the last refusal and the offered models. Register the change before anything waits.
- Bind the outcome of a turn to the key it started with. The time it ends says nothing about which key failed.
- Serialize an update that waits for macOS and decide again when it can act, instead of saving a state to roll back. Reservations and rollbacks for each case leave a gap at the next one.
