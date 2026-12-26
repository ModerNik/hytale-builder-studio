# External agents (MCP)

> Connect an AI agent running outside Hytale Builder Studio, such as Claude Code in a terminal, Codex CLI or
> Claude Desktop, so it can open builds in the app, ask you to review them, and manage references, the
> brief, the location and variants.

To work in the built-in chat instead, choose a provider under [Providers](ai-assistant.md).

## The server

While Hytale Builder Studio runs, it serves MCP over Streamable HTTP at:

```
http://127.0.0.1:7342/mcp
```

It listens on loopback only. It refuses any `Host` header other than `127.0.0.1:7342` and
`localhost:7342`, and any request that carries an `Origin` header, so web pages can't reach it. Only
programs on this PC can connect.

The server's MCP instructions tell a connecting agent to call `guide` first.

## Tools

| Tool                                                         | Does                                                                                                                                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `guide()`                                                    | Returns the workspace and runtime paths, the Python command, and the bundled build workflow (the embedded assistant's instructions)                          |
| `show(path)`                                                 | Shows `builds/<name>/out/<file>.prefab.json` (or `.lpf`) in the 3D view if that build is open there, else a notice to open it                                |
| `sheet(paths)`                                               | Shows a notice in the app that opens the renders `builds/<name>/out/…/<view>.png` of one build                                                               |
| `status()`                                                   | What's open (build, version, tab, picked block, review), running jobs, reviews waiting                                                                       |
| `request_review(build, question, variants[], parts?)`        | Opens the Review screen and waits; returns the saved `round_N.json`, or `declined`                                                                           |
| `write_brief(build, brief)`                                  | Replaces the brief in DESIGN.md                                                                                                                              |
| `list_refs(build)`                                           | Lists the References board                                                                                                                                   |
| `add_ref(build, image? or link?, note?)`                     | Adds an image (a local file or a public web address, up to 25 MB), a link or a note                                                                          |
| `update_ref(build, id, note?, url?, title?)`                 | Changes an item's note, link address or image title                                                                                                          |
| `remove_ref(build, id)`                                      | Removes an item; its image goes to the Recycle Bin                                                                                                           |
| `list_worlds()`                                              | Lists your Hytale worlds                                                                                                                                     |
| `inspect_world(world, area?)`                                | Reads the spawn, the player position and, for an area, the ground heights                                                                                    |
| `save_location(build, world, ...)`                           | Saves the build's place in a world: `site.json`, `terrain.npz` and `ORIGIN` in `build.py`. It replaces an existing `terrain.npz` only with `overwrite: true` |
| `start_variants(build, brief, directions[], script?, refs?)` | Drafts several directions at once, on the provider chosen in Settings                                                                                        |
| `variant_status(build, wait?)`                               | Reads how the variants are doing, and can wait for them                                                                                                      |
| `message_variant(build, variant, text)`                      | Sends a follow-up to a variant that is not running                                                                                                           |
| `stop_variants(build, variant?)`                             | Stops one variant or all of them                                                                                                                             |

Hytale Builder Studio cannot show its permission card for an external agent. The agent's own program decides
whether to ask you before it runs a tool.

## Connect a client

Hytale Builder Studio doesn't register the server anywhere for you. **Settings → External agents** shows the
same snippets with copy buttons.

### Claude Code

Run from the workspace:

```bash
claude mcp add --transport http hytale-builder-studio http://127.0.0.1:7342/mcp
```

### Codex CLI

```bash
codex mcp add hytale-builder-studio --url http://127.0.0.1:7342/mcp
```

Then let `request_review` wait for you, in `~/.codex/config.toml`:

```toml
[mcp_servers.hytale-builder-studio]
url = "http://127.0.0.1:7342/mcp"
tool_timeout_sec = 86400
```

### Claude Desktop

Claude Desktop only launches local (stdio) servers from its config, and its Connectors can't reach
localhost, so bridge with `mcp-remote`. Add this to `%APPDATA%\Claude\claude_desktop_config.json`
(needs Node), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "hytale-builder-studio": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:7342/mcp"]
    }
  }
}
```

## Waiting for a review

`request_review` waits as long as you take and sends a progress ping every 20 seconds. If the client
still gives up first, raise its tool timeout (Claude Code: start it with a larger `MCP_TOOL_TIMEOUT`,
in milliseconds; Codex: `tool_timeout_sec` above).

Without MCP, use **Save review** in Review and paste the copied `feedback in the app: <path>` line into
the chat. The build workflow reads the newest review file either way.
