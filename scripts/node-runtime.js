import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Keeps the selected Homebrew formula usable after its versioned keg is replaced. */
export function nodeRuntime(executable = process.execPath) {
  const brew = executable.match(/^(.+)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/);
  if (!brew) return executable;

  const [, prefix, formula] = brew;
  const stable = path.join(prefix, 'opt', formula, 'bin/node');
  try {
    fs.accessSync(stable, fs.constants.X_OK);
    const actual = fs.realpathSync(stable);
    const cellarFormula = fs.realpathSync(path.join(prefix, 'Cellar', formula));
    const actualFormula = path.dirname(path.dirname(path.dirname(actual)));
    if (actualFormula === cellarFormula && fs.statSync(stable).isFile()) return stable;
  } catch {
    // Keep the resolved Node binary if the formula has no usable opt link.
  }
  return executable;
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  console.log(nodeRuntime());
}
