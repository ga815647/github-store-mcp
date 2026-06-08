import { z } from "zod";

/**
 * Per-tool zod shapes, used directly as each tool's `inputSchema` so the generated
 * JSON Schema documents every field to the model. owner/repo/branch are optional
 * per-call overrides; when omitted the server falls back to its GITHUB_OWNER /
 * GITHUB_REPO / GITHUB_BRANCH config, so one deployment can serve several repos.
 */

const owner = z.string().min(1).optional().describe("GitHub owner/org. Defaults to the server's GITHUB_OWNER.");
const repo = z.string().min(1).optional().describe("Repository name. Defaults to the server's GITHUB_REPO.");
const branch = z.string().min(1).optional().describe("Branch. Defaults to the server's GITHUB_BRANCH (usually 'main').");
const filePath = z.string().min(1).describe("File path within the repo, e.g. 'docs/notes.md'.");
const message = z.string().min(1).optional().describe("Commit message. A sensible default is used if omitted.");

const target = { owner, repo, branch };

export const readFileShape = {
	...target,
	path: filePath,
	start_line: z.number().int().min(1).optional().describe("First line to read (1-based, inclusive). Omit to read from the start."),
	end_line: z.number().int().min(1).optional().describe("Last line to read (1-based, inclusive). Omit to read to the end."),
	line_numbers: z.boolean().optional().default(true).describe("Prefix each line with its 1-based number (helps pick ranges to edit)."),
};

export const listFilesShape = {
	...target,
	path: z.string().optional().describe("Directory path within the repo. Omit or '' for the repo root."),
};

export const createFileShape = {
	...target,
	path: filePath,
	content: z.string().describe("Full content of the new file."),
	overwrite: z.boolean().optional().default(false).describe("Replace the file if it already exists. Default false."),
	message,
};

export const appendFileShape = {
	...target,
	path: filePath,
	content: z.string().describe("Text to append as new line(s) at the end. The file is created if it does not exist."),
	message,
};

export const insertLinesShape = {
	...target,
	path: filePath,
	line: z.number().int().min(1).describe("Reference line number (1-based) to insert relative to."),
	where: z.enum(["before", "after"]).describe("Insert the new content 'before' or 'after' the reference line."),
	content: z.string().describe("Content to insert (may be multiple lines)."),
	message,
};

export const replaceLinesShape = {
	...target,
	path: filePath,
	start_line: z.number().int().min(1).describe("First line to replace (1-based, inclusive)."),
	end_line: z.number().int().min(1).describe("Last line to replace (1-based, inclusive). Equal to start_line to replace one line."),
	content: z.string().describe("Replacement content (may be more or fewer lines than the original range)."),
	expected_start_line: z.string().optional().describe("Safety check: the exact current text of start_line. The edit fails if it does not match."),
	message,
};

export const deleteLinesShape = {
	...target,
	path: filePath,
	start_line: z.number().int().min(1).describe("First line to delete (1-based, inclusive)."),
	end_line: z.number().int().min(1).describe("Last line to delete (1-based, inclusive)."),
	expected_start_line: z.string().optional().describe("Safety check: the exact current text of start_line. The edit fails if it does not match."),
	message,
};

export const deleteFileShape = {
	...target,
	path: filePath,
	message,
};
