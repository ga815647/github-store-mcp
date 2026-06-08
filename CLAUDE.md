# CLAUDE.md

Guidance for Claude Code when working in this repo.

## Commands

```powershell
npm run dev          # wrangler dev — local server on http://127.0.0.1:8787 (reads .dev.vars)
npm run deploy       # wrangler deploy — push to prod
npm run type-check   # tsc --noEmit
npm run cf-typegen   # regenerate worker-configuration.d.ts after wrangler.jsonc binding/var changes
```

No unit-test suite for the Worker. The line logic in `src/lines.ts` is pure and can be exercised with `node --experimental-strip-types` against a small script.

## Architecture

A remote MCP server (Cloudflare `agents` `McpAgent`, Streamable HTTP) exposing eight tools that give Claude line-level read/write over one GitHub content repo. Same shape as the sibling `fellow-aiden-mcp`.

- **[src/index.ts](src/index.ts)** — `GithubStoreMCP extends McpAgent` registers the tools in `init()`. The default `fetch` handler wraps `GithubStoreMCP.serve("/mcp")` with CORS (locked to `claude.ai`), a bearer/URL-token auth gate, and a `/health` route. `resolveConfig()` merges per-call `owner`/`repo`/`branch` over the `GITHUB_OWNER/REPO/BRANCH` env. The DO class is bound as `MCP_OBJECT` in [wrangler.jsonc](wrangler.jsonc) with a `new_sqlite_classes` migration.
- **[src/github.ts](src/github.ts)** — GitHub Contents API client. `getFile` decodes base64 → text (+ blob `sha`); `mutate()` does **get → pure transform → PUT**, retrying once on a `409` sha race. `createFile`/`deleteFile` are whole-file; the line tools call into `lines.ts`. Errors throw `GithubError` carrying the upstream body (truncated).
- **[src/lines.ts](src/lines.ts)** — pure, dependency-free 1-based line ops (`replaceLines`, `insertLines`, `deleteLines`, `appendLines`, `readLines`). Detects and preserves EOL + trailing newline. Validation/verification failures throw `EditError` (surfaced as "Edit rejected: …", not an unexpected error).
- **[src/schema.ts](src/schema.ts)** — per-tool zod shapes used directly as each tool's `inputSchema` so the JSON Schema documents every field to the model. `owner/repo/branch` are optional overrides.

## Line-level, not whole-file (the whole point)

GitHub's Contents API only commits whole blobs. The official `github-mcp-server` exposes that directly (`create_or_update_file` wants full content), so the model rewrites the entire file per edit. Here the model sends only the changed lines; the Worker fetches the current file and applies the splice in `lines.ts` before committing. **Don't "simplify" a line tool into a full-content PUT** — that defeats the reason this server exists.

## Auth (load-bearing)

`/mcp` requires `MCP_AUTH_TOKEN` via **either** `Authorization: Bearer <token>` **or** `?token=`/`?key=` query param — because Claude.ai's web connector UI cannot send custom headers, while curl/Claude Code/API use the header. Fails closed if `MCP_AUTH_TOKEN` is unset. Compare is constant-time-ish (`safeEqual`). Don't remove the query-param path — it's the only thing that makes the Claude.ai web connector work.

## Secrets

`GITHUB_TOKEN` (fine-grained PAT, Contents read/write on the target repo only), `MCP_AUTH_TOKEN` — Worker secrets (`wrangler secret put`), or `.dev.vars` locally (gitignored). Declared for TS in [src/env.d.ts](src/env.d.ts). The repo is public — never commit `.dev.vars` or any token file. On Windows, set secrets via interactive paste, not a PowerShell pipe (pipes add a UTF-8 BOM that corrupts the secret).
