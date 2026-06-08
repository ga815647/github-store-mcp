import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import * as gh from "./github.js";
import { EditError, GithubError } from "./github.js";
import {
	appendFileShape,
	createFileShape,
	deleteFileShape,
	deleteLinesShape,
	insertLinesShape,
	listFilesShape,
	readFileShape,
	replaceLinesShape,
} from "./schema.js";

const SERVER_NAME = "GitHub Store";
const SERVER_VERSION = "0.1.0";

type ToolResult = {
	content: { type: "text"; text: string }[];
	isError?: boolean;
};

function textResult(text: string): ToolResult {
	return { content: [{ type: "text", text }] };
}

function errorResult(text: string): ToolResult {
	return { content: [{ type: "text", text }], isError: true };
}

function json(value: unknown): string {
	return JSON.stringify(value, null, 2);
}

function describeError(e: unknown): string {
	if (e instanceof GithubError) {
		const status = e.status !== null ? ` (HTTP ${e.status})` : "";
		return `GitHub error [${e.type}]${status}: ${e.message}`;
	}
	if (e instanceof EditError) {
		return `Edit rejected: ${e.message}`;
	}
	return `Unexpected error: ${(e as Error)?.message ?? String(e)}`;
}

interface TargetOverride {
	owner?: string;
	repo?: string;
	branch?: string;
}

function resolveConfig(env: Env, input: TargetOverride): gh.GithubConfig {
	const token = env.GITHUB_TOKEN;
	if (!token) throw new GithubError("not_configured", "GITHUB_TOKEN is not set on the server.");
	const owner = input.owner ?? env.GITHUB_OWNER;
	const repo = input.repo ?? env.GITHUB_REPO;
	const branch = input.branch ?? env.GITHUB_BRANCH ?? "main";
	if (!owner || !repo) {
		throw new GithubError(
			"not_configured",
			"Target owner/repo not set — configure GITHUB_OWNER / GITHUB_REPO or pass owner/repo.",
		);
	}
	return { token, owner, repo, branch };
}

const READ_DESC =
	"Read a file from the content repo. Returns the text, by default with 1-based line numbers so you can pick exact ranges for replace_lines / delete_lines. Optionally limit to a line range.";
const LIST_DESC = "List files and folders at a path in the content repo (omit path for the repo root).";
const CREATE_DESC = "Create a new file with the given content. Fails if it already exists unless overwrite=true.";
const APPEND_DESC =
	"Append text as new line(s) at the end of a file (creates the file if missing). Use for adding entries to a log or simple database file.";
const INSERT_DESC =
	"Insert content before or after a specific 1-based line — a surgical addition that does not rewrite the rest of the file.";
const REPLACE_DESC =
	"Replace an inclusive 1-based line range with new content (any number of lines). Pass expected_start_line as an optional safety check. Surgical edit — you only send the changed lines.";
const DELETE_LINES_DESC =
	"Delete an inclusive 1-based line range. Pass expected_start_line as an optional safety check.";
const DELETE_FILE_DESC = "Delete a whole file from the content repo.";

export class GithubStoreMCP extends McpAgent {
	server = new McpServer({
		name: SERVER_NAME,
		version: SERVER_VERSION,
	});

	async init() {
		const env = () => this.env as Env;

		this.server.registerTool(
			"read_file",
			{ description: READ_DESC, inputSchema: readFileShape },
			async (input) => {
				try {
					const cfg = resolveConfig(env(), input);
					const r = await gh.readFileLines(cfg, input.path, input.start_line, input.end_line, input.line_numbers ?? true);
					return textResult(r.text.length ? r.text : "(empty file)");
				} catch (e) {
					return errorResult(describeError(e));
				}
			},
		);

		this.server.registerTool(
			"list_files",
			{ description: LIST_DESC, inputSchema: listFilesShape },
			async (input) => {
				try {
					const cfg = resolveConfig(env(), input);
					const entries = await gh.listFiles(cfg, input.path ?? "");
					return textResult(json(entries));
				} catch (e) {
					return errorResult(describeError(e));
				}
			},
		);

		this.server.registerTool(
			"create_file",
			{ description: CREATE_DESC, inputSchema: createFileShape },
			async (input) => {
				try {
					const cfg = resolveConfig(env(), input);
					const r = await gh.createFile(cfg, input.path, input.content, input.message ?? `Create ${input.path}`, input.overwrite ?? false);
					return textResult(json({ ok: true, ...r }));
				} catch (e) {
					return errorResult(describeError(e));
				}
			},
		);

		this.server.registerTool(
			"append_file",
			{ description: APPEND_DESC, inputSchema: appendFileShape },
			async (input) => {
				try {
					const cfg = resolveConfig(env(), input);
					const r = await gh.appendFile(cfg, input.path, input.content, input.message ?? `Append to ${input.path}`);
					return textResult(json({ ok: true, ...r }));
				} catch (e) {
					return errorResult(describeError(e));
				}
			},
		);

		this.server.registerTool(
			"insert_lines",
			{ description: INSERT_DESC, inputSchema: insertLinesShape },
			async (input) => {
				try {
					const cfg = resolveConfig(env(), input);
					const r = await gh.insertLines(cfg, input.path, input.line, input.where, input.content, input.message ?? `Insert into ${input.path}`);
					return textResult(json({ ok: true, ...r }));
				} catch (e) {
					return errorResult(describeError(e));
				}
			},
		);

		this.server.registerTool(
			"replace_lines",
			{ description: REPLACE_DESC, inputSchema: replaceLinesShape },
			async (input) => {
				try {
					const cfg = resolveConfig(env(), input);
					const r = await gh.replaceLines(
						cfg,
						input.path,
						input.start_line,
						input.end_line,
						input.content,
						input.message ?? `Edit ${input.path}`,
						input.expected_start_line,
					);
					return textResult(json({ ok: true, ...r }));
				} catch (e) {
					return errorResult(describeError(e));
				}
			},
		);

		this.server.registerTool(
			"delete_lines",
			{ description: DELETE_LINES_DESC, inputSchema: deleteLinesShape },
			async (input) => {
				try {
					const cfg = resolveConfig(env(), input);
					const r = await gh.deleteLines(
						cfg,
						input.path,
						input.start_line,
						input.end_line,
						input.message ?? `Delete lines in ${input.path}`,
						input.expected_start_line,
					);
					return textResult(json({ ok: true, ...r }));
				} catch (e) {
					return errorResult(describeError(e));
				}
			},
		);

		this.server.registerTool(
			"delete_file",
			{ description: DELETE_FILE_DESC, inputSchema: deleteFileShape },
			async (input) => {
				try {
					const cfg = resolveConfig(env(), input);
					const r = await gh.deleteFile(cfg, input.path, input.message ?? `Delete ${input.path}`);
					return textResult(json({ ok: true, ...r }));
				} catch (e) {
					return errorResult(describeError(e));
				}
			},
		);
	}
}

// ---------------------------------------------------------------------------
// HTTP edge: CORS, bearer/URL-token auth gate, and routing around the MCP DO.
// Same model as fellow-aiden-mcp — the ?token= path is what lets the Claude.ai
// web custom-connector UI (no custom-header field) authenticate.
// ---------------------------------------------------------------------------

const ALLOWED_ORIGIN_RE = /^https:\/\/(?:[a-z0-9-]+\.)*claude\.ai$/i;

function corsHeaders(request: Request): Record<string, string> {
	const origin = request.headers.get("Origin");
	const allowed = origin && ALLOWED_ORIGIN_RE.test(origin) ? origin : "https://claude.ai";
	return {
		"Access-Control-Allow-Origin": allowed,
		"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
		"Access-Control-Expose-Headers": "Mcp-Session-Id",
		"Access-Control-Max-Age": "86400",
		Vary: "Origin",
	};
}

function withCors(response: Response, request: Request): Response {
	const headers = new Headers(response.headers);
	for (const [k, v] of Object.entries(corsHeaders(request))) {
		headers.set(k, v);
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body, null, 2), {
		status,
		headers: { "Content-Type": "application/json; charset=utf-8", ...extra },
	});
}

/** Constant-time-ish string compare (length is allowed to leak; contents are not). */
function safeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let mismatch = 0;
	for (let i = 0; i < a.length; i++) {
		mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}
	return mismatch === 0;
}

/**
 * Accept the shared secret either as `Authorization: Bearer <token>` (curl,
 * Claude Code, the API MCP connector) or as a `?token=`/`?key=` URL query param
 * (Claude.ai's web "Add custom connector" UI cannot send custom headers).
 */
function extractToken(request: Request, url: URL): string | null {
	const auth = request.headers.get("Authorization");
	if (auth && /^Bearer\s+/i.test(auth)) {
		return auth.replace(/^Bearer\s+/i, "").trim();
	}
	return url.searchParams.get("token") ?? url.searchParams.get("key");
}

function isAuthorized(request: Request, url: URL, env: Env): boolean {
	const expected = env.MCP_AUTH_TOKEN;
	if (!expected) return false; // fail closed if the secret is not configured
	const provided = extractToken(request, url);
	if (!provided) return false;
	return safeEqual(provided, expected);
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: corsHeaders(request) });
		}

		const url = new URL(request.url);

		if (url.pathname === "/" || url.pathname === "/health") {
			return withCors(
				jsonResponse({
					name: "github-store-mcp",
					mcp_endpoint: "/mcp",
					target: { owner: env.GITHUB_OWNER, repo: env.GITHUB_REPO, branch: env.GITHUB_BRANCH ?? "main" },
					auth: "Authorization: Bearer <MCP_AUTH_TOKEN> or ?token=<MCP_AUTH_TOKEN>",
					status: "ok",
				}),
				request,
			);
		}

		if (url.pathname === "/mcp") {
			if (!isAuthorized(request, url, env)) {
				return withCors(
					jsonResponse(
						{
							error: "unauthorized",
							message:
								"Missing or invalid MCP auth token. Send 'Authorization: Bearer <MCP_AUTH_TOKEN>' or append '?token=<MCP_AUTH_TOKEN>' to the URL.",
						},
						401,
						{ "WWW-Authenticate": 'Bearer realm="github-store-mcp"' },
					),
					request,
				);
			}
			const mcpResponse = await GithubStoreMCP.serve("/mcp").fetch(request, env, ctx);
			return withCors(mcpResponse, request);
		}

		return withCors(new Response("Not found", { status: 404 }), request);
	},
};
