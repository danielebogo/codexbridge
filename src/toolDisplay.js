import path from 'node:path';

function rel(file, cwd) {
  if (!file) return '';
  if (cwd && file.startsWith(cwd + path.sep)) return file.slice(cwd.length + 1);
  return file;
}

function lines(s) {
  if (!s) return 0;
  return String(s).split('\n').length;
}

function short(s, n = 160) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function fence(code, lang = '') {
  const tick = code.includes('```') ? '````' : '```';
  return `${tick}${lang}\n${code}\n${tick}`;
}

// Returns { kind: 'activity', text, details? } | { kind: 'web', action } | { kind: 'plan', plan } | null
export function describeToolUse(block, cwd) {
  const name = block.name || 'tool';
  const input = block.input || {};
  // Keep shell commands, prompts and raw tool inputs in diagnostics outside the timeline.
  switch (name) {
    case 'Bash': {
      const cmd = String(input.command || '');
      const head = input.description ? `**Running:** ${short(input.description, 100)}` : '**Running command**';
      return { kind: 'activity', text: head, details: `${head}\n\n${fence(cmd.length > 1500 ? `${cmd.slice(0, 1500)}\n…` : cmd, 'sh')}` };
    }
    case 'BashOutput':
    case 'KillShell':
    case 'KillBash':
      return { kind: 'activity', text: `**${name === 'BashOutput' ? 'Checking background command' : 'Stopping background command'}**` };
    case 'Read':
      return { kind: 'activity', text: `**Reading** \`${rel(input.file_path, cwd)}\`` };
    case 'Edit': {
      const removed = lines(input.old_string);
      const added = lines(input.new_string);
      return { kind: 'activity', text: `**Editing** \`${rel(input.file_path, cwd)}\` (+${added} −${removed})` };
    }
    case 'MultiEdit': {
      const edits = Array.isArray(input.edits) ? input.edits : [];
      const added = edits.reduce((n, e) => n + lines(e.new_string), 0);
      const removed = edits.reduce((n, e) => n + lines(e.old_string), 0);
      return { kind: 'activity', text: `**Editing** \`${rel(input.file_path, cwd)}\` (${edits.length} edits, +${added} −${removed})` };
    }
    case 'Write':
      return { kind: 'activity', text: `**Writing** \`${rel(input.file_path, cwd)}\` (${lines(input.content)} lines)` };
    case 'NotebookEdit':
      return { kind: 'activity', text: `**Editing notebook** \`${rel(input.notebook_path, cwd)}\`` };
    case 'Grep': {
      const where = input.path ? ` in \`${rel(input.path, cwd)}\`` : '';
      return {
        kind: 'activity',
        text: `**Searching files**${where}`,
        details: `**Searching** for \`${short(input.pattern, 80)}\`${where}`,
      };
    }
    case 'Glob':
      return { kind: 'activity', text: '**Finding files**', details: `**Finding files** \`${short(input.pattern, 80)}\`` };
    case 'LS':
      return { kind: 'activity', text: `**Listing** \`${rel(input.path, cwd) || '.'}\`` };
    case 'WebSearch':
      return { kind: 'web', action: { type: 'search', query: String(input.query || '') } };
    case 'WebFetch':
      return { kind: 'web', action: { type: 'open_page', url: String(input.url || '') } };
    case 'TodoWrite': {
      const todos = Array.isArray(input.todos) ? input.todos : [];
      const list = todos
        .map((t) => {
          const box = t.status === 'completed' ? '[x]' : '[ ]';
          const now = t.status === 'in_progress' ? ' ← in progress' : '';
          return `- ${box} ${t.content}${now}`;
        })
        .join('\n');
      return { kind: 'activity', text: '**Updated plan**', details: list ? `**Updated plan**\n\n${list}` : undefined };
    }
    case 'Task':
    case 'Agent': {
      const target = input.subagent_type ? `\`${input.subagent_type}\` subagent` : 'subagent';
      const head = `**Delegating to ${target}**`;
      return {
        kind: 'activity',
        text: input.description ? `${head} · ${short(input.description, 140)}` : head,
        details: !input.description && input.prompt ? `${head} · ${short(input.prompt, 140)}` : undefined,
      };
    }
    case 'ExitPlanMode':
      return { kind: 'plan', plan: String(input.plan || '') };
    case 'Skill':
      return { kind: 'activity', text: `**Using skill** \`${input.skill || input.name || ''}\`` };
    case 'AskUserQuestion':
      return null;
    default: {
      let label = name;
      if (name.startsWith('mcp__')) {
        const [, server, ...tool] = name.split('__');
        label = `${server} · ${tool.join('__')}`;
      }
      const text = `**${short(label, 100)}**`;
      return { kind: 'activity', text, details: `${text} ${short(JSON.stringify(input), 140)}` };
    }
  }
}

export function describeToolError(name, content, description) {
  let text = content;
  if (Array.isArray(content)) text = content.map((c) => c?.text || '').join('\n');
  text = String(text ?? '').trim();
  const nonEmpty = text.split('\n').filter((l) => l.trim());
  // Claude Code reports a non-zero shell exit as "Exit code N" followed by the command's output.
  // That first line alone ("Bash failed: Exit code 1") says nothing, so name the command the same
  // way the Running line did and show the output's last line, which is usually the actual error
  // (e.g. "could not create image from display").
  const exit = name === 'Bash' && nonEmpty[0]?.match(/^Exit code (\d+)$/);
  if (exit) {
    const head = description ? `**Failed:** ${short(description, 100)}` : '**Command failed**';
    const last = nonEmpty.length > 1 ? `\n\n${fence(short(nonEmpty[nonEmpty.length - 1], 220))}` : '';
    return `${head} (exit ${exit[1]})${last}`;
  }
  const first = nonEmpty[0] || 'failed';
  return `**${name || 'Tool'} failed:** ${short(first, 220)}`;
}
