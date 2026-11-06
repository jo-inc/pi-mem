// pi-mem tools for Claude Code: a dependency-free stdio MCP server exposing memory_write, memory_read,
// memory_search and scratchpad over the same memory directory pi uses (PI_MEMORY_DIR / .pi-mem.json).
// Run: node claude-code/mcp-server.ts   (Node 23.6+ runs the TypeScript directly)
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import {
	buildConfig,
	dailyPath,
	ensureDirs,
	nowTimestamp,
	parseScratchpad,
	readFileSafe,
	readMemoryFile,
	searchMemory,
	serializeScratchpad,
	todayStr,
} from "../lib.ts";

const config = buildConfig();
const SID = "claude-code";

function gitCommit(message: string) {
	if (!config.autocommit) return;
	try {
		execFileSync("git", ["add", "-A"], { cwd: config.memoryDir, stdio: "ignore", timeout: 5000 });
		execFileSync("git", ["commit", "-m", message, "--allow-empty-message", "--no-verify"], { cwd: config.memoryDir, stdio: "ignore", timeout: 5000 });
	} catch {}
}

function writeStamped(file: string, content: string, overwrite: boolean) {
	const ts = nowTimestamp();
	if (overwrite) return fs.writeFileSync(file, `<!-- last updated: ${ts} [${SID}] -->\n${content}`, "utf-8");
	const existing = readFileSafe(file) ?? "";
	fs.writeFileSync(file, existing + (existing.trim() ? "\n\n" : "") + `<!-- ${ts} [${SID}] -->\n${content}`, "utf-8");
}

function memoryWrite(a: any): string {
	const overwrite = a.mode === "overwrite";
	if (a.target === "note") {
		if (!a.filename) return "Error: 'filename' is required for target 'note'.";
		const safe = path.basename(a.filename);
		writeStamped(path.join(config.notesDir, safe), a.content, overwrite);
		gitCommit(`note: ${safe}`);
		return `${overwrite ? "Wrote" : "Appended to"} notes/${safe}`;
	}
	if (a.target === "daily") {
		const date = todayStr(config.timezone);
		writeStamped(dailyPath(config.dailyDir, date), a.content, false);
		gitCommit(`daily: ${date}`);
		return `Appended to daily/${date}.md`;
	}
	writeStamped(config.memoryFile, a.content, overwrite);
	gitCommit(`memory: ${overwrite ? "overwrite" : "append"}`);
	return overwrite ? "Overwrote MEMORY.md" : "Appended to MEMORY.md";
}

function listFiles(): string {
	const sections: string[] = [];
	const ls = (dir: string, ext = ".md") => { try { return fs.readdirSync(dir).filter((f) => f.endsWith(ext)).sort(); } catch { return []; } };
	const root = ls(config.memoryDir).concat(ls(config.memoryDir, ".json")).sort();
	if (root.length) sections.push(`Files:\n${root.map((f) => `- ${f}`).join("\n")}`);
	const notes = ls(config.notesDir);
	if (notes.length) sections.push(`Notes:\n${notes.map((f) => `- notes/${f}`).join("\n")}`);
	const daily = ls(config.dailyDir).reverse();
	if (daily.length) sections.push(`Daily logs (${daily.length}):\n${daily.slice(0, 10).map((f) => `- daily/${f}`).join("\n")}`);
	return sections.join("\n\n") || "Memory directory is empty.";
}

function memoryRead(a: any): string {
	if (a.target === "list") return listFiles();
	if (a.target === "file") return a.filename ? readMemoryFile(config, a.filename).text : "Error: 'filename' is required for target 'file'.";
	if (a.target === "note") {
		if (!a.filename) return "Error: 'filename' is required for target 'note'.";
		const safe = path.basename(a.filename);
		return readFileSafe(path.join(config.notesDir, safe)) || `Note not found: notes/${safe}`;
	}
	if (a.target === "daily") {
		const d = a.date ?? todayStr(config.timezone);
		return readFileSafe(dailyPath(config.dailyDir, d)) || `No daily log for ${d}.`;
	}
	if (a.target === "scratchpad") return readFileSafe(config.scratchpadFile)?.trim() || "SCRATCHPAD.md is empty or does not exist.";
	return readFileSafe(config.memoryFile) || "MEMORY.md is empty or does not exist.";
}

function memorySearch(a: any): string {
	const r = searchMemory(config, a.query, a.max_results ?? 3);
	const parts: string[] = [];
	if (r.fileMatches.length) parts.push(`Files matching "${a.query}":\n${r.fileMatches.map((f) => `- ${f}`).join("\n")}`);
	if (r.lineResults.length) parts.push(`Content matches:\n${r.lineResults.map((x) => `${x.file}:${x.line}: ${x.text}`).join("\n")}`);
	return parts.join("\n\n") || `No results for "${a.query}".`;
}

function scratchpad(a: any): string {
	let items = parseScratchpad(readFileSafe(config.scratchpadFile) ?? "");
	const save = (msg: string) => { fs.writeFileSync(config.scratchpadFile, serializeScratchpad(items), "utf-8"); gitCommit(msg); };
	if (a.action === "list") return items.length ? serializeScratchpad(items) : "Scratchpad is empty.";
	if (a.action === "add") {
		if (!a.text) return "Error: 'text' is required for add.";
		items.push({ done: false, text: a.text, meta: `<!-- ${nowTimestamp()} [${SID}] -->` });
		save("scratchpad: add");
		return `Added: - [ ] ${a.text}\n\n${serializeScratchpad(items)}`;
	}
	if (a.action === "done" || a.action === "undo") {
		if (!a.text) return `Error: 'text' is required for ${a.action}.`;
		const toDone = a.action === "done";
		const item = items.find((i) => i.done !== toDone && i.text.toLowerCase().includes(a.text.toLowerCase()));
		if (!item) return `No matching ${toDone ? "open" : "done"} item found for: "${a.text}"`;
		item.done = toDone;
		save(`scratchpad: ${a.action}`);
		return `Updated.\n\n${serializeScratchpad(items)}`;
	}
	if (a.action === "clear_done") {
		const before = items.length;
		items = items.filter((i) => !i.done);
		save("scratchpad: clear_done");
		return `Cleared ${before - items.length} done item(s).\n\n${serializeScratchpad(items)}`;
	}
	return `Unknown action: ${a.action}`;
}

const str = (description: string, extra: object = {}) => ({ type: "string", description, ...extra });
const TOOLS = [
	{
		name: "memory_write",
		description: "Write to pi-mem memory files. 'long_term' = MEMORY.md (durable facts, decisions, preferences; append or overwrite). 'daily' = append to today's daily log. 'note' = create/update notes/<filename> (append or overwrite). Use when asked to remember something or when you learn an important preference or decision.",
		inputSchema: { type: "object", required: ["target", "content"], properties: {
			target: str("Where to write", { enum: ["long_term", "daily", "note"] }),
			content: str("Content to write (Markdown)"),
			mode: str("Default 'append'. Daily always appends.", { enum: ["append", "overwrite"] }),
			filename: str("Filename for 'note' target (e.g. 'lessons.md')"),
		} },
		run: memoryWrite,
	},
	{
		name: "memory_read",
		description: "Read pi-mem memory: 'long_term' (MEMORY.md), 'scratchpad', 'daily' (default today; pass date YYYY-MM-DD), 'file' (any path in the memory dir), 'note' (notes/<filename>), or 'list' (all files).",
		inputSchema: { type: "object", required: ["target"], properties: {
			target: str("What to read", { enum: ["long_term", "scratchpad", "daily", "file", "note", "list"] }),
			date: str("Date for daily log (YYYY-MM-DD). Default: today."),
			filename: str("Filename for 'file' or 'note' target"),
		} },
		run: memoryRead,
	},
	{
		name: "memory_search",
		description: "Search all pi-mem memory files (MEMORY.md, scratchpad, daily logs, notes, other .md) by filename and content. Case-insensitive keywords; results ranked by how many words match.",
		inputSchema: { type: "object", required: ["query"], properties: {
			query: str("Keywords to search for; natural language works"),
			max_results: { type: "number", description: "Maximum results (default 3)" },
		} },
		run: memorySearch,
	},
	{
		name: "scratchpad",
		description: "Manage the pi-mem checklist of things to fix later or keep in mind: 'add', 'done' / 'undo' (match by substring), 'clear_done', 'list'.",
		inputSchema: { type: "object", required: ["action"], properties: {
			action: str("What to do", { enum: ["add", "done", "undo", "clear_done", "list"] }),
			text: str("Item text for add, or substring to match for done/undo"),
		} },
		run: scratchpad,
	},
];

function reply(id: unknown, result: unknown) {
	process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}

createInterface({ input: process.stdin }).on("line", (line) => {
	let msg: any;
	try { msg = JSON.parse(line); } catch { return; }
	if (msg.id === undefined) return;
	if (msg.method === "initialize") {
		return reply(msg.id, { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "pi-mem", version: "1.2.0" } });
	}
	if (msg.method === "tools/list") return reply(msg.id, { tools: TOOLS.map(({ run, ...t }) => t) });
	if (msg.method === "tools/call") {
		const tool = TOOLS.find((t) => t.name === msg.params?.name);
		if (!tool) return reply(msg.id, { content: [{ type: "text", text: `Unknown tool: ${msg.params?.name}` }], isError: true });
		try {
			ensureDirs(config);
			return reply(msg.id, { content: [{ type: "text", text: tool.run(msg.params.arguments ?? {}) }] });
		} catch (e: any) {
			return reply(msg.id, { content: [{ type: "text", text: `Error: ${e?.message ?? e}` }], isError: true });
		}
	}
	if (msg.method === "ping") return reply(msg.id, {});
	process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } }) + "\n");
});
