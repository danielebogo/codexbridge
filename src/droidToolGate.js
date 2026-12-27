// Droid runs this before each of its tools and refuses the tool on exit status 2. Only Codex's tools pass, and
// the search that loads them. Anything unreadable is refused.
let input = '';
try {
  for await (const chunk of process.stdin) input += chunk;
  const { tool_name: name } = JSON.parse(input);
  if (typeof name === 'string' && (name === 'ToolSearch' || /^(?:mcp__)?codex__[A-Za-z0-9_-]+$/.test(name))) process.exit(0);
} catch { /* Refused below. */ }
console.error('Your own tools are turned off. Use the tools of the codex MCP server.');
process.exit(2);
