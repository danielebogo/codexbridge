# Codex Bridge

**Use Claude, Grok and Gemini models inside the OpenAI Codex app.** The installer detects your signed-in **Claude Code**, **Grok**, **Google Antigravity** and **GitHub Copilot** CLIs and adds their model catalogs next to GPT. Pick a model and that chat runs through its local CLI using your existing login. **Qoder**, **JetBrains Junie**, **IBM Bob**, **Factory Droid**, **Augment Code** and **Devin** work the same way after you sign in from the app. You can also connect **DeepSeek**, **Mistral**, **Azure OpenAI**, **OpenRouter** and about 60 other providers, or any OpenAI-compatible API, with your own key. GPT requests still use your ChatGPT login, through the local bridge.

```
Codex app ──► 127.0.0.1:18787 ──┬─ GPT model    → chatgpt.com over WebSocket or HTTP (your ChatGPT login)
                                ├─ Claude model → `claude -p` (your Claude login)
                                ├─ Grok model   → `grok agent stdio` (your Grok login)
                                ├─ Gemini model → `agy acp` (your Google Antigravity login)
                                ├─ Copilot model → `copilot --acp` (your GitHub login or token)
                                ├─ Other agents → their CLI over ACP (a login the bridge keeps for them)
                                │                  └─ Codex's own tools, run by Codex (see below)
                                └─ API model    → the account's endpoint (your API key)
```

**How it works, in short:**

1. The installer adds one line to `~/.codex/config.toml`, so Codex sends its model requests to a small local service instead of straight to OpenAI.
2. The service adds the models available through your signed-in CLIs, and the API models you choose, to the Codex model list.
3. When you send a message, the service checks its model, including on an already-open WebSocket. GPT requests go on to OpenAI. CLI model requests start the corresponding provider CLI, and API model requests go to that account's endpoint with its key.
4. The bridge translates provider output into Codex replies, reasoning and tool activity.
5. Each Codex chat keeps its own provider session, so the next message carries on where the last one stopped.

While Claude, Grok or Gemini is working, Codex can show the activities reported by the provider directly in the conversation. These include files being read or edited, searches, commands, and context compaction when reported. Tools executed by Codex and supported web searches keep their native Codex entries.

For WebSocket follow-ups, Codex may send only the new message plus `previous_response_id`. The bridge retains the latest Claude response context on that connection and expands this reference before resuming Claude. This preserves earlier messages, the project folder, and permission instructions. The cache stays in memory, is separate for each connection, and disappears when the connection closes. An unknown reference returns `previous_response_not_found` so the client can resend full history rather than silently start an empty session.

If you steer an active Claude turn, the bridge resumes the same Claude Code session when Codex sends the new instruction. Codex may deliver a steer after the current response or tool handoff, depending on the transport.

Claude Code does all the work: its own agent loop, tools, CLAUDE.md, skills and MCP servers. Codex is the window. The bridge, a small local service named `codex-claude-bridge`, relays Codex's OpenAI authentication headers without persisting them. For Claude it runs the official `claude` binary using its existing login. A separate private local capability authenticates access to the bridge.

> Unofficial side project. Not affiliated with or endorsed by OpenAI, Anthropic, xAI, Google or GitHub. You're responsible for using each service within its terms.

## Requirements

- macOS (the installer uses a LaunchAgent; see [Other platforms](#other-platforms))
- The **Codex** app (or Codex CLI), signed in with ChatGPT
- A provider to answer: a signed-in CLI, **Claude Code** (`claude auth login`), **Grok Build** (`grok`), **Google Antigravity** (`agy login`), **GitHub Copilot** (`copilot login`) or [another agent](#other-agents), or an API account you add afterwards in **Settings → Providers**.
- For CLI setup, **Node.js 22.15+** (Node 20+ works too; the installer then turns off Codex's request compression, which older Node can't decode)

## macOS menu bar app (Apple Silicon)

Download the Apple Silicon DMG from [GitHub Releases](https://github.com/danielebogo/codexbridge/releases/latest), drag **Codex Bridge** to **Applications**, then open the installed app. If macOS blocks it, see [First launch on macOS](#first-launch-on-macos). In the menu bar, choose **Install Bridge** for a new setup or **Migrate Existing Bridge** to adopt a healthy CLI installation. Migration keeps the existing Codex URL, port, credentials, provider settings and model visibility. Finish any active turns before clicking **Migrate Existing Bridge**. The app replaces the LaunchAgent runtime and tries to restore the old service if the replacement fails to start.

Choose **Settings…** in the menu bar panel, or press ⌘, while the app is active, then open **Models**. **All** lists the models of every supported CLI you have installed and signed into; the refresh button reads them again. Use each switch to add, show or hide one model, and **Name in Codex** to change its name in the picker. Existing chats can keep using a hidden model's route. The bridge runs at login independently of the menu bar app, unless **Keep the bridge running** is off in **General**.

### Providers

**Settings → Providers** lists your accounts. Each one has a switch, its number of models in Codex, and its state: signed out, a refused key, no credit left, or its balance. Choose **Add Provider** (the **+** button), then pick a provider from the list. Each one asks only for what it needs:

- **A subscription** runs through its command-line tool: Claude Code, Grok, Google Antigravity, GitHub Copilot or [another agent](#other-agents). You can add a separate Claude Code, Grok or Copilot account; Codex Bridge opens its sign-in in Terminal and notices when it succeeds.
- **Claude with an API key** also runs through Claude Code, but bills your Anthropic API account per token instead of your plan. Choose **API key** in **Connect with**. The account has its own folder, sessions and models, and Claude Code hides the key from the commands it runs. Its cost in Usage is Claude Code's own estimate, and is counted even when a turn reports no tokens.
- **GitHub Copilot** connects with its own sign-in or with a GitHub access token, and both use your Copilot plan. The token must be fine-grained, with the “Copilot Requests” permission; Copilot does not accept classic `ghp_` tokens. **GitHub host** is only for companies on `ghe.com`; if the CLI is already signed in, that host gets a login of its own. Each login stays with the host it was first opened for, so a later sign-in, in the app or with `codexbridge sign-in`, returns to the same one. The hosts are in `~/.codex-claude-bridge/sign-in-hosts`.
- **An API key** connects DeepSeek, Mistral, Groq, Z.ai, NVIDIA NIM, OpenRouter and about 60 others. Some have several addresses, for a region or a plan. Azure OpenAI asks for your resource's endpoint and the names of your deployments, and Amazon Bedrock for a region and model IDs.
- **A gateway you run**, such as LiteLLM or Bifrost, asks for its address. **Custom provider** does the same for any other OpenAI-compatible API, including servers on this Mac.

The list follows [CodexBar](https://github.com/steipete/CodexBar)'s, limited to services that offer chat models to an API key. The addresses come from each provider's documentation or from [models.dev](https://models.dev). Only NVIDIA NIM and OpenRouter have been tried with a real key, and the CLIs of Copilot and the other agents only without an account, so please [open an issue](https://github.com/danielebogo/codexbridge/issues) if another one does not work. NVIDIA's trial API may record prompts and responses, so avoid sending confidential code through it.

The last step tests the account and lists its models, and you choose the ones to add to Codex. A provider that lists its models to anyone cannot prove a key that way, and the app says so. Some need another check to prove the key: Claude reads Anthropic's model list, OpenRouter uses its free key endpoint, and NVIDIA answers a one-word chat with a Nemotron model, which the trial counts as one request. Providers without a model list, such as Amazon Bedrock, get the same one-word chat with the first model you name, at their usual price. Checking the connection, changing the model names or refreshing the account's models later does the same; adding models does not, and neither does an account the budget paused, whose key then shows as not verified. An API key never appears in an argument, the log or `config.json`: the app passes it on standard input to the bridge, which keeps it in `~/.codex-claude-bridge/credentials.json`, readable only by you and excluded from Time Machine. Each key is bound to the address it was saved for. Open an account to see its models, turn it off, replace its API key or remove it. Removing an account deletes its key; its older chats get a clear message instead of reaching another account.

Without any provider, installation still completes with no bridge models, and the panel offers **Add Provider**.

### Usage and budget

**Settings → Usage** shows tokens, cache reads and writes, and the estimated API cost for today, the last 7 or 30 days or this month, by account and by model. It reads counts the bridge records per day and route, never prompts, replies or keys. Subscription and free routes are included in the tokens but add no cost.

Set a **monthly budget** for metered and credit routes. Codex Bridge notifies you at 50%, 80% and 100% of it and, if you choose **Turn off paid accounts**, pauses those accounts at 100% until you turn them on again in Providers. Spending starts again from zero on the first of each month. The budget uses estimated costs and is checked every ten minutes while the menu bar app is open, so spending can pass it between two checks or while the app is closed. When one check passes several thresholds, you get only the highest.

**Stop** asks for confirmation, stops the service and switches the managed Codex route back to ChatGPT's direct endpoint. Quit and reopen Codex to remove bridge models from its picker and use OpenAI directly. The bridge stays stopped through app relaunches, logins and app updates until you choose **Start Bridge**. Start verifies the service, then restores the bridge route; quit and reopen Codex to load its models again. Stopping or restarting can interrupt active turns.

### Notifications

Choose **Turn On** in **Settings → Notifications** to let Codex Bridge notify you while the menu bar app is open:

- **New models discovered.** The app reads the catalogs of installed CLIs a minute after it opens and then every six hours. API accounts are not checked on this schedule. Their catalog is read when you test or check the connection, or when you choose the account in **Settings → Models** and refresh. A provider's first catalog sets the baseline. Later additions arrive in one notification that opens them in **Settings → Models**, where you turn on the ones you want. These CLI checks read metadata only and change no settings. For a Claude account with an API key they also check the key with Anthropic, at no cost.
- **Update available**, once per version.
- **Bridge stopped unexpectedly**, when it hasn't restarted on its own within about two minutes, and **Bridge not responding**, when it runs but fails two checks in a row. A bridge you stopped yourself is not reported.
- **Disconnected from Codex**, when Codex's configuration no longer points to the bridge.
- **Sign-in needed**, when an account with models in Codex is signed out. Checked every six hours.
- **API account problems**, when a provider refuses the API key, runs out of credit or stops answering a request.
- **Low credit**, when a dollar balance or an OpenRouter key's spending cap falls below the amount you set. Checked every ten minutes.
- **Budget thresholds**, at 50%, 80% and 100% of the monthly budget set in Usage.

You can turn off each notification in **Settings → Notifications**. The panel and the dot on the menu bar icon mark a bridge that stopped or is not responding, an update and new models. Quitting the menu bar app ends these checks and leaves the bridge running.

The Apple Silicon build bundles Node and the bridge dependencies. To build a locally signed DMG from source, run `bash macos/package.sh` with Xcode, FlowDeck and npm installed. The script writes the image to `macos/dist/`.

### Homebrew

On Apple Silicon with macOS Ventura or later, Homebrew can download and verify the public release directly. Installing does not require a GitHub account or the GitHub CLI.

```bash
brew install --cask danielebogo/tap/codex-bridge
```

Open **Codex Bridge** from **Applications**. If macOS blocks it, see [First launch on macOS](#first-launch-on-macos). In the menu bar, choose **Install Bridge** or **Migrate Existing Bridge**, then quit and reopen Codex.

Trust the service-management command once for updates and removal:

```bash
brew trust --command danielebogo/tap/codex-bridge
```

Finish active turns and quit Codex before upgrading or removing its running bridge:

```bash
brew codex-bridge upgrade
brew codex-bridge uninstall
```

See the [Homebrew tap](https://github.com/danielebogo/homebrew-tap) for instructions to adopt an app already in Applications.

### First launch on macOS

If macOS displays **Codex Bridge Not Opened** when you open the app from **Applications**, follow these steps for the copy you installed from this project's GitHub release or Homebrew tap.

1. Click **Done** in the macOS alert.
2. Open **System Settings → Privacy & Security** and scroll to **Security**.
3. Click **Open Anyway** next to the message about Codex Bridge.
4. Confirm **Open** in the dialog and authenticate if prompted.

macOS remembers the exception for the app. See [Apple's guide to opening apps safely](https://support.apple.com/en-us/102445).

### In-app updates

The app looks for a newer stable release at launch and when you open its menu bar panel, at most once a minute automatically. You can turn this off in **Settings → General**. Choose **Check for Updates…** to check immediately. A GitHub account is not required. When a verified package is available, the panel shows its version and an **Install and Relaunch** button, which opens Sparkle to confirm and install it. A release without a package the app can install shows **View Release** instead. Finish active Codex turns before updating. The app restarts its bundled bridge after the update unless you had stopped it.

The Homebrew cask is marked as self-updating, so an in-app update does not conflict with Homebrew. Current Homebrew versions compare the version of the installed app and leave a newer one in place.

For a release that supports in-app updates, upload the ZIP produced by `bash macos/package.sh` to the GitHub release draft first. Read the ZIP's asset ID from the GitHub release API, then run `CODEXBRIDGE_SPARKLE_TOOLS_DIR=/path/to/sparkle/bin bash macos/sign-appcast.sh /path/to/Codex.Bridge-VERSION-arm64.zip ASSET_ID`. The script signs the ZIP and appcast with the `com.danielebogo.codexbridge` key in the macOS Keychain and saves `appcast.xml` next to the ZIP. Attach the appcast and DMG and publish the release.

## CLI setup

```bash
git clone https://github.com/danielebogo/codexbridge.git && cd codexbridge && bash ./scripts/install.sh
```

Already cloned? Run `bash ./scripts/install.sh` once from the checkout. Setup registers `codexbridge` in `~/.local/bin`, so subsequent commands work from any directory. The bridge discovers models automatically.

Then **quit Codex completely (Cmd+Q) and reopen it**. Open the model picker: the detected Claude, Grok and Gemini models are listed after GPT. Pick one and send a message. Provider installation and login are prerequisites; setup reports a missing or logged-out CLI and can continue with another ready provider. If none is ready, setup still installs the bridge with no extra models and says so; sign in to a CLI and rerun it, or add an API account in **Settings → Providers**.

The installer:

1. Finds `node` and any installed provider CLIs, including configured executable paths and common installation locations.
2. Installs the bridge's Node dependency with `npm ci`.
3. Reads each ready CLI's model catalog without sending a prompt, then writes `~/.codex-claude-bridge/config.json`. Claude aliases are pinned to their resolved model IDs (update older CLIs that omit these); Grok uses the ACP model IDs and capabilities. Antigravity groups Gemini effort variants under one model.
4. Starts a background service on `127.0.0.1:18787` that runs at login and restarts if it crashes. Logs go to `~/Library/Logs/codex-claude-bridge.log`.
5. Backs up `~/.codex/config.toml`, then configures the selected provider. The built-in OpenAI provider gets one line at the top:
   ```toml
   openai_base_url = "http://127.0.0.1:18787/<private-token>/backend-api/codex" # codex-claude-bridge
   ```

For a selected custom provider pointed at the standard ChatGPT backend, setup changes only that provider’s `base_url`; uninstall restores its exact original line. Other custom endpoints are left unchanged and setup stops before changing the service.

The installer generates a random 256-bit capability in `~/.codex-claude-bridge/local-auth.json` and writes the actual URL automatically. Treat that URL as a credential. On macOS/Linux the bridge directory is `0700`, and the capability, managed Codex config and its backups are `0600`. Setup verifies a fresh HMAC challenge before changing the route; the probe sends no capability. Ordinary `/health` exposes only liveness. This isolates callers without access to those private files; processes running as your user that can read them remain trusted. Request-supplied sandbox and project metadata are accepted only after authentication and are not a sandbox for Claude's native tools.

When upgrading from a version without local authentication, rerun the installer and restart Codex so it loads the private URL. A source-only update rejects the old unauthenticated route. The installer restarts the bridge, so perform that migration when your chats are idle.

### The codexbridge command

| Command | Action |
|---|---|
| `codexbridge install` | Install or reinstall the bridge, discover models, and configure Codex. Restarts the service. |
| `codexbridge add` | Discover new supported provider CLIs and refresh their model catalogs. Keeps the service and active turns running. |
| `codexbridge list` | Show configured bridge model IDs, providers, and picker visibility. |
| `codexbridge remove <name>` | Hide one model ID or all models of a CLI provider, such as `claude` or `copilot`, from the picker. Existing chats can still use those routes. |
| `codexbridge hide <id>` | Hide one model ID from the picker, even when it is also a provider's name. Existing chats can still use its route. |
| `codexbridge show <id>` | Show one hidden model ID in the picker again, without contacting providers. Also ends an explicit `hidden` flag on that model. |
| `codexbridge add <account> <model>...` | Add only the named models that a CLI provider, such as `claude` or `droid`, or a named account offers, leaving other new and hidden models out. |
| `codexbridge account add <claude\|grok\|copilot> <name>` | Add a separate account with its own login directory. Google Antigravity and the [other agents](#other-agents) support one account each. |
| `pbpaste \| codexbridge account add claude <name> --api-key` | Add a Claude account that uses an Anthropic API key and pays per token. The key is read from standard input. |
| `pbpaste \| codexbridge account add copilot <name> [host] --api-key` | Add a Copilot account that uses a fine-grained GitHub token. `host` is only for a company on `ghe.com`. |
| `codexbridge providers` | List the providers an account can use, what each one needs and the addresses to choose from. |
| `pbpaste \| codexbridge account add <provider> <name> [address] [--models <id,id>]` | Add an API account. `address` is an endpoint, a region or one of the provider’s own addresses, and `--models` names Azure deployments or the models of a provider that does not list them. NVIDIA’s free trial API may record prompts and responses, so avoid sending confidential code through it. The API key is read from standard input, never from an argument. Then choose its models with `codexbridge add <account> <model>...`: an API account can offer hundreds, so none are added on their own. |
| `codexbridge account models <account> <id,id>` | Replace the models of an account that names its own. |
| `pbpaste \| codexbridge account add custom <name> <url>` | Add an OpenAI-compatible API at `url`, which must use https unless it runs on this Mac. The key is read from standard input. |
| `pbpaste \| codexbridge account key <account>` | Replace an API account's key. |
| `codexbridge account disable <account>` | Turn off a provider or named account. Its models leave the picker, and existing chats can still use them. `account enable` restores the same models. |
| `codexbridge account pause <account>` | Turn off an account and stop its existing chats too. `account enable` turns it on again; `account disable` keeps it paused. |
| `codexbridge account pause-paid` | Pause every metered and credit account at once, as the app does when the monthly budget is reached. |
| `codexbridge account remove <account>` | Remove a provider or named account. Its older chats explain that it was removed. The CLI's login is not deleted; an API account's key is. |
| `codexbridge locate <path>` | Use a provider's command, such as `claude` or `droid`, installed where discovery does not look. |
| `codexbridge sign-in <account> [host]` | Open the CLI's own sign-in in Terminal for a provider or named account. `host` is only for Copilot at a company on `ghe.com`. |
| `codexbridge rename <id> <name>` | Change a model's name in the picker. An empty name (`""`) restores the original one. The model ID stays the same. |
| `codexbridge stop` | Stop the macOS bridge, restore Codex's direct ChatGPT route, and keep it stopped until `codexbridge start` or `codexbridge install`. Restart Codex to hide bridge models. Interrupts in-flight turns. |
| `codexbridge start` | Start a stopped bridge, verify it, and restore its Codex route. Leaves a running bridge alone. |
| `codexbridge restart` | Reload the installed macOS LaunchAgent and wait for the bridge to respond. Interrupts in-flight turns. |
| `codexbridge keep-running <on\|off>` | Choose whether the bridge starts at login and restarts after an error (`on`, the default), or only when you start it (`off`). With `off`, Codex uses its direct ChatGPT route after a login until you start the bridge. After an error, run `codexbridge start` or `codexbridge stop`, because Codex still points to the bridge. Does not interrupt turns; a running bridge applies the change to errors the next time it starts. |
| `codexbridge connect` | Point Codex at the running bridge again after its setting in `config.toml` was removed or changed. Leaves a custom endpoint alone and does not interrupt turns. Quit and reopen Codex afterwards. |
| `codexbridge port <number>` | Move the bridge and its Codex route to another local port, from 1024 to 65535. Restarts a running bridge; if it does not become healthy, the old port is restored. Quit and reopen Codex afterwards. |
| `codexbridge status` | Show whether the bridge responds, with port, PID, uptime, and running revision when available. Read-only. |
| `codexbridge doctor` | Check the launcher, running bridge, Codex route and configured provider executables. Read-only. |
| `codexbridge uninstall` | Stop the service and restore the original Codex route. Retains the command and bridge settings for a later reinstall. |
| `codexbridge --help` | Show available commands. |

If the bridge stops responding, run `codexbridge restart` to reload the saved LaunchAgent. The command keeps your existing settings and provider logins and reports success after verifying the local listener.

Run `codexbridge doctor` to compare this checkout with the running service, verify the configured Codex route, and see which provider executables and model routes are available. It counts routes still usable by existing chats and shows how many appear in the picker. It reports the Git revision captured when the service started, where available, and marks checkouts with local source changes. The command uses only local checks and health requests. It does not launch provider CLIs, send prompts, verify login or quota, write settings, or restart the bridge. Exit status `1` indicates a failed check. An older bridge can verify listener identity, but cannot report its running revision or loaded models. An optional provider that is absent is informational. If you updated an existing checkout with Git, run `npm ci` in that checkout to install the parser used by doctor.

Use `codexbridge list` to copy an exact model ID, then run `codexbridge remove grok-4.7` to hide that model or `codexbridge remove grok` to hide the whole provider. Run `codexbridge show grok-4.7` to show one model again, or `codexbridge add` to restore all hidden models the provider lists, including matching manual routes. Only `codexbridge show` changes an explicit `hidden` flag. The picker reflects changes on its next catalog refresh.

After installing and signing into any supported CLI, run `codexbridge add`. It also refreshes models added by an existing provider. Codex sees the changes on its next model-catalog refresh.

The first installer run registers the command even if a provider still needs login. To register only the command from an existing checkout, run `node scripts/codexbridge.js setup`. If `~/.local/bin` is absent from your PATH, add `export PATH="$HOME/.local/bin:$PATH"` to your shell startup file (usually `~/.zshrc` on macOS) and open a new terminal. The launcher uses this checkout; keep it in place, or rerun setup after moving it. With Homebrew Node, the launcher and LaunchAgent use the stable path for the selected formula so they can start after Homebrew replaces its versioned binary.

**Uninstall:** `codexbridge uninstall` (or `./scripts/uninstall.sh`) stops the service and removes the managed route. Restart Codex afterwards.

### Provider discovery and optional configuration

For **Google Antigravity**, install the [Antigravity CLI](https://antigravity.google/docs/getting-started/?tab=cli), then run `agy login` in Terminal. In the menu bar app choose **Settings → Providers → Add Provider**, which can also open the sign-in and add separate Claude Code or Grok accounts, or run `codexbridge add`. Check `agy models` for the Gemini models and effort levels available to your account. For example, the variants of Gemini 4 Hydrogen appear as a single model with a reasoning selector. The bridge uses your existing CLI login and does not pass shell API keys to `agy`.

Antigravity runs over ACP with the Codex tools offered for the current turn. The bridge declines native permission requests and checks the session, server and tool before approving an individual Codex MCP call. Codex still applies its own permissions. A side chat gets a separate native session. Compaction requires an existing session and an advertised `compact` command. If a model or reasoning level becomes unavailable, refresh the catalog and choose an available option.

For **GitHub Copilot**, install the [Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli), then run `copilot login` in Terminal or add a token in **Add Provider**. It runs over ACP like Antigravity: its own tools and built-in MCP servers are off, only the Codex tools offered for the current turn are available, and Codex applies its own permissions to each one. The bridge ignores GitHub tokens, hosts and `COPILOT_ALLOW_ALL` found in the environment. Its models are named "(GitHub Copilot)" and get their own IDs, such as `copilot--gpt-5.4`, because Codex can already have a model with the same name. A side chat starts a new session by replaying history, since Copilot cannot fork one. Listing its models opens a session without a prompt, which Copilot leaves out of its history.

#### Other agents

Six more agents run through their CLI's ACP server. Install the CLI, then sign in from **Add Provider** or with `codexbridge sign-in <name>`:

| Name | Agent | Command |
| --- | --- | --- |
| `qoder` | [Qoder](https://docs.qoder.com/cli/installation) | `qodercli` |
| `junie` | [JetBrains Junie](https://junie.jetbrains.com/docs/junie-cli.html) | `junie` |
| `bob` | [IBM Bob](https://bob.ibm.com/docs/shell) | `bob` |
| `droid` | [Factory Droid](https://docs.factory.com/cli/getting-started/quickstart) | `droid` |
| `augment` | [Augment Code](https://docs.augmentcode.com/cli/overview) | `auggie` |
| `devin` | [Devin](https://docs.devin.ai/cli) | `devin` |

- The bridge keeps a separate login and settings for each one in `~/.codex-claude-bridge/agents`. Your own configuration of that CLI is neither used nor changed, because its hooks and MCP servers would act outside Codex's approvals. That is why you sign in again here.
- The agent starts in an empty folder and reaches your project only through Codex's tools. The bridge gives permission for one offered Codex tool at a time and stops the chat if the agent runs a tool of its own.
- **Droid, Augment and Devin can still act without Codex asking you**, and Add Provider says so before you connect them. Droid cannot turn off its shell and file tools, so the bridge refuses each one with a hook. Augment can add tools connected to your account, such as Linear or Jira, that run on its servers. Devin's shell, file and web tools are off, but it is not confirmed that nothing else stays on. The chat stops when another tool runs, but by then that tool may already have acted.
- Junie stops a Codex tool after one hour. Bob chooses its own model, so it has a single entry named Auto. Droid and Augment shorten long conversations by themselves and cannot do it when Codex asks.
- None of them has been tried with an account. Their real CLIs were checked without one, and Droid and Bob also with a local test model.

The bridge can also run Grok Build through its existing Grok login. Install and sign in to the official `grok` CLI separately. No API key is required by this adapter: it requests cached-token authentication and removes `XAI_API_KEY` from the child environment. Access and usage remain governed by your Grok account; a successful login or model listing does not establish your remaining quota.

Run `codexbridge add` after installing or signing into another supported provider, or to refresh the available models. Discovery also runs during installation. The add command updates configuration without restarting the running bridge. It preserves unrelated settings, custom routes, custom slugs, and explicit `hidden` flags. Routes added by discovery use `discovered: true`; when no longer listed, they remain routable for existing chats with `discoveryHidden: true`, which hides their picker entry until discovery finds them again. Each discovery changes `catalogRevision`, which keeps an older discovery still in progress from overwriting it; you never need to edit it. Retired default routes such as Fable 5.1 remain hidden.

Discovery uses Claude's persistent CLI login, ignoring terminal-only authentication and routing overrides that the background service would not inherit. Discovery reads metadata only. It does not send paid model prompts or test your remaining quota. Grok's fast variant appears as a separate choice if the CLI lists it; setup never selects it automatically. Context size and reasoning levels reported by the CLI are carried into the catalog.

You can still edit the `models` array in `~/.codex-claude-bridge/config.json` for manual routes. Entries without `provider` remain Claude entries and accept the legacy `claudeModel` field. Explicit entries use `provider` (`claude`, `grok`, `antigravity`, `copilot` or one of the [other agents](#other-agents)) and `model`. A custom example is:

```json
{
  "slug": "my-grok",
  "displayName": "My Grok 4.7",
  "provider": "grok",
  "model": "grok-4.7"
}
```

`models` replaces the source defaults. The installer merges discovery into the effective list without duplicating a provider/model already represented by a manual route. A slug collision with another native model stops installation instead of reassigning that route. A live slug cannot change provider or connection; add another slug and hide the old entry instead.

For executables in custom locations, use the command's name followed by `Path` in that config, such as `claudePath`, `agyPath` or `droidPath`, or `CODEX_CLAUDE_BRIDGE_` followed by the command in capitals during installation, such as `CODEX_CLAUDE_BRIDGE_CLAUDE`. Model data and executable paths hot reload for future turns; active turns retain the configuration they started with. Other service settings need an idle restart. Use `codexbridge add` to refresh models; run `codexbridge install` while chats are idle when you need to reinstall the service.

The internal Grok adapter speaks ACP on stdin/stdout, translates its events into the shared native-turn stream, and supplies Codex MCP tools per session. Grok's native permission decisions are handled without interactive prompts; read-only/plan, workspace and full-access requests select the corresponding Grok sandbox profile. Codex-run tools continue through Codex's own approvals. Unknown permission requests are denied. Grok authentication errors stay on the Grok route and never reroute the prompt to Claude or GPT. Housekeeping calls still use GPT.

Native session markers and on-disk ownership are provider-scoped. Switching providers starts a new native session with the available Codex history, using the existing history limits; it never passes one provider's session ID or pending tool result to another. Same-provider follow-ups resume their native session. Grok forks start a separate session by replaying history because the observed ACP interface does not expose native forking. Send that fork a normal Grok message before compacting it; compaction cannot mutate its parent's session. Compaction requires an existing Grok session and the native `compact` command, and failures leave Codex's history intact.

Grok token telemetry is preserved only when reported by ACP. A total token count is not converted into an invented input/output split or a context-meter estimate. Grok's native MCP timeout can be shorter than the bridge's 24-hour outer wait; its [documented default](https://docs.x.ai/build/settings/reference) is 6,000 seconds. A 24-hour native tool wait has not been verified.

### Optional model bar

[Codex Model Bar](https://github.com/EthanSK/codex-model-bar) is a separate macOS companion app with one button per model below the Codex window. It reads Codex's model list, so the Claude models supplied by this bridge appear alongside GPT models. The bar switches the open task through Codex's own `/model` menu. Ordinary model requests finish at Return after one filtered-menu readiness check; reasoning requests finish at the last shortcut, reading intermediate effort labels only when another relative press depends on them. The existing background watcher reports the actual selection without a final blocking verification loop; a background check then warns if the requested model or effort does not appear within 5 seconds, without delaying the next click. The combined Astra/Ultrafast action retains confirmation before its dependent speed command. The bridge works without the bar; the bar's repository has its own source-build and Accessibility setup instructions.

The bar also has a reasoning slider and three speed icons for Standard, Fast and Ultrafast, with a double bolt for Ultrafast. Fast and Ultrafast paste Codex's `/fast` or `/ultrafast` with Command-V followed by HID Return, using Agent Flow's foreground input sequence. They have no command-menu isolation, verification or menu-settling pauses; the clipboard command stays available for a lagging paste reader. Repeating an active command returns to Standard, like typing it yourself. Standard alone reads which toggle to turn off because Codex has no `/standard`. The fixed `speed-up` URL sends one `/ultrafast` toggle and `speed-down` sends one `/fast` toggle. Agentic Mouse opens these without activating the bar and uses `speed-cancel` on release to clear queued work; stale queued requests expire. The bar reports a requested speed, not proof of native acceptance. Three seconds later, a background check warns if `/fast` or `/ultrafast` was left unsent in the message box. The installed 1.2.26 paste flow was confirmed by the user to work better; the bar's README records the remaining live model/reasoning check for 1.2.27.

The bridge offers **Fast** for Fable 5.2 and Opus 5.5 through Claude Code’s native Fast Mode. It also offers **Fast** on Grok 4.7 when the Grok 4.7 Fast route is available. Codex’s speed choice applies to the next native turn and leaves the selected reasoning effort intact. Fast uses the provider’s own availability and billing rules. Claude Fast uses [paid usage credits on subscriptions](https://code.claude.com/docs/en/fast-mode#requirements), and [Grok Build prices its Fast variant separately](https://docs.x.ai/developers/pricing).

On macOS, `RunAtLoad` and `KeepAlive` in `~/Library/LaunchAgents/com.codex-claude-bridge.plist` start the bridge when you log in and restart it after an exit. `codexbridge keep-running off` turns both off. Check registration with `launchctl print gui/$(id -u)/com.codex-claude-bridge` and check the listener with `curl http://127.0.0.1:18787/health`. This reduces interruptions, but it cannot cover a failed login, a missing Node installation, a port conflict, or other system failures.

## What you get

| In Codex | In Claude Code |
|---|---|
| Model picker entry (default: Opus 5.5, Fable 5.2; Fable 5.1 hidden but retained for existing chats) | `claude --model …` |
| Reasoning effort | `--effort` (low … max) |
| Full access / workspace-write / read-only | `bypassPermissions` / `acceptEdits` / `dontAsk` |
| Plan mode | `--permission-mode plan`; the plan comes back as Codex's plan card |
| Chat's project folder | working directory |
| AGENTS.md, including your global one | appended to Claude's system prompt |
| Your Codex skills | listed for Claude, which reads a SKILL.md when a task matches |
| Codex memory block | included in Claude's system prompt when Codex sends it |
| Codex's tools (`exec`, Computer Use, sub-agents, questions, …) | offered to Claude as `mcp__codex__*`; Codex runs each call itself and returns the result to the same Claude turn |
| Each chat | its own Claude session (`--resume`) |
| Forked chats that reach the bridge | their own fork of the parent's session (`--fork-session`) |
| Compact (auto or `/compact`) | Claude Code's `/compact` |
| Stop button | interrupts Claude |
| Attached images | passed to Claude |

In the chat:

- Claude's text streams as normal replies.
- Thinking and each tool step (edits with +/− line counts, commands, searches, todo lists, subagents) show in Codex's thinking/status area.
- Web searches and page fetches show as Codex's native search cards.
- File changes appear in Codex's diff view like any other change in your repo.

Codex housekeeping requests made while a Claude model is selected, such as thread titles, are answered by your top GPT model.

### Claude runs as Claude Code, not as a model inside Codex's agent

Claude uses Claude Code's own tools (file edits, subagents, …), plus the CLAUDE.md, memory, skills and MCP servers from your Claude Code setup. From Codex it gets your AGENTS.md, your Codex skills list and memory block, the chat's folder, the permission mode and the chat so far. That's why your AGENTS.md rules and Codex skills still apply. Claude Code records its system prompt when a session starts, so a later change to Codex memory may need a new Claude session or compaction to take effect.

### Codex's own tools, run by Codex

Each Codex request lists the tools Codex offers its own models. The bridge gives those tools to Claude as a small per-turn MCP server, named `codex`, so Claude sees names such as `mcp__codex__exec`, `mcp__codex__cua_repl__js` and `mcp__codex__request_user_input`. Claude doesn't connect to those tools directly. When Claude calls one:

1. The bridge ends the current Codex response with an ordinary tool call, as a GPT model would.
2. Codex runs the tool with its own executor. That covers its approvals, tool cards, task and app tools inside `exec`, and turn metadata for Computer Use.
3. Codex sends the result in its next request. The bridge passes it to the Claude process that is still waiting, and that process carries on in the new response.

On macOS, the bridge launches every provider's CLI through `/usr/bin/sandbox-exec` for catalog checks, turns and compaction. The profile denies native reads and writes in Desktop, Documents, Downloads, Pictures, Music, Movies, the Photos folder under Library, iCloud Drive, Library/CloudStorage, /Volumes and /Network. Children inherit these restrictions, including in full access mode. If macOS cannot apply the profile the bridge does not retry without it. Other sandboxes that a CLI tries to start inside this one may fail.

You can chat in a protected project. The native CLI starts in an empty directory, while Codex keeps your original workspace. When a workspace call needs a protected folder, Codex shows the provider and folder with four choices.

- **Deny** blocks the request and further attempts for that folder in this turn.
- **Allow once** covers one pending tool call, which may contain more than one command.
- **Allow for this chat** remembers the folder for the same provider and conversation across turns and restarts.
- **Always allow** remembers the folder for that provider across conversations.

Open **Settings → Privacy** in the menu bar app to see and revoke remembered permissions. Revocation applies to subsequent calls. The bridge keeps these decisions in private files under `~/.codex-claude-bridge/folder-grants`. Claude Code, Grok and Google Antigravity each have separate grants.

For work outside the project, use an explicit working directory. Recognized commands targeting a temporary file, including saving and opening an HTML mockup, do not request unrelated project access. The bridge checks literal protected paths but cannot identify every path computed by scripts. Ambiguous commands and the general JavaScript executor can still trigger a project confirmation.

On supported Codex clients, the bridge requests approval to launch a local file with macOS `open` outside the sandbox. Save the file first, then use a separate `open` command with an absolute path. For a recognized quoted heredoc followed by opening the same file, the bridge keeps the save sandboxed and requests launch approval only after the save succeeds.

The bridge never changes macOS privacy settings. Codex applies its own approvals and still needs the underlying macOS permission. If the client cannot show a confirmation card, the bridge withholds the operation. You can attach the files instead. The native sandbox does not control Codex tools, other system services, or network connections.

Outside Plan mode, when Codex offers a workspace executor on macOS, the bridge removes Claude's native Bash, Glob and Grep tools. Otherwise Claude receives targeted rules for broad `find` commands. The bridge rejects common disk and home scans in structured Codex shell calls. This check cannot evaluate arbitrary scripts or JavaScript inside `exec`.

Outside Plan mode, Claude and Grok prefer Codex's workspace executor for ordinary file reads, searches, and shell commands when Codex offers it. The bridge marks the workspace command to load upfront in Claude Code so it can be selected from the first request. Consecutive reads, searches, and shell commands that Claude executes itself share a live activity block, with command and search details kept in the reasoning section. For delegated operations, Codex applies its sandbox and approvals and displays the native activity entries. Available provider tools depend on the platform and the offered Codex tools. Hosted tools such as Codex's web search are left out because Claude Code has its own. When Codex offers Computer Use this way, the bridge stops starting its direct Computer Use connection. Codex's own executor supplies the right task context for it, including the in-app browser. The direct connection is a fallback for Claude and Grok when those tools are missing. Antigravity only receives tools offered by Codex.

Other details:

- Codex applies its own approval policy to these calls, so they are pre-approved in Claude (`--allowedTools mcp__codex`). Plan mode is the exception: there, Claude's read-only rules still apply.
- Codex's `exec` tool lists every nested tool in its description, about 17 KB. For bridged turns the bridge raises Claude Code's 2,048-character MCP description limit (`CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH`) to the longest Codex description. That higher limit also applies to your other MCP servers in those turns.
- One MCP call can wait up to 24 hours (`MCP_TOOL_TIMEOUT`). The bridge also enforces an independent 24-hour deadline for ordinary tool handoffs. The short clock used after an asynchronous question keeps its own 135-second deadline.
- A WebSocket disconnect after tool handoff allows reconnection. After 10 seconds of waiting, then once per minute, the bridge checks for an explicit `turn_aborted` or `task_complete` event timestamped at or after handoff and matching the exact Codex thread and turn. It reads up to 128 KiB plus one boundary byte from the matching local session or archived rollout in `CODEX_HOME` (default `~/.codex`). It does not scan other chats, log the contents or send them to a provider. Missing IDs, unreadable files and unfamiliar formats leave the wait in place. Set `monitorCodexTurnEnd` to `false` to disable these checks.
- Questions use Codex's question card, not Claude Code's own `AskUserQuestion`, which Codex can't show; the bridge turns that tool off when Codex offers a card. The desktop app’s `request_user_input_async` acknowledges the question before you answer. When Codex offers its interruptible clock, the bridge keeps a single pending Claude question on the current turn for up to two minutes. New input wakes the wait immediately, and your answer reaches Claude with the question result. If the wait expires, Claude can repeat the question and choices as text. Clients without the clock retain the asynchronous handoff, with your answer arriving as a later message. The CLI's `request_user_input` only works in Plan mode, so elsewhere Claude asks in plain text.
- A message you send while a tool runs is added to that tool's result, including base64 image attachments. Full-history replays retain messages before or after the result, using the pending call's marker as the boundary; earlier messages are not sent again. So is a message sent after stopping the turn, if Codex returned the results. Image URLs in this MCP continuation appear as URLs rather than image pixels because MCP image blocks require base64 data.
- If a new message arrives on the task without those results, the bridge stops the waiting Claude process. It then resumes the session normally, and the unanswered call and anything Codex recorded appear as context.
- The same happens when the chat continues on GPT instead, for example Stop, then a message with GPT selected. Two conditions apply: the GPT turn carries that chat's thread ID, and its history still contains the pending Claude call or marker. GPT is never delayed while Claude stops. Prewarm frames, title and summary requests, side chats and sub-agents (which have their own thread IDs), and agent calls that only share the thread ID leave a waiting tool alone.
- Stopping is bounded. The bridge captures Claude Code's descendants before sending SIGINT, so Claude can save its session and close its own tools. After 4 seconds, any survivors get SIGTERM, then SIGKILL 4 seconds later, including children left behind by a parent that has already exited. The bridge uses `ps` and process start times to follow only that tree, and waits for cleanup before an idle reload. If a leftover process keeps Claude Code's output pipe open after it exits, the bridge releases the pipe after 5 seconds.
- A dropped WebSocket does not stop a waiting tool: a reconnecting Codex can still return the result. Long tools keep their 24-hour limit. Nothing is cancelled if Codex quits or never sends that chat another request. Such turns show as waiting in `/health` and in the log described under Troubleshooting.
- Claude subprocesses receive the current Codex chat's UUID as `CODEX_THREAD_ID`, including during compaction. Local helpers can use it to locate the right chat. When the request has no valid chat UUID, the bridge removes any inherited value rather than borrowing its launcher's identity.

**Verified so far (September 2026, Claude Code 2.1.281, Codex CLI 0.155):** in real Opus turns through the Codex CLI, `exec` ran a shell command that Codex itself executed and displayed. Computer Use read desktop and Chrome state. Two Codex calls followed by Claude's own Bash all finished in one Claude process. The desktop app's task tools (pin, rename, messaging) and the in-app browser weren't tested through this path at the time of writing.

**History:** a September 2026 prototype that connected Claude straight to the desktop app-tools server was rejected by the app's native-pipe peer check, and was removed. Don't disable that check to work around this.

### GPT and Claude sub-agents

Claude can use Codex's `collaboration` tools to spawn GPT or Claude children, receive their replies, and send follow-ups. The bridge declares Claude's collaboration arguments as plaintext with `encrypted_function_args: []`; without that field, Codex treats the message as ciphertext and GPT rejects it with `invalid_encrypted_content`. Native OpenAI encrypted messages remain untouched.

Claude Code's native background `Agent` tasks have a different lifetime: the bridge runs one Claude process per turn, and those background tasks end when that process exits. Claude is told to wait for native foreground agents before finishing, or use the offered Codex collaboration tools for work across turns, subject to the user's delegation instructions. This is guidance, not a guarantee that Claude will always choose the right tool; the bridge does not keep native background agents alive.

Codex delivers tasks and results as `agent_message` items. The bridge passes their readable text to Claude with the sender identified, including messages received while a Codex tool runs. When a child reply preempts `wait_agent`, Codex can omit both the wait call and its result from the next request. The bridge matches the surviving session marker to the pending wait in that same thread, then delivers the actual mailbox message without killing Claude and recording a false user cancellation. Human messages and Stop retain the existing cancellation path; another thread cannot wake the parent’s pending tool.

Messages from another desktop chat use a different shape: a `codex_app.send_message_to_thread` output containing `<codex_delegation>`, with an item ID and no `call_id`. The bridge preserves the whole delivery and its source chat, distinguishing it from a tool result or a new human instruction/permission. Unread deliveries are attached at the next Codex tool continuation, or passed on the next Claude turn, even if Codex recorded them before a later bridge marker. Delivered IDs are retained in the existing session state to prevent duplicate delivery across resumptions, service reloads and forked compaction. The bridge cannot inject a message before Codex sends it in a request, or guarantee that Claude follows it; it does not poll transcripts or interrupt native work to fetch messages.

Verified on October 6, 2026 with the installed Codex binary against both an isolated bridge and the installed service: an Opus 5.5 parent spawned GPT-6.1 Sol and Fable 5.1 children, received both expected replies, then continued the GPT child and verified its previous reply. This does not repair already-recorded malformed encrypted items in failed children; spawn a fresh child after updating. Claude still cannot decrypt genuinely encrypted OpenAI content.

### Pasted text and Agent Flow messages

Agent Flow's speech and typed-text wrappers remain the current user request. When selected text precedes a request in the same message, the bridge preserves both verbatim, including the quotation boundaries. A selection-only block remains context. Older bridge versions treated these complete XML-led messages as earlier context and could substitute `(continue)` for the current request.

Codex can put a long paste in `Pasted text.txt`, followed by an empty `My request` heading. The bridge preserves the attachment references and the notice that the pasted text contains the request; Claude still needs to read those files and any referenced canonical prompt. An empty heading does not mean there is no request. To investigate a missed instruction, compare the Codex user message with the Claude transcript and its file-read results: successful delivery and reading do not prove that Claude followed the instruction. Regression tests use a fake Claude runner to check delivery on new and resumed turns, not model obedience.

### Switching models mid-chat

Switch freely. Switching doesn't make Codex compact the chat.

When a request contains Codex's `<turn_aborted>` note, earlier user instructions stay in history instead of being joined to the new request. A new request following that note in the same message is preserved too.

| Switch | What the next model sees |
|---|---|
| GPT → Claude, first time in a chat | A new Claude session with the chat so far as text: your messages, GPT's replies, and GPT's commands with their output (each output cut to 2,000 characters). Only the latest 60,000 text characters are passed. Earlier user and tool-result images are also passed as image blocks, labelled as history. GPT's reasoning is encrypted by OpenAI, so Claude never sees it. |
| Back to Claude later | Claude resumes its own session and gets only what happened since its last reply. |
| Claude → GPT | Claude's replies, as normal assistant messages. Not Claude's thinking or tool steps. Claude's file changes are on disk, so GPT can read them. |
| You edit an earlier message | Claude starts a new session from the chat as it now looks. |
| Fork that reaches the bridge | Its own fork of the parent chat's Claude session. |

### Compaction

Codex still decides when to compact: automatically, or when you run `/compact`. The bridge reports Claude's real token count and context window, so Codex's context meter is accurate. When Codex compacts a Claude chat, the bridge runs Claude Code's own `/compact` on the Claude session. Claude Code can also compact by itself during a turn ("Compacted context").

A side chat that inherits another chat's Claude session forks it before compaction, including when the inherited marker is older than the parent's latest turn. Older bridge versions compacted and reassigned the parent's session instead, causing the parent to start fresh on its next message. Failed compaction now returns an error without replacing Codex's history with a success marker. Existing sessions affected before the fix are not rewritten.

Compacted history doesn't carry across models:

- After Claude compacts, GPT gets a note that earlier Claude turns were compacted. It can't see their details.
- After GPT compacts, OpenAI's summary is encrypted, so Claude can't read it. Claude gets a note in its place.

For long chats, stick mainly to one model and switch for second opinions.

### Cost and caching

- Each model uses its own account: Claude your Claude login, GPT your ChatGPT login. A model switch can make the next provider process the transferred context under that account's allowance.
- A fresh Claude session often has the largest uncached input: Claude Code's setup, your AGENTS.md, the skills list and transferred chat. Shared prefixes can already be cached, and later compaction or setting changes can also create fresh cache writes, so the first message is not always the most expensive.
- Normal follow-ups resume the same Claude Code session. A new `claude` process does not imply a fresh conversation or cache miss; the provider caches matching prompt prefixes on its server. Cache hits depend on an unchanged prefix and an unexpired entry, and changing models, tools or reasoning settings can reduce reuse. Claude Code manages this cache; the bridge does not force a new model session for ordinary follow-ups or cache generated answers.
- Check the native Claude transcript's `usage.cache_read_input_tokens`, `cache_creation_input_tokens` and `input_tokens` to see actual reuse. Count each assistant message ID once because a streamed message can be recorded in several parts. This measures cached input, not a subscription discount or a guarantee for future turns.
- OpenAI can reuse a cached prefix when switching back to GPT, but Claude's replies and Codex tool calls/results are new input, and Claude's private native-tool history stays in Claude Code.

[Anthropic's prompt-caching documentation](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) explains that caching reuses processed input and does not change output generation.

### Checking transport and model quality

A healthy `/health` response only proves the service is up. Correlate the selected model and effort in the bridge log with the native Claude transcript; inspect the delivered user messages and tool results when an instruction or screenshot appears missing. Repeated `resume=…` lines and real cache-read counters establish continuity and reuse. They do not prove the model followed every instruction.

The bridge keeps Claude Code's own agent and selectively transfers Codex context, instructions and tools. It does not forward Codex's entire base/system prompt wholesale or make the two harnesses identical. Long text history and individual historical tool outputs have the limits described above; genuine OpenAI encrypted context cannot be read by Claude, and Claude's compaction marker cannot provide its private summary to GPT. These boundaries can change what the next model knows, even when its selected model and reasoning effort are correct.

`SendMessage {"to":"…","summary":"…"}` in Claude's tool summaries is Claude Code messaging one of its native agents. It is different from Codex's cross-chat messaging tool; the opaque recipient is an internal agent ID. Inspect the matching native tool call to find its task and actual message rather than guessing from the truncated summary.

## Configuration

`~/.codex-claude-bridge/config.json` (every key is optional):

```json
{
  "port": 18787,
  "claudePath": "/Users/you/.local/bin/claude",
  "models": [
    { "slug": "claude-opus-5-5", "displayName": "Opus 5.5", "claudeModel": "claude-opus-5-5" },
    { "slug": "claude-fable-5-2", "displayName": "Fable 5.2", "claudeModel": "claude-fable-5-2" },
    { "slug": "claude-fable-5-1", "displayName": "Fable 5.1", "claudeModel": "claude-fable-5-1", "hidden": true },
    { "slug": "claude-sonnet-5", "displayName": "Sonnet 5", "claudeModel": "claude-sonnet-5" }
  ],
  "hiddenModels": ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"],
  "permissionModes": { "workspace-write": "auto" },
  "fallbackModel": "gpt-5.5",
  "extraSystemPrompt": "",
  "debugDumpDir": null
}
```

- `models`: Claude routes and picker entries. Set `hidden: true` on a replaced version to remove its button from the picker and Model Bar while keeping existing chats usable. `claudeModel` is anything `claude --model` accepts (an alias or a full model name). Put the version in `displayName` (e.g. "Sonnet 5") so the picker shows exactly which model you get.
- `models[].alias`: optional picker name. It replaces `displayName` without changing the route.
- `connections`: additional accounts for a CLI provider. Each needs a permanent `id` (lowercase letters, numbers and hyphens), a `provider` (`claude`, `grok` or `copilot`), a `name`, and `configDir`, the absolute path of a login directory that no other connection uses. For example, `{ "id": "claude-work", "provider": "claude", "name": "Work", "configDir": "/Users/you/.claude-work" }`. The bridge passes that directory as `CLAUDE_CONFIG_DIR` or `GROK_HOME`; `codexbridge account add` creates the entry and an empty directory; then run `codexbridge sign-in <id>` and `codexbridge add`. Google Antigravity and the other agents support one account each. A model uses an additional account through its `connection` field, and models without that field keep using the provider's default login. Sessions, pending tool results and folder permissions are never shared between connections, and a connection that is unavailable reports an error instead of trying another one. `disabled: true` keeps an account out of the picker, `paused: true` (set with `disabled`) also refuses its existing chats, and `removed: true` retires it while its older chats get a clear message. For a provider's own login the entry holds only these flags, such as `{ "id": "grok", "provider": "grok", "disabled": true }`. An API account (`nim`, `openrouter`, or `custom` with a `baseUrl`) keeps its key in `credentials.json` beside this file: readable only by you, excluded from Time Machine, and used only for the address it was saved with. Never put credentials in `config.json`; unknown connection settings are rejected.
- `models[].pricing`: dollars per million input and output tokens, such as `{ "input": 0.4, "output": 1.6 }`. Discovery fills it in for OpenRouter models. The bridge counts tokens, failed requests and the estimated cost of each turn per day and route in `usage.json` beside this file, which the Usage page in Codex Bridge reads. It holds counts only, never prompts, replies or keys. Each turn keeps the price it ran at, a provider's own reported cost replaces the estimate, cached tokens are priced as input, and paid turns without a price are counted as unpriced. Subscription and free routes add no cost. Days older than about 13 months are dropped.
- `hiddenModels`: optional upstream model slugs to hide from the picker. They remain in the catalog so existing chats can still use them. The example hides the three GPT-5.6 entries; the default is an empty list.
- `permissionModes`: maps Codex's sandbox mode to a Claude Code permission mode.
- `defaultPermissionMode`: the Claude permission mode when Codex omits sandbox information or sends an unrecognized mode. Defaults to `acceptEdits`, which can still deny commands needing approval in a non-interactive turn.
- `fallbackModel`: the GPT model that answers housekeeping requests.
- `codexComputerUseMcpConfig`: found automatically when Codex's bundled Computer Use plugin is explicitly enabled. It's used only when a Codex request doesn't already offer Computer Use as a Codex-run tool. Set it to `null` to disable that fallback, or to a `.mcp.json` path to override discovery.
- `debugDumpDir`: disabled by default. When enabled, writes only structural type counts, never prompt text, field names, images, tool inputs/outputs, identifiers or paths. The directory is `0700` and files are `0600` on macOS/Linux. Retention is capped at 20 files, 1 MiB total and 24 hours, pruned on the next dump; recognized legacy raw bridge dumps in that directory are removed then. Unsafe symlinks or IO failures are reported in the log.
- `limits`: local resource controls, independent of provider context windows and usage quotas. `maxBodyBytes`, `maxDecodedBytes`, `maxWebSocketPayloadBytes` and `maxWebSocketQueueBytes` are optional positive integer operator caps; their defaults are `null`, so the bridge no longer imposes fixed 32/64 MiB conversation ceilings. Existing explicit overrides remain effective.
- `limits.maxBufferedBytes`: shared resource admission for WebSocket transports, HTTP input/decompression, estimated JSON working memory, native WebSocket context and pending/outstanding sends. Its default is derived from the smaller of one quarter of the Node heap ceiling, one eighth of physical RAM, and one eighth of a reported process memory constraint. Override it with a positive integer for this machine if needed. This accounts retained bytes and estimates JSON expansion; it is not a strict RSS guarantee. Native turns reserve memory for a subsequent full-history tool continuation before starting; matching continuations borrow that credit without starting another process. Optional replay caches are evicted under pressure so idle chats cannot permanently consume admission capacity. A busy budget returns retryable HTTP `503` or WebSocket `1013`; an explicit byte cap returns `413` or closes the WebSocket with `1009`.
- WebSocket receivers still need a finite whole-message buffer: the public `ws` API emits complete messages, including after decompression. Its receive ceiling is derived from one quarter of the buffering budget, reduced by an explicit payload cap, and clamped to the Node string capacity and the library’s signed 32-bit ceiling. Incomplete receives on different sockets are not part of completed-message admission; per-socket receive bounds and shared transport admission remain in force. Sends pause their source until callbacks complete and keep their queue reservation through completion/close.
- `limits.maxNativeProcesses` defaults to 32 across all CLI providers, shared by HTTP and WebSocket turns, tool waits and compactions. Existing turns can return tool results at capacity. New work receives a retryable capacity error. This limits concurrent native operations, including their adapters, not every descendant process.
- `limits.toolWaitTimeoutMs` accepts 1 through 86400000 for ordinary handoffs. Allow enough time for long commands and user approvals. Events received during a handoff count against `limits.maxBufferedBytes`. If they cannot fit, the bridge stops the affected turn and logs `held-events-overflow`.
- The bridge sends replies to the local Codex client without recompressing them. This uses more loopback bandwidth and avoids a second compression pass. It still accepts compressed requests and uses fast deflate for sends to the remote provider when negotiated. Frames queued during a remote connection attempt drain in order, one per write callback. The configured queue byte limit covers both waiting frames and the transport backlog.
- Other defaults remain `bodyTimeoutMs` 30,000, `maxConcurrentRequests` 32 HTTP requests and 32 active native WebSocket turns, `maxWebSocketQueueMessages` 64 pending GPT frames. `maxWebSockets` defaults to `null`: idle/prewarmed transports do not impose an arbitrary chat-count ceiling. Each client and each GPT upstream reserves 64 KiB from the shared budget before opening, independently of frame buffers; this is a conservative overhead estimate, not measured RSS. The reservation lasts until transport closure, including failed upgrades. Resource pressure rejects new admissions with `503` (or `1013` for an upstream opened after a client frame) without evicting existing sockets. A positive `maxWebSockets` still provides an optional operator connection cap. Slow bodies return `408`. Body deadlines stop once reception finishes, allowing long replies and tool waits. HTTP decompression admits output incrementally through the same budget. Provider errors are forwarded independently of these local resource errors.

### Updating models without reinstalling Codex

Default Claude models live in `src/models.json`. Your optional `models` list in `~/.codex-claude-bridge/config.json` overrides that file. Model-only edits are picked up on the next local request or WebSocket message, including on connections already in use. No Codex reinstall or bridge restart is needed for those data edits. In Model Bar, use **Refresh models** from its right-click menu to fetch the updated list.

Already-running Claude turns keep their admitted model and settings. Removed entries remain routable in the running service so an existing chat or waiting tool result is not sent to GPT. Keep older entries in the data file too if those chats must remain usable after a later service restart; Fable 5.1 is retained with `hidden: true` for that reason. When replacing a version, show the new version and hide the old one rather than leaving both buttons visible. An incomplete or invalid JSON edit keeps the last valid list and logs one warning until the file is repaired.

Other configuration changes, such as the listener port, upstream server or permissions, still require an idle bridge restart. JavaScript code updates also use the idle restart below. Neither operation requires reinstalling Codex. The first update from a bridge without model hot reload needs one idle reload to enable it.

Restart the service only after active chats finish:

```bash
launchctl kickstart -k gui/$(id -u)/com.codex-claude-bridge
```

Code changes in `src/` are picked up automatically once every request and WebSocket connection closes and native Claude work has finished. Codex tool handoffs close one response while Claude waits for the result; the watcher now waits for that turn, and for compaction even if its HTTP client disconnected. Before a graceful exit, the bridge saves its latest session markers so the next process can resume completed turns. This does not protect against an abrupt kill or hard crash. A long-lived GPT WebSocket can still delay restart; check the service's PID or a fresh `listening on` log line before claiming the new code is live. If a restart is needed, wait for active turns to finish before using the command above.

### Full permissions for Claude turns

If you want every ordinary Claude turn to run with permission bypass, merge these keys into your local `~/.codex-claude-bridge/config.json`, preserving its other settings, then restart the bridge:

```json
{
  "defaultPermissionMode": "bypassPermissions",
  "permissionModes": {
    "danger-full-access": "bypassPermissions",
    "workspace-write": "bypassPermissions",
    "read-only": "bypassPermissions"
  }
}
```

This is an explicit local opt-in: it overrides Codex's read-only and workspace permission labels for Claude. Explicit Plan mode still uses Claude's plan mode. Other installations keep the original permission mapping unless their owner chooses this configuration.

The bridge passes `--dangerously-skip-permissions` on both new and resumed turns. `-p` selects non-interactive print mode; it does not grant tool permissions by itself. With Claude Code 2.1.281, real bridge tests completed Write, Edit, and Bash operations outside the working directory without an interactive confirmation, including on a resumed session. The flag does not grant macOS privacy permissions or administrator access, and Claude's managed policies still apply. See the [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference).

## Troubleshooting

- **The picker shrinks to GPT-5.5, Opus and Fable, or the current model says Custom.** Older Codex clients receive a different GPT catalogue from newer desktop clients. Earlier bridge versions kept one shared fallback, so an older client could replace the desktop's list during an upstream outage. The bridge now keeps successful catalogues separately by endpoint, request query (including client version) and account context. If no matching cached list exists, it returns a catalogue error instead of a successful incomplete list. Update/reload the bridge, then reopen the affected chat's picker after Codex refreshes its model list. A different client's success does not establish that this chat refreshed.

- **Claude models don't show in the picker.** Quit Codex completely (Cmd+Q) and reopen it. Check `curl http://127.0.0.1:18787/health` and that `~/.codex/config.toml` starts with the `openai_base_url` line.
- **The installer says the port is in use.** Something else is on 18787; the installer names it. Run `CODEX_CLAUDE_BRIDGE_PORT=18888 bash ./scripts/install.sh`. Reinstalling also updates the existing bridge-managed Codex route to the new port, preserving other settings. The default isn't 8787 because that's `wrangler dev`'s default.
- **Claude is selected but GPT answers.** Update the bridge (`git pull`); Codex's request format changes between versions. Then check the log for `claude turn model=…` lines.
- **"Couldn't start Claude Code" while the CLI works.** Check `claude --help` and `claude auth status` separately. Older bridge versions permanently cached a failed 15-second startup probe, so a slow CLI startup could block every subsequent Claude turn until the bridge restarted. Current versions cache only successful probes, scoped to the executable path; a failed probe is checked again on the next request. Update and restart an older running service at a safe boundary. A capability-probe failure does not establish that login expired.
- **"Claude Code stopped: …" in a reply.** That's Claude Code's own error (auth, usage limit, unknown model name). Run the same model in a terminal with `claude -p --model <name> "hi"` to see it directly.
- **Folder access was not approved.** Ask for the operation again in a new turn and choose the appropriate scope on the Codex card if you want to grant access. A typed reply does not change macOS permissions.
- **An Opus side chat stays on Thinking or says the model is unsupported with a ChatGPT account.** Update and reinstall the bridge, then verify the service has restarted. Codex can start a side chat with an Opus WebSocket or prewarm one over a GPT WebSocket and send Opus on that same connection. Older bridge versions rejected the first route or forwarded the second to OpenAI. The bridge now accepts Claude WebSockets and routes each message by its model. Older versions also made a new side chat wait until its parent task's running Opus turn finished; a `claude session … is busy` log line means a turn is waiting for another one on the same session. If the error persists, compare its timestamp with `local routed websocket`, `proxied GPT websocket`, and `claude turn` in the bridge log.
- **Claude has written an answer but the chat still says Thinking.** Check for unfinished native Claude Code background shell tasks before blaming routing or restarting the bridge. A live incident left a broad search of old transcripts running after the answer; terminating only that obsolete read-only search let Claude exit, the bridge record completion, and queued follow-ups resume. An assistant `end_turn` entry alone is not process completion: the bridge waits for the native CLI to close. Prefer bounded searches of known session files, and explicitly finish or cancel unneeded background tasks. Verify the exact session and descendant process ownership before stopping anything; do not kill useful work or apply a generic turn timeout.
- **A long Claude turn fails with `remote compaction v2 expected exactly one compaction output item, got 0`.** Earlier versions treated a context-compaction request containing a completed tool result as an ordinary tool continuation. Claude then returned more work instead of a compaction item. The bridge now prioritizes compaction, stops only the waiting native turn in that chat, and preserves the completed tool outputs in Claude's compaction instructions. Those outputs go through stdin so large results do not exceed the operating system's argument limit. Compaction uses the selected Claude model. A failed compaction still emits no replacement marker and can be retried with the original history. Update the bridge and verify the service has reloaded after active GPT and Claude chats finish. A separate subscription usage limit still requires allowance to become available; this repair does not bypass that limit or silently change models.
- **Claude forgets the immediately preceding side-chat message.** Older bridge versions ignored `previous_response_id`, treating each abbreviated WebSocket follow-up as a new session. Update and restart the bridge. For a chat affected before the fix, restate any missing context once; the lost context was never included in that Claude session. Verify with “Remember the test word apricot”, followed by “What test word did I just give you?”. New follow-ups should log `resume=…` with the same Claude session instead of `new-session`.
- **Codex repeatedly logs WebSocket HTTP 426 during startup prewarming.** Update the bridge and verify the service restarted. Some current Codex clients omit the model hint in the upgrade; the bridge now accepts that connection and routes each later message by its model. The installed service can remain on old code while long-lived connections are open.
- **A GPT side chat of a Claude thread reports that encrypted content could not be verified.** If the item ID starts with `cmp_ccb_`, `msg_ccb_`, `rs_ccb_`, or `ws_ccb_`, update the bridge and verify the service has restarted. Those items were created by the bridge; older versions could forward them to OpenAI when GPT used a WebSocket. The bridge now removes or translates them on GPT's HTTP and WebSocket routes.
- **Claude says Codex Computer Use or task tools are unavailable.** Verify the running service has loaded the tool-handoff update: new turns should log `codex tools for claude:` with `cua_repl__js`, and an actual call should log `handed js to codex`. A current checkout alone is not enough; persistent WebSockets can leave an older process running. Restart at a safe boundary, then retry the existing task. Codex still applies its own Computer Use app approvals. A standalone CLI test cannot establish desktop-only browser support; keep policy-loading errors and app-access refusals separate from bridge routing failures.
- **The whole bridge restarts after `write EPIPE` or an invalid WebSocket frame.** Earlier versions left client connection errors unhandled, so one disconnected or malformed client could crash the shared service. Current versions log the connection error and close only that client; tests exercise both GPT and locally routed WebSockets. This does not prevent upstream outages or repair the disconnected turn.
- **A stopped request runs later.** Earlier versions could start a queued Claude request after its Codex response had already closed. The runner now checks the response again after acquiring the session, before starting Claude; the stopped request cannot consume a new model turn or run tools.
- **A Codex tool is aborted after 30 silent minutes.** Claude Code has a separate idle timeout for stdio MCP tools; setting `MCP_TOOL_TIMEOUT` alone did not override it. The per-turn Codex MCP server now sets its own 24-hour timeout too. A real Claude Code 2.1.292 / Fable 5.1 test waited for a delayed result beyond a deliberately shortened idle limit and continued correctly. This is not a 24-hour endurance test, and it cannot make a Codex app tool that never returns succeed; stopping the turn still cancels the waiting process.
- **Claude misses a message relayed from another desktop chat.** Earlier versions recognized collaboration mailbox items but ignored the desktop app's tool-output-shaped delivery during continuations, or cut it to a historical tool-output limit. Update/reload the bridge and verify the installed process changed. A real isolated Fable 5.1 test received the full synthetic delivery before a later marker, recalled its word on the next turn, and received it only once. Compare the actual Codex delivery with the native Claude transcript; a message recorded in Codex is not proof that it reached Claude, and successful delivery is not proof that the model obeyed it.
- **Sending from a side chat fails with `sendRequest.bind is not a function`.** This is a separate Codex desktop bug, also observed with GPT: [openai/codex #51790](https://github.com/openai/codex/issues/51790). In desktop build 26.1002.52244, the parent-chat lookup binds a remote RPC method as though it were a local JavaScript function. The exact installed lookup reproduces the error with Cap'n Web 0.11.1; forwarding its arguments through a local callback fixes the isolated lookup. Already-loaded opening history bypasses that callback, so the same desktop build can work in one chat and fail in another; the introducing update has not been established. This does not establish an installed app repair or successful message delivery. Updating/restarting this Claude bridge cannot change that desktop callback. A native app repair must keep the archive manifest, enabled framework integrity seal and code signatures consistent; copying only a changed archive and plist is insufficient. Re-signing under another team can affect login, Computer Use and privacy grants, so qualify those separately before replacing the working app. Preserve the failed message and verify a delivery receipt after a repaired desktop build; repeated sends are not evidence of delivery, and a manually pasted request may already have reached the main chat.
- **Uninstall leaves Codex pointing at the stopped bridge.** An older uninstaller failed to replace the config when removing its only line produced an empty file. Current versions remove that route even from a one-line config; other settings are preserved.
- **"<account> has no API key."** The account's key is missing, or it was saved for another address than the one in `config.json`. Replace it in **Settings → Providers**, or with `pbpaste | codexbridge account key <id>`.
- **"<account> refused its API key."** The provider returned 401 or 403. Replace the key in **Settings → Providers**; the account's models answer again at the next request.
- **"<account> has run out of credit."** The provider returned 402. Add credit with the provider, then try again. Providers shows the balance where the provider reports one.
- **"credentials.json can be read by other users."** The bridge refuses a key file that other users could read. Run `chmod 600 ~/.codex-claude-bridge/credentials.json`, then replace the keys it holds, since someone else may have read them.
- **No bridge models after installing.** No CLI was signed in and no API account exists yet. Sign in to a supported CLI and run the installer again, or choose **Add Provider** in the panel.
- **Memory or process spikes.** The authenticated `/<private-token>/health` URL includes a `diagnostics` object; public `/health` reports liveness only. It reports Node RSS and heap, running, waiting and stopping Claude processes, and each process's thread, PID, state and ages. It also covers open WebSockets and their unsent bytes, clients still awaiting their first message (`unusedClients`), the serialized size of retained replay items, and state-file sizes and write counts. The log has one `lifecycle` line per process event: `spawn`, `handoff`, `resume`, `stop`, `signal`, `exit` with its reason and duration, `model-switch`, and `model-switch-kept-waiting`. Lines carry `turn=`, `thread=` and `pid=` for correlation, so `grep 'lifecycle' ~/Library/Logs/codex-claude-bridge.log` reconstructs who was alive when. A `resources` line appears at start and at most every 15 minutes while active. It also appears on a new RSS high (128 MiB steps), when a tool has waited 30 minutes, 2, 6 or 12 hours, and when a WebSocket send buffer exceeds 8 MiB. None of this records prompts, tool input or output, credentials, image data or file paths. A long `waiting` entry means Codex never returned that tool's result. Check the chat before stopping anything: a question or a long command can legitimately wait.
- **Bridge resources in the app.** Settings › Advanced shows the bridge's CPU and memory, WebSocket queues, the running and waiting CLI processes, and the limits in force. The snapshot also carries `cpu.percent` (the bridge's share of one core since the previous read), `limits` and `providers`. That last field lists API accounts whose latest turn failed: `auth` for a refused key, `credits` for HTTP `402`, `unavailable` for no answer or a `5xx`. An account leaves the list at its next answered turn. **Export…** saves a report for bug reports with identifiers, counts and the last 500 log lines. Keys, the access token, account addresses and your home path are removed. Providers shows the balance left on OpenRouter and on accounts at `api.deepseek.com`, `api.moonshot.ai`/`.cn`, `api.siliconflow.com`/`.cn`, `api.abliteration.ai`, `api.atlascloud.ai` and `ai-gateway.vercel.sh`, read with the account's own key the way [CodexBar](https://github.com/steipete/CodexBar) reads it. An OpenRouter key's spending cap is shown apart from the account balance. Low credit compares dollar balances and key caps with the amount set in Notifications. NVIDIA NIM has no credit to read, only rate limits.
- **WebSocket send delays.** Check `diagnostics.websockets.toClient` for writes to local Codex and `toUpstream` for writes to the remote provider. Each direction reports the transport backlog (`bufferedBytes`), unsent frames from connection setup (`pendingBytes`), and the largest combined queue on any one socket (`maxQueuedBytes`). The original aggregate `websockets.bufferedBytes` still covers transport buffers only.
- **Reading queue timings.** An episode starts when a socket reaches 8 MiB queued and ends when its queue empties or the connection closes. `activeCount` includes all such sockets, with up to ten listed in `active`. `durationMs` measures the episode, and `aboveThresholdMs` counts time observed at or above 8 MiB. Timing is estimated from sends, callbacks and diagnostic samples. A compressed frame can shrink between observations. The log records a `ws-pressure` line for episodes lasting at least one second, with direction, a process-local socket number, peak bytes, timings and a `drained` or `closed` outcome. Shorter episodes still count in the per-direction totals. A queue by itself does not establish which endpoint caused the delay.
- **The bridge writes to disk constantly / `state.json` is huge.** Older versions kept every GPT model catalogue inside `state.json`. They rewrote the whole file, 16 MB in one installation, after every model-list request and turn. Current versions keep only sessions there. Catalogues move to `state.catalogs.json`, stored once per distinct content for at most 16 client/account contexts. They are rewritten only when a catalogue actually changes, at most once a minute, and unchanged state is never rewritten. The old fields are migrated when the bridge starts and dropped after the separate cache is saved successfully. If that write fails, the old fallback copy stays in `state.json` alongside new session markers until migration can succeed. A downgraded bridge reads the new `state.json` fine but starts without outage fallback catalogues.
- **Logs:** `tail -f ~/Library/Logs/codex-claude-bridge.log`

## Limits

- Claude's tool calls don't go through Codex's approval prompts. Permissions come from the mapping above.
- Codex 0.155 usually tells the bridge which model is connecting in the WebSocket handshake, but some startup prewarm clients omit the hint. The bridge accepts both forms and checks each message: Claude turns run locally, while GPT remains on WebSocket. A connection without a GPT hint only opens an upstream GPT socket when a GPT message arrives, using that message's model as its routing hint. The bridge remains a local hop, and its latency versus a direct GPT connection has not been measured.
- Forked Claude sessions that reach the bridge get their own Claude session.
- The fallback direct Computer Use connection goes through Claude Code's permissions, not Codex's approval prompts. Codex-run tools use Codex's own approvals.
- This depends on Codex's internal request format, which can change with Codex updates. The tests pin the shapes the bridge relies on.
- Model requests on the configured local Codex route go through the bridge, GPT included. If the service isn't running, GPT on that route stops working too. `./scripts/uninstall.sh` restores Codex's direct OpenAI route.
- Codex's desktop-app instructions aren't passed to Claude. Claude Code's own memory still applies alongside the Codex memory block when one is supplied.

### Can GPT bypass the bridge?

Not while keeping Claude and GPT in this same model picker with this configuration. Codex's `openai_base_url` changes the base URL of the built-in OpenAI provider for every model request. The bridge therefore receives GPT requests too. [Codex documents this setting](https://learn.chatgpt.com/docs/config-file/config-advanced#custom-model-providers) for local or hosted model proxies, routers and data-residency endpoints; the bridge uses that routing ability to add Claude models to the normal catalog. Remove the `openai_base_url` line (or run `./scripts/uninstall.sh`) and restart Codex to restore its direct GPT transport; the Claude picker entries then disappear. A future Codex feature for per-model provider routing could remove this trade-off.

## Other platforms

The server runs on Node. On Linux or Windows:

1. Run `npm ci`, then start it yourself: `node src/server.js`.
2. Use the generated `local-auth.json` token in the `openai_base_url` line above in `~/.codex/config.toml`. Keep that config and backups private; on Windows restrict their ACLs to your account (POSIX modes are not an ACL check).
3. Restart Codex.

## How it works

The bridge is an OpenAI Responses API endpoint on localhost:

- **`GET /models`** fetches Codex's normal model catalog and adds the Claude models.
- **`GET /responses` WebSocket upgrades**, with GPT, Claude, or no model hint, are accepted locally. The bridge forwards GPT messages to OpenAI with Codex's authentication and handles Claude messages on that same connection with Claude Code. Claude follow-ups resolve their connection-local `previous_response_id`; a switch from Claude to GPT replays the reconstructed history after removing bridge-only items.
- **`POST /responses` with a GPT model** is forwarded to OpenAI untouched, apart from removing bridge-only items from the history.
- **`POST /responses` with a Claude model** runs `claude -p --input-format stream-json --output-format stream-json --resume <session>` and translates Claude Code's events into the Responses events Codex renders: text, reasoning summaries, web search calls and plan blocks. An invisible marker in each reply ties a Codex chat to its Claude session.

Every model request and WebSocket upgrade requires the private local capability. It additionally accepts only loopback connections, refuses browser `Origin` headers, and requires an expected `Host`. The capability prefix is removed before forwarding to OpenAI, preserving Codex's existing OpenAI authentication.

## Development

```bash
flowdeck project generate --path macos   # once, before the macOS app tests
flowdeck test -w macos/CodexBridge.xcodeproj -s CodexBridge -D 'My Mac'
npm test     # fake claude + fake OpenAI upstream; no network, no accounts
npm start    # run in the foreground
```

MIT licensed.

## Credits

Codex Bridge builds on [EthanSK/claude-in-codex](https://github.com/EthanSK/claude-in-codex). Thanks to EthanSK and the original contributors for the Claude integration. This repository preserves their Git history and the [MIT license](LICENSE).
