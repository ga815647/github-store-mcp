/**
 * Pure line-level text operations — no Worker or GitHub dependencies, so they are
 * unit-testable in isolation (see test-lines.mjs). github.ts fetches a file, runs
 * one of these to compute the new full text, then commits it. The GitHub Contents
 * API only ever stores whole files; doing the splice here is what gives the model
 * line-level tools while GitHub records a normal commit.
 *
 * Line numbers are 1-based and inclusive. The file's existing EOL (\n or \r\n) and
 * trailing-newline state are detected and preserved.
 */

export class EditError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EditError";
	}
}

interface SplitText {
	lines: string[];
	eol: string;
	trailingNewline: boolean;
}

export function splitLines(text: string): SplitText {
	const eol = text.includes("\r\n") ? "\r\n" : "\n";
	if (text === "") return { lines: [], eol, trailingNewline: false };
	const trailingNewline = /\r?\n$/.test(text);
	const body = trailingNewline ? text.replace(/\r?\n$/, "") : text;
	return { lines: body.split(/\r?\n/), eol, trailingNewline };
}

function join(lines: string[], eol: string, trailingNewline: boolean): string {
	if (lines.length === 0) return "";
	return lines.join(eol) + (trailingNewline ? eol : "");
}

function splitContent(content: string): string[] {
	return content.split(/\r?\n/);
}

function checkRange(total: number, start: number, end: number): void {
	if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > total) {
		throw new EditError(`Invalid line range ${start}-${end} (file has ${total} line(s)).`);
	}
}

function verify(lines: string[], startLine: number, expected?: string): void {
	if (expected === undefined) return;
	const actual = lines[startLine - 1];
	if (actual !== expected) {
		throw new EditError(
			`Line ${startLine} does not match the expected text.\n` +
				`  expected: ${JSON.stringify(expected)}\n` +
				`  actual:   ${JSON.stringify(actual)}\n` +
				`Re-read the file (read_file) and retry with the current text.`,
		);
	}
}

/** Read the whole file or a 1-based inclusive line range, optionally numbered. */
export function readLines(
	text: string,
	startLine?: number,
	endLine?: number,
	lineNumbers = true,
): { text: string; totalLines: number } {
	const { lines } = splitLines(text);
	const s = startLine !== undefined ? Math.max(1, startLine) : 1;
	const e = endLine !== undefined ? Math.min(lines.length, endLine) : lines.length;
	const slice = e >= s ? lines.slice(s - 1, e) : [];
	const out = lineNumbers ? slice.map((l, i) => `${s + i}\t${l}`) : slice;
	return { text: out.join("\n"), totalLines: lines.length };
}

/** Replace lines [startLine..endLine] (inclusive) with `content` (any line count). */
export function replaceLines(
	text: string,
	startLine: number,
	endLine: number,
	content: string,
	expectedStartLine?: string,
): string {
	const { lines, eol, trailingNewline } = splitLines(text);
	checkRange(lines.length, startLine, endLine);
	verify(lines, startLine, expectedStartLine);
	const next = [...lines.slice(0, startLine - 1), ...splitContent(content), ...lines.slice(endLine)];
	return join(next, eol, trailingNewline);
}

/** Delete lines [startLine..endLine] (inclusive). */
export function deleteLines(
	text: string,
	startLine: number,
	endLine: number,
	expectedStartLine?: string,
): string {
	const { lines, eol, trailingNewline } = splitLines(text);
	checkRange(lines.length, startLine, endLine);
	verify(lines, startLine, expectedStartLine);
	const next = [...lines.slice(0, startLine - 1), ...lines.slice(endLine)];
	return join(next, eol, trailingNewline);
}

/** Insert `content` before/after a 1-based reference line. Empty file → content. */
export function insertLines(
	text: string,
	line: number,
	where: "before" | "after",
	content: string,
): string {
	const { lines, eol, trailingNewline } = splitLines(text);
	const inserted = splitContent(content);
	if (lines.length === 0) return join(inserted, eol, trailingNewline);
	if (!Number.isInteger(line) || line < 1 || line > lines.length) {
		throw new EditError(`Invalid line ${line} (file has ${lines.length} line(s)).`);
	}
	const idx = where === "before" ? line - 1 : line;
	const next = [...lines.slice(0, idx), ...inserted, ...lines.slice(idx)];
	return join(next, eol, trailingNewline);
}

/** Append `content` as new line(s) at the end. Missing/empty file → content. */
export function appendLines(text: string, content: string, exists: boolean): string {
	if (!exists || text === "") return content;
	const { lines, eol, trailingNewline } = splitLines(text);
	const next = [...lines, ...splitContent(content)];
	return join(next, eol, trailingNewline);
}
