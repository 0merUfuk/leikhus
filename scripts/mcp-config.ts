// Prints ready-to-paste MCP setup for this clone: bun run mcp:config [project-folder] [tools]
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const bun = Bun.which("bun") ?? process.execPath; // stable path, survives bun upgrades
const ws = process.argv[2] ? resolve(process.argv[2]) : `${root}/.workspaces/sample`;
const tools = process.argv[3] ?? "";
const script = `${root}/server/mcp.ts`;
const claudeEnv = [`-e LEIKHUS_WORKSPACE=${ws}`, ...(tools ? [`-e LEIKHUS_MCP_TOOLS=${tools}`] : [])].join(" ");
const tomlEnv = [`LEIKHUS_WORKSPACE = "${ws}"`, ...(tools ? [`LEIKHUS_MCP_TOOLS = "${tools}"`] : [])].join(", ");
const jsonEnv = { LEIKHUS_WORKSPACE: ws, ...(tools ? { LEIKHUS_MCP_TOOLS: tools } : {}) };

console.log(`Leikhus MCP setup (project-scoped, workspace: ${ws})\n`);
console.log(`Quick toggle (recommended — only enables in this folder):\n  leikhus-mcp on ${ws}${tools ? ` --tools ${tools}` : ""}\n  leikhus-mcp off ${ws}\n`);
console.log(`Claude Code (local to project only):\n  (cd ${ws} && claude mcp add leikhus --scope local ${claudeEnv} -- ${bun} ${script})\n`);
console.log(`Codex (${ws}/.codex/config.toml):\n  [mcp_servers.leikhus]\n  command = "${bun}"\n  args = ["${script}"]\n  env = { ${tomlEnv} }\n  enabled = true\n`);
console.log(`Claude Desktop (claude_desktop_config.json, under "mcpServers"):\n  "leikhus": ${JSON.stringify({ command: bun, args: [script], env: jsonEnv })}\n`);
console.log("Presets for LEIKHUS_MCP_TOOLS: core (game-context,game-harness,gisbrain), canvas (relienne), all (default).");
console.log("Read-only & non-hidden tools by default. Optional: LEIKHUS_MCP_WRITE=1, LEIKHUS_MCP_MAX_CHARS=64000, LEIKHUS_MCP_CACHE_MS=15000, LEIKHUS_MCP_CONCURRENCY=4.");
