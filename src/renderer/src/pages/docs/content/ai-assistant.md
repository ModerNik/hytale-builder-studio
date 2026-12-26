# Providers

> The embedded assistant: which AI providers work, how to switch between them and their models, how the Agent panel works, what it may do without
> asking, and the tools it gets inside Hytale Builder Studio.

AI is optional. Everything else in Hytale Builder Studio works without it.

## Choose a provider

Connect one or more in **Settings → Providers** (or setup step 5). The one picked there starts new threads;
switch provider and model at any time in the [message box](#provider-model-reasoning-and-speed).

| Provider        | Runs               | Sign-in                                     | Notes                                                                                                                                                                                                    |
| --------------- | ------------------ | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude**      | Online (Anthropic) | Claude Code account                         | Uses the installed Claude Code CLI                                                                                                                                                                       |
| **Antigravity** | Online (Google)    | **Sign in with Google**                     | Uses Antigravity CLI and your available models                                                                                                                                                           |
| **Codex**       | Online (OpenAI)    | **Sign in with ChatGPT** opens your browser | Uses the `codex` CLI                                                                                                                                                                                     |
| **Ollama**      | On your PC         | None                                        | Runs through the Codex CLI against your Ollama server. Set **Server address** (default `http://127.0.0.1:11434`) and **Model**, an already-installed model. Hytale Builder Studio never downloads models |

Studio detects installed CLIs. Choose **Install** to run WinGet for the missing program. If WinGet is unavailable, install the provider CLI yourself and choose **Check again**. A signed-in account still needs model access. Providers enforce plan quotas, regional limits and any paid usage you have enabled.

### Credentials and isolation

- **Claude** uses the account signed in to Claude Code on this PC, within your plan's limits. Anthropic API keys are not used. Complete sign-in in Claude Code itself. The Agent SDK runs your unmodified CLI locally. Studio does not collect Claude login codes or tokens. On Windows, install Git for Windows if the card asks for Git Bash.
- **Antigravity** uses the Google account managed by the local CLI. Sign-in changes there also affect Studio. Studio connects over ACP and supplies the workspace, build instructions and local MCP server. Antigravity applies its own permissions and settings. Studio asks for one-time decisions when the CLI requests approval. Threads and transcripts are indexed locally. Archiving hides the thread without deleting its native conversation. Parallel variants, fork, rewind and compact are unavailable with this provider.
- **Codex and Ollama** run with an app-owned `CODEX_HOME` and command-line overrides only. Your
  global `~/.codex/config.toml` is never written. The sandbox is `workspace-write`: only the workspace
  and the cache are writable, network access is off, and web search is disabled.

## The Agent panel

The right-hand panel (**Chat**, the speech-bubble button, or **Ctrl J**) talks to an assistant about the open build. Its
working folder is the workspace. The bundled build workflow instructions and the render critic are
added alongside the workspace's own `CLAUDE.md`, skills and hooks.

### Composer

- **Enter** sends, **Shift Enter** adds a line.
- Type `/` (Claude) or `$` (Codex, Ollama) to pick a skill.
- Paste images and files, or attach them with **+**. The same menu lists the commands and the items on
  the build's References board.
- Selected parts from the 3D view or the Editor's Parts tab arrive as a chip and are sent with the
  next message.
- Pickers in the message box: **permission mode** and the model picker below.

### Steer a running turn

Send a message while the assistant works to change its course without stopping it. It reads the message
between steps, after a running command finishes, and carries on with what it was doing.

- The message shows **Waiting to be read** until then. A turn that ends first answers it right after.
- **Stop** ends the turn and drops messages the assistant has not read yet. They stay in the
  transcript, marked **Not read**.
- Codex and Ollama load `$` skills only at the start of a turn, so a steer cannot use one.
- A steer is part of its turn: rewind, fork and edit work from the message that started the turn.

### Provider, model, reasoning and speed

The model button in the message box (or `/model`) opens one picker for all of them:

- The left rail lists your **favorites** and each provider. A dimmed provider needs setup; open it to see why.
- Type to search the models of every connected provider. The star on a model keeps it under favorites.
- **Reasoning** sets how long the model thinks. The levels depend on the model.
- **Speed** shows for models with a faster tier. **Fast** answers sooner and uses more of your plan.

You can change them while the assistant works. With Claude, **Reasoning** and **Speed** apply to the
running turn right away, and another model takes over with your next message, even one that steers the turn. With the
other providers changes apply from the next turn. Each provider remembers its last choice.
Ollama has no reasoning or speed setting and uses the model chosen in Settings.

You can also pick a model of another provider in a running thread. The thread stays the same, and the new
model takes over with your next message:

- It gets the conversation so far: your messages, the replies, plans, answered questions and short notes on
  the tool work. A long conversation is shortened, keeping your first request and the newest messages.
- Attached images, reasoning and full tool output are not handed over. The build's files are, because every
  provider works in the same folder.
- Wait for the turn to finish, or stop it, before you switch.
- Rewind, fork and edit work for the messages since the last switch. Rewind to the first of them to get back to
  the conversation as it was before the switch.

### Questions in chat

When the assistant needs your input, **Questions for you** appears above the message box.
Choose an option or type an answer. Recommendations are never selected automatically.
Use **Next**, **Back** or the progress bar to move between questions.
**Send answers** on the last question sends the batch immediately.
**Skip question** leaves one question unanswered. **Skip & send** on the last question sends only your earlier answers.
The assistant waits for your response even in **Auto**.

### Permission modes

| Mode             | Behavior                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| **Manual**       | Asks before each edit and command                                                                            |
| **Accept edits** | Runs edits and commands without asking, except risky ones such as `git push`                                 |
| **Auto**         | Runs edits and commands without asking. Codex and Ollama stay inside their sandbox                           |
| **Plan**         | Plans first and asks before it edits. **Implement plan** switches the thread to **Auto** and starts the work |

**Shift Tab** in the input cycles modes.

### Permission cards

A card asks you before a call runs. This is when one appears:

| Call                                                                                 | Manual | Accept edits | Auto | Plan |
| ------------------------------------------------------------------------------------ | ------ | ------------ | ---- | ---- |
| Claude: an edit, a command or another tool, except reads                             | Card   | No           | No   | Card |
| Claude: `git push`, a delete outside `builds/*/out/` or a path outside the workspace | Card   | Card         | No   | Card |
| Codex and Ollama: a command or edit that Codex wants approved                        | Card   | n/a          | No   | No   |
| Codex and Ollama: a request from one of your MCP servers                             | Card   | n/a          | Card | Card |
| A [studio tool](#studio-tools) marked "asks first"                                   | Card   | No           | No   | Card |
| `add_ref` with the web address of an image; the card shows the full address          | Card   | Card         | No   | Card |
| `add_ref` with an image file from outside the workspace or on a network share        | Card   | Card         | Card | Card |

The other studio tools run without a card. Plans and [questions](#questions-in-chat) wait for you in every mode.
Calls that your own Claude settings allow run without a card, except those in the second row and `add_ref`.
Antigravity decides for itself when to ask, also for the studio tools; its requests show here as cards too.

- **Allow once**: this call only.
- **Allow and switch to Auto** (Claude only): this call, then the thread goes on in **Auto**.
- **Always** (Claude only): stores a rule such as `Bash(python builds/x/build.py check)` under `agentAllow.<build>` in
  `settings.json`. Bash rules match a command prefix and never a chained command (`;`, `&`, `|`, `<`,
  `>`, backticks, `$(` or a newline end the match). A rule for a studio tool covers only this build:
  the same tool on another build asks again.
- **Deny**.

`git push`, deletes outside `builds/*/out/`, any path outside the workspace and `add_ref` with a web address
never offer **Always**. Your own `~/.claude/settings.json` deny rules still apply. Changing
the workspace clears all Always rules.

### Transcript

Replies stream in as text. The commands, edits, reads and thoughts between two replies share one row,
such as **Ran 3 commands**. Click it to list the steps, and click a step for its details: Edit and Write
show a diff. A subagent has its own row with its steps inside.

- While the assistant works, the row shows the current step under a running clock.
- A finished turn folds its steps under **Worked for 1m 12s** and keeps the answer. Click the line to
  see the work again.
- Renders appear inside the answer, next to the text about them. Click one to page through all of the
  answer's pictures full size.
- Every `build.py` run gets a **job card**: version, seconds, lint, block changes, and the **3D view**,
  **Compare**, **Review** and **Sheet** buttons.

### Threads and sessions

- Any number of **threads** can work at once, on the same or different builds. Create, open and draft
  other builds while they run; when a build you don't have open wants to show a version or needs a
  review, a notification offers to open it. Your AI plan's limits still apply.
- Up to 4 idle threads keep a live session; starting another thread closes the oldest beyond that, and it resumes when you
  write to it. A thread whose background work still runs stays open.
- Changing the default patchline, extra mod packs, the export destination or a tool in Settings closes every idle
  session. If that ends background work, a note in the chat or variant says so.
- A warning appears when two threads work on the same
  build, since their edits can collide.
- The thread picker lists this build's threads from every provider. Open one to read and continue it. Its **⋯**
  menu has **Rename**, **Fork** (a copy to try another direction) and **Delete** or **Archive**. **+** starts a new
  thread, and **All projects** shows the threads of every build.
- Each thread shows its status: **Approval** or **Input** (it needs you), **Working**, **Waiting** (the turn ended but
  a background task still runs), **Failed**, or **Done** until you look at the result. Otherwise it shows the time of
  its last activity.
- The check mark **settles** a thread you are done with: it moves to the **Settled** section, and nothing is deleted.
  Write to it again to bring it back. Threads never settle on their own.

### Context usage

The ring beside **Send** shows how much of the model's context this conversation fills: amber from 75%,
red from 90%, and “–” until the provider reports it. Click it for the details and **Compact**.

### Usage limits

The gauge button next to **Chat** shows how much of your plans you have left, for every connected
provider, and when each limit resets. It appears once a provider is connected and gets an amber dot
when a limit has 25% left and a red one at 10%. Claude and Codex report limits; Antigravity and Ollama do not.
If a provider does not answer, its last numbers stay with a note that they could not be refreshed.

### Chat commands

Type `/` to filter commands. Enter runs the highlighted command. Tab completes its name so you can
add arguments. Claude skills appear in the same menu. Use `$` for Codex and Ollama skills.

| Command          | Action                                                                                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/clear`         | Start a fresh thread for the current build and keep the previous conversation in history.                                                                        |
| `/fork`          | Open a new thread with a copy of the current conversation.                                                                                                       |
| `/rewind`        | Select a turn and continue from just before it in a new thread. Choose **Conversation only** or review the affected paths and choose **Conversation and files**. |
| `/compact`       | Summarize the existing conversation to free context. Claude also accepts an optional focus after the command.                                                    |
| `/context`       | Show context usage and the provider’s breakdown when available.                                                                                                  |
| `/skills`        | Browse the current provider’s available skills.                                                                                                                  |
| `/mcp`           | Open the MCP server panel.                                                                                                                                       |
| `/resume`        | Open the thread and saved conversation picker.                                                                                                                   |
| `/rename [name]` | Name the current conversation. With no name, opens the rename dialog.                                                                                            |
| `/model`         | Choose the provider, model, reasoning and speed.                                                                                                                 |

File rewind uses durable checkpoints stored in Hytale Builder Studio’s local app data outside your
workspace and Git history, deduplicated by content so repeated turns share unchanged file snapshots.
Checkpoints survive app restarts and retain up to 50 turns per conversation (up to 500 turns, 30
days, or 256 MiB of deduplicated snapshot data overall). They cover regular source files inside the
build folder, including changes made by shell tools during those turns, while leaving generated
output, attachments, references, review files, hidden paths and links outside the checkpoint. Turns
without a capture (for example during concurrent turns, over-limit builds, or after retention
pruning) are marked in the `/rewind` turn picker with their reason. Later edits to a file that would
be restored block the file action, and interrupted restores roll back automatically on restart. Chat
rewind remains available even when file checkpoints are unavailable.

### MCP servers

The plug icon lists the live status of each server from `<workspace>/.mcp.json`, plus the built-in
`studio` server, with an on/off switch where the provider supports it.

## Brief

One conversation per build is enough: ask, let the assistant plan (in **Plan** mode) and implement,
and keep going in the same thread. Start another thread only when you want a fresh context.

**Brief** (the page icon in the panel header, or **Write a brief** in an empty thread) writes your text
as `## 1. Brief (date)` in DESIGN.md (Status untouched), starts a new thread, and sends it as the first
message. Attach references here too. You can also ask the assistant to write the brief. It then replaces
the section and goes on in the same thread. [Export](review-and-export.md#export) commits the build's folder for you.

## Studio tools

The embedded assistant gets an MCP server named `studio`. Ask in plain words, and it picks the tool:

| Tool                          | Does                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `show_in_viewer(path)`        | Shows a prefab version in the 3D view, or a notice to open it                                                           |
| `show_sheet(paths)`           | Shows renders in the chat; click one to open it full size                                                               |
| `status()`                    | What's open: build, version, tab, picked block, review; running jobs                                                    |
| `ask_questions(questions)`    | Opens a quiz in the current chat and waits for your answers                                                             |
| `request_review(...)`         | Opens Review and waits; returns the saved round when you send it                                                        |
| `log_round(build, markdown)`  | Appends a `### Round N` gist to DESIGN.md (asks first)                                                                  |
| `write_brief(build, brief)`   | Replaces the brief in DESIGN.md and goes on in the same thread (asks first if there is a brief already)                 |
| `list_refs(build)`            | Lists the References board                                                                                              |
| `add_ref(build, ...)`         | Adds an image (a local file or a public web address, up to 25 MB; [may ask](#permission-cards)), a link or a note       |
| `update_ref(build, id, ...)`  | Changes an item's note, link address or image title                                                                     |
| `remove_ref(build, id)`       | Removes an item; its image goes to the Recycle Bin (asks first)                                                         |
| `list_worlds()`               | Lists your Hytale worlds                                                                                                |
| `inspect_world(world, ...)`   | Reads the spawn, the player position and the ground heights of an area                                                  |
| `save_location(build, ...)`   | Saves the build's place in a world, like **Save location** (asks first). It replaces existing terrain only when told to |
| `start_variants(build, ...)`  | Drafts several directions at once on the Variants screen (asks first)                                                   |
| `variant_status(build, ...)`  | Reads how the variants are doing, and can wait for them                                                                 |
| `message_variant(build, ...)` | Sends a follow-up to a variant that is not running (asks first)                                                         |
| `stop_variants(build, ...)`   | Stops one variant or all of them                                                                                        |

"Asks first" means a [permission card](#permission-cards) in **Manual** and **Plan** mode. **Auto** and **Accept edits** run
the tool without a card.

Antigravity gets its tools through the localhost companion server for
[external agents](external-agents.md), and its own permissions decide when to ask. The other providers do not
use that server. Only embedded chats can open a quiz.

## Using an assistant outside the app

You can also keep Claude Code or Codex running in your own terminal in the workspace (companion mode)
and connect it to the app over MCP. See [External agents](external-agents.md).
