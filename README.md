# github-store-mcp

A remote [MCP](https://modelcontextprotocol.io) server on **Cloudflare Workers** that gives Claude **line-level** read/write access to a single GitHub repo — a "content store" Claude maintains on both **Claude.ai web** and **Cowork**.

GitHub's Contents API only ever stores whole files, so each edit here fetches the current file (text + blob `sha`), applies your line change **inside the Worker**, then commits the result. You send only the changed lines; GitHub records a normal commit. This is the difference from the official `github-mcp-server`, whose `create_or_update_file` rewrites the whole file every time.

Built with Cloudflare's [`agents`](https://developers.cloudflare.com/agents/) SDK (`McpAgent`, a Durable Object per session) over **Streamable HTTP** at `/mcp`, plus `@modelcontextprotocol/sdk` and `zod`. Same shape as `fellow-aiden-mcp`.

## Tools

| Tool | What it does |
| --- | --- |
| `read_file` | Read a file (whole or a 1-based line range), numbered by default so you can pick exact edit ranges. |
| `list_files` | List files/folders at a path (omit for repo root). |
| `create_file` | Create a new file (`overwrite` to replace). |
| `append_file` | Append line(s) to the end (creates the file if missing). |
| `insert_lines` | Insert content **before/after** a 1-based line. |
| `replace_lines` | Replace an inclusive 1-based line range with new content. |
| `delete_lines` | Delete an inclusive 1-based line range. |
| `delete_file` | Delete a whole file. |

`replace_lines` / `delete_lines` accept an optional `expected_start_line` — the exact current text of the start line — and refuse the edit if it doesn't match, so a stale line number can't clobber the wrong content.

Every tool also takes optional `owner` / `repo` / `branch` to override the server defaults, so **one deployment can serve several projects** (each pointing at its own `*-context` repo).

## Project layout

```
src/
  index.ts    MCP server (McpAgent), the eight tools, CORS + auth gate + routing
  github.ts   GitHub Contents API client: get → transform → put, 409 re-fetch retry
  lines.ts    Pure 1-based line operations (split/join/replace/insert/delete/append)
  schema.ts   zod input shapes (used as each tool's inputSchema)
  env.d.ts    secret + var typings merged into the generated Env
wrangler.jsonc  Worker config (DO binding MCP_OBJECT + migration + vars)
```

## 1. Install

```powershell
npm install
npm run cf-typegen   # generate worker-configuration.d.ts from wrangler.jsonc
npm run type-check
```

## 2. Configure the target repo

Defaults live in `wrangler.jsonc` under `vars` (non-secret):

```jsonc
"vars": {
  "GITHUB_OWNER": "ga815647",
  "GITHUB_REPO": "fellow-aiden-context",
  "GITHUB_BRANCH": "main"
}
```

Change these (or override per call with the `owner`/`repo`/`branch` tool params).

## 3. Set the two secrets

```powershell
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put MCP_AUTH_TOKEN
```

- `GITHUB_TOKEN` — a **fine-grained PAT** scoped to **only** the content repo, with **Repository permissions → Contents: Read and write**. (Nothing else is needed.)
- `MCP_AUTH_TOKEN` — a long random string **you** choose; it gates `/mcp`. Generate one:
  ```powershell
  [Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Max 256 }))
  ```

> **Windows / PowerShell gotcha:** don't pipe a value into `wrangler secret put` — PowerShell prepends a UTF-8 BOM and the stored secret gets a hidden leading byte. Run the command with no pipe and paste at the prompt.

For local `npm run dev`, copy `.dev.vars.example` to `.dev.vars` (gitignored) and fill in the same two values.

## 4. Deploy

```powershell
npm run deploy
```

Your MCP endpoint is the printed URL + `/mcp`:

```
https://github-store-mcp.<your-subdomain>.workers.dev/mcp
```

## 5. Auth model

`/mcp` requires `MCP_AUTH_TOKEN`, accepted **two ways** so every client works:

- **`Authorization: Bearer <MCP_AUTH_TOKEN>`** — curl, Claude Code, the Claude API MCP connector.
- **`?token=<MCP_AUTH_TOKEN>`** appended to the URL — **Claude.ai web**, whose "Add custom connector" UI has no field for a bearer token/custom header.

`/health` is open. Missing/wrong token → `HTTP 401`.

## 6. Connect

**Claude.ai web** — Settings → Connectors → Add custom connector, URL:

```
https://github-store-mcp.<your-subdomain>.workers.dev/mcp?token=<MCP_AUTH_TOKEN>
```

Then in your Project, the instructions just point at this store + a recap; Claude maintains the files with the line tools. To target a different repo from a given project, add `&repo=<name>` to that connector's URL or tell Claude to pass `repo=`.

**Cowork / Claude Code** — add the same URL with the `Authorization: Bearer` header (or the `?token=` URL).

## Notes

- Edits preserve the file's existing newline style (`\n` vs `\r\n`) and trailing-newline state.
- Concurrent writes: a `409` (sha race) is retried once automatically.
- Keep data the web side should also read in text form (`.md`, `.csv`, `.json`) — those stay readable when the repo is added to a Project's knowledge.
