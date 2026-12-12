import fs from 'node:fs';
import path from 'node:path';
import { inside } from './profile.js';

// Discovery reads metadata only. No activation scripts, interpreter probes,
// shell expansion, imports, downloads or writes in the host process.
function isVenv(dir, io) {
  if (/[:\r\n]/u.test(dir)) return false;
  try {
    const bin = path.join(dir, 'bin');
    if (io.realpathSync(dir) !== dir || io.realpathSync(bin) !== bin ||
        !io.lstatSync(path.join(dir, 'pyvenv.cfg')).isFile()) return false;
    // Never let an environment replace the shell that DSH requested.
    if (io.existsSync(path.join(bin, 'bash'))) return false;
    for (const cmd of ['python', 'python3']) {
      const file = path.join(bin, cmd);
      if (!io.statSync(file).isFile()) return false;
      io.accessSync(file, fs.constants.X_OK);
    }
    return true;
  } catch (error) {
    if (['ENOENT', 'EACCES', 'ENOTDIR', 'ELOOP', 'EPERM'].includes(error.code)) return false;
    throw error;
  }
}

// DSH sets the runner's cwd to the Bash workdir. Never search a parent
// project outside this session, or treat additional writable roots as projects.
export function projectPython(root, cwd, env, io = fs) {
  if (!env.PATH || env.VIRTUAL_ENV || env.CONDA_PREFIX || env.PYENV_VERSION ||
      env.PYTHONHOME || env.UV_PROJECT_ENVIRONMENT) return undefined;
  if (path.resolve(root) !== root || path.resolve(cwd) !== cwd || !inside(root, cwd)) return undefined;
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    for (const name of ['.venv', 'venv']) {
      const candidate = path.join(dir, name);
      if (isVenv(candidate, io)) return candidate;
    }
    if (dir === root) return undefined;
  }
}
