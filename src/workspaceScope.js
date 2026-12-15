import path from 'node:path';
import { literalPath, localOpenPath, savedFilePath, savedMockup } from './macOpen.js';

// Match only single, literal operands. Unknown shell syntax, substitutions
// and extra commands must retain the project confirmation.
function commandTarget(cmd) {
  if (typeof cmd !== 'string') return null;
  const literal = cmd.trim().match(/^(?:cat|ls|file|stat|mkdir -p)[ \t]+(.+)$/);
  if (literal) return literalPath(literal[1]);
  return localOpenPath(cmd) ?? savedFilePath(cmd) ?? savedMockup(cmd)?.file;
}

function outside(target, project) {
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.split('/').includes('..')) return false;
  // Never probe the protected folder solely to decide whether to ask.
  const comparable = value => path.resolve(value).replace(/^\/System\/Volumes\/Data\//, '/').normalize('NFC').toLowerCase();
  const relative = path.relative(comparable(project), comparable(target));
  return relative.startsWith('../') && relative.split('/').some(part => part !== '..');
}

/** Explicit protected targets are checked separately, including outside the project. */
export function usesProject(call, project) {
  if (!project) return false;
  const { name, prepareArgs } = call.entry;
  const args = call.rawArgs ?? call.args;
  if (name === 'exec' && !prepareArgs) return true;
  if (['exec_command', 'shell_command', 'shell', 'exec'].includes(name)) {
    if (args.workdir !== undefined) return !outside(args.workdir, project);
    return !outside(commandTarget(args.cmd ?? args.command), project);
  }
  if (['read_file', 'list_dir', 'grep_files', 'view_image'].includes(name)) {
    return !outside(args.file_path ?? args.dir_path ?? args.path, project);
  }
  return true;
}
