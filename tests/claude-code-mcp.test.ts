import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const SERVER = path.join(import.meta.dirname, "..", "claude-code", "mcp-server.ts");

async function session(requests: object[]): Promise<any[]> {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-mem-mcp-"));
	const env: Record<string, string | undefined> = { ...process.env, PI_MEMORY_DIR: dir, PI_AUTOCOMMIT: "0" };
	delete env.PI_DAILY_DIR;
	const child = spawn(process.execPath, [SERVER], { env });
	let out = "";
	child.stdout.on("data", (d) => (out += d));
	for (const r of requests) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...r }) + "\n");
	child.stdin.end();
	await new Promise((res) => child.on("close", res));
	fs.rmSync(dir, { recursive: true, force: true });
	return out.trim().split("\n").map((l) => JSON.parse(l));
}

const call = (id: number, name: string, args: object) => ({ id, method: "tools/call", params: { name, arguments: args } });
const text = (r: any) => r.result.content[0].text;

test("initialize and list the four memory tools", async () => {
	const [init, list] = await session([{ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, { id: 2, method: "tools/list" }]);
	assert.equal(init.result.serverInfo.name, "pi-mem");
	assert.deepEqual(list.result.tools.map((t: any) => t.name), ["memory_write", "memory_read", "memory_search", "scratchpad"]);
});

test("write, read, search and scratchpad round-trip", async () => {
	const r = await session([
		call(1, "memory_write", { target: "long_term", content: "Prefers plain language." }),
		call(2, "memory_read", { target: "long_term" }),
		call(3, "memory_write", { target: "note", filename: "lessons.md", content: "Verify the post-tap experience." }),
		call(4, "memory_search", { query: "post-tap" }),
		call(5, "scratchpad", { action: "add", text: "rotate keys" }),
		call(6, "scratchpad", { action: "done", text: "rotate" }),
		call(7, "memory_write", { target: "note", content: "missing filename" }),
	]);
	assert.match(text(r[1]), /Prefers plain language\./);
	assert.match(text(r[1]), /\[claude-code\]/);
	assert.match(text(r[3]), /notes\/lessons\.md/);
	assert.match(text(r[5]), /- \[x\] rotate keys/);
	assert.match(text(r[6]), /filename' is required/);
});
