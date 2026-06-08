/**
 * Minimal GitHub REST (Contents API) client for one content repo, with line-level
 * editing. GitHub only stores whole files, so each edit fetches the current file
 * (text + blob sha), runs a pure transform from lines.ts to get the new text, then
 * PUTs it back with the sha — the model gets line-level tools while GitHub records
 * a normal commit. A 409 (sha race from a concurrent write) re-fetches once.
 *
 * Ported in spirit from the fellow.ts client pattern (typed errors carrying the
 * upstream body, single-retry helper).
 */

import {
	EditError,
	appendLines as applyAppend,
	deleteLines as applyDelete,
	insertLines as applyInsert,
	readLines as applyRead,
	replaceLines as applyReplace,
} from "./lines.js";

export { EditError };

const GITHUB_API = "https://api.github.com";
const API_VERSION = "2022-11-28";
const USER_AGENT = "github-store-mcp";

export class GithubError extends Error {
	readonly type: string;
	readonly status: number | null;
	constructor(type: string, message: string, status: number | null = null) {
		super(message);
		this.name = "GithubError";
		this.type = type;
		this.status = status;
	}
}

export interface GithubConfig {
	token: string;
	owner: string;
	repo: string;
	branch: string;
}

export interface EditResult {
	path: string;
	commit: string | null;
}

interface GhFile {
	exists: boolean;
	sha: string | null;
	text: string;
}

function headers(cfg: GithubConfig, hasBody: boolean): Record<string, string> {
	const h: Record<string, string> = {
		Authorization: `Bearer ${cfg.token}`,
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": API_VERSION,
		"User-Agent": USER_AGENT,
	};
	if (hasBody) h["Content-Type"] = "application/json";
	return h;
}

function encodePath(path: string): string {
	return path
		.split("/")
		.filter((s) => s.length > 0)
		.map(encodeURIComponent)
		.join("/");
}

function truncate(s: string, max = 600): string {
	return s.length <= max ? s : `${s.slice(0, max)}… (${s.length} bytes)`;
}

function decodeBase64ToText(b64: string): string {
	const binary = atob(b64.replace(/\s/g, ""));
	const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
	return new TextDecoder().decode(bytes);
}

function encodeTextToBase64(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
	return btoa(binary);
}

function fileUrl(cfg: GithubConfig, path: string, withRef = false): string {
	const url = `${GITHUB_API}/repos/${cfg.owner}/${cfg.repo}/contents/${encodePath(path)}`;
	return withRef ? `${url}?ref=${encodeURIComponent(cfg.branch)}` : url;
}

export async function getFile(cfg: GithubConfig, path: string): Promise<GhFile> {
	const res = await fetch(fileUrl(cfg, path, true), { headers: headers(cfg, false) });
	if (res.status === 404) return { exists: false, sha: null, text: "" };
	const raw = await res.text();
	if (!res.ok) {
		throw new GithubError("get_failed", `GET ${path} failed (HTTP ${res.status}): ${truncate(raw)}`, res.status);
	}
	let data: any;
	try {
		data = JSON.parse(raw);
	} catch {
		throw new GithubError("bad_response", `GET ${path}: non-JSON response.`, res.status);
	}
	if (Array.isArray(data)) throw new GithubError("is_directory", `${path} is a directory, not a file.`, res.status);
	if (data.type !== "file" || typeof data.content !== "string") {
		throw new GithubError("not_a_file", `${path} is not a readable file.`, res.status);
	}
	return { exists: true, sha: data.sha as string, text: decodeBase64ToText(data.content) };
}

async function putFile(
	cfg: GithubConfig,
	path: string,
	text: string,
	sha: string | null,
	message: string,
): Promise<string | null> {
	const body: Record<string, unknown> = {
		message,
		content: encodeTextToBase64(text),
		branch: cfg.branch,
	};
	if (sha) body.sha = sha;
	const res = await fetch(fileUrl(cfg, path), {
		method: "PUT",
		headers: headers(cfg, true),
		body: JSON.stringify(body),
	});
	const raw = await res.text();
	if (!res.ok) {
		const type = res.status === 409 ? "conflict" : "put_failed";
		throw new GithubError(type, `PUT ${path} failed (HTTP ${res.status}): ${truncate(raw)}`, res.status);
	}
	try {
		return (JSON.parse(raw)?.commit?.sha as string) ?? null;
	} catch {
		return null;
	}
}

/** get → transform (pure) → put, retrying once on a 409 sha race. */
async function mutate(
	cfg: GithubConfig,
	path: string,
	message: string,
	transform: (file: GhFile) => string,
	mustExist = true,
): Promise<EditResult> {
	let lastErr: unknown;
	for (let attempt = 0; attempt < 2; attempt++) {
		const file = await getFile(cfg, path);
		if (mustExist && !file.exists) throw new GithubError("not_found", `File not found: ${path}`, 404);
		const next = transform(file); // pure; may throw EditError — propagates straight out
		try {
			const commit = await putFile(cfg, path, next, file.sha, message);
			return { path, commit };
		} catch (e) {
			lastErr = e;
			if (e instanceof GithubError && e.status === 409 && attempt === 0) continue;
			throw e;
		}
	}
	throw lastErr ?? new GithubError("conflict", `Repeated conflict on ${path}.`, 409);
}

export async function readFileLines(
	cfg: GithubConfig,
	path: string,
	startLine?: number,
	endLine?: number,
	lineNumbers = true,
): Promise<{ text: string; totalLines: number }> {
	const file = await getFile(cfg, path);
	if (!file.exists) throw new GithubError("not_found", `File not found: ${path}`, 404);
	return applyRead(file.text, startLine, endLine, lineNumbers);
}

export async function listFiles(
	cfg: GithubConfig,
	path = "",
): Promise<{ name: string; path: string; type: string; size: number }[]> {
	const seg = encodePath(path);
	const base = `${GITHUB_API}/repos/${cfg.owner}/${cfg.repo}/contents${seg ? `/${seg}` : ""}`;
	const res = await fetch(`${base}?ref=${encodeURIComponent(cfg.branch)}`, { headers: headers(cfg, false) });
	if (res.status === 404) throw new GithubError("not_found", `Path not found: ${path || "(root)"}`, 404);
	const raw = await res.text();
	if (!res.ok) {
		throw new GithubError("list_failed", `List ${path || "(root)"} failed (HTTP ${res.status}): ${truncate(raw)}`, res.status);
	}
	let data: any;
	try {
		data = JSON.parse(raw);
	} catch {
		throw new GithubError("bad_response", "List: non-JSON response.", res.status);
	}
	const entries = Array.isArray(data) ? data : [data];
	return entries.map((e: any) => ({ name: e.name, path: e.path, type: e.type, size: e.size ?? 0 }));
}

export async function createFile(
	cfg: GithubConfig,
	path: string,
	content: string,
	message: string,
	overwrite: boolean,
): Promise<EditResult> {
	const file = await getFile(cfg, path);
	if (file.exists && !overwrite) {
		throw new GithubError("exists", `File already exists: ${path} (set overwrite=true to replace).`, 422);
	}
	const commit = await putFile(cfg, path, content, file.sha, message);
	return { path, commit };
}

export async function appendFile(cfg: GithubConfig, path: string, content: string, message: string): Promise<EditResult> {
	return mutate(cfg, path, message, (file) => applyAppend(file.text, content, file.exists), false);
}

export async function insertLines(
	cfg: GithubConfig,
	path: string,
	line: number,
	where: "before" | "after",
	content: string,
	message: string,
): Promise<EditResult> {
	return mutate(cfg, path, message, (file) => applyInsert(file.text, line, where, content));
}

export async function replaceLines(
	cfg: GithubConfig,
	path: string,
	startLine: number,
	endLine: number,
	content: string,
	message: string,
	expectedStartLine?: string,
): Promise<EditResult> {
	return mutate(cfg, path, message, (file) => applyReplace(file.text, startLine, endLine, content, expectedStartLine));
}

export async function deleteLines(
	cfg: GithubConfig,
	path: string,
	startLine: number,
	endLine: number,
	message: string,
	expectedStartLine?: string,
): Promise<EditResult> {
	return mutate(cfg, path, message, (file) => applyDelete(file.text, startLine, endLine, expectedStartLine));
}

export async function deleteFile(cfg: GithubConfig, path: string, message: string): Promise<EditResult> {
	const file = await getFile(cfg, path);
	if (!file.exists) throw new GithubError("not_found", `File not found: ${path}`, 404);
	const res = await fetch(fileUrl(cfg, path), {
		method: "DELETE",
		headers: headers(cfg, true),
		body: JSON.stringify({ message, sha: file.sha, branch: cfg.branch }),
	});
	const raw = await res.text();
	if (!res.ok) {
		throw new GithubError("delete_failed", `DELETE ${path} failed (HTTP ${res.status}): ${truncate(raw)}`, res.status);
	}
	let commit: string | null = null;
	try {
		commit = JSON.parse(raw)?.commit?.sha ?? null;
	} catch {
		/* ignore */
	}
	return { path, commit };
}
