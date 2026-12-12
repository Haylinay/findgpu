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
    if (['ENOENT', 'EACCES', 'ENOTDIR', 'ELOOP', 'EPERM', 'ENAMETOOLONG'].includes(error.code)) return false;
    throw error;
  }
}

// DeepInfer and similar projects install wheels into target/<name>-env.
// Inspect metadata only. Bound reads of build directories and never descend
// into unrelated outputs, run a project interpreter or import its packages.
function directory(dir, io) {
  return io.existsSync(dir) && io.lstatSync(dir).isDirectory() && io.realpathSync(dir) === dir;
}

function file(name, io) {
  return io.existsSync(name) && io.lstatSync(name).isFile();
}

function* entries(dir, io) {
  const stream = io.opendirSync(dir);
  try {
    for (let count = 0; ; count++) {
      const item = stream.readSync();
      if (!item) return;
      // An incomplete scan cannot establish that there is only one match.
      if (count >= 1024) throw new RangeError('project directory scan limit');
      yield item;
    }
  } finally {
    stream.closeSync();
  }
}

function pythonTag(searchPath, io) {
  for (const dir of searchPath.split(path.delimiter)) {
    if (!path.isAbsolute(dir)) return;
    const python = path.join(dir, 'python3');
    if (!io.existsSync(python)) continue;
    const name = path.basename(io.realpathSync(python));
    const match = /^python3\.(\d+t?)$/u.exec(name);
    return match ? '3' + match[1] : undefined;
  }
}

function cudaTorch(sdk, searchPath, io) {
  const torch = path.join(sdk, 'torch');
  const lib = path.join(torch, 'lib');
  if (!directory(torch, io) || !file(path.join(torch, '__init__.py'), io) ||
      !directory(lib, io) || !file(path.join(lib, 'libtorch_cuda.so'), io)) return false;
  const tag = pythonTag(searchPath, io);
  for (const item of entries(torch, io)) {
    if (!item.isFile()) continue;
    if (item.name === '_C.so' || item.name === '_C.abi3.so') return true;
    const ext = /^_C\.cpython-(\d+t?)-[\w-]+\.so$/u.exec(item.name);
    if (ext && (!tag || tag === ext[1])) return true;
  }
  return false;
}

function targetPython(dir, env, io) {
  const target = path.join(dir, 'target');
  if (/[:\r\n]/u.test(target) || !directory(target, io)) return;
  let selected;
  for (const item of entries(target, io)) {
    if (!item.isDirectory() || !/^\w[\w.-]*-env$/u.test(item.name)) continue;
    const stem = item.name.slice(0, -4);
    const sdk = path.join(target, item.name);
    if (!directory(sdk, io)) continue;
    const local = path.join(target, stem + '-venv');
    const venv = isVenv(local, io) ? local : undefined;
    if (!cudaTorch(sdk, venv ? path.join(venv, 'bin') : env.PATH, io)) continue;
    // Never choose between two SDKs using filesystem iteration order.
    if (selected) return null;
    const family = stem.replace(/-sm\d+[a-z]?$/u, '');
    const layers = [sdk];
    for (const suffix of [stem + '-overlay', family + '-app-python']) {
      const companion = path.join(target, suffix);
      if (directory(companion, io)) layers.push(companion);
    }
    selected = { venv, layers };
  }
  return selected;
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
      if (isVenv(candidate, io)) return { venv: candidate };
    }
    if (dir === root) break;
  }
  // Never mix a second package tree into a caller-supplied Python path.
  if (env.PYTHONPATH) return;
  try {
    for (let dir = cwd; ; dir = path.dirname(dir)) {
      const resolved = targetPython(dir, env, io);
      if (resolved !== undefined) return resolved ?? undefined;
      if (dir === root) return;
    }
  } catch (error) {
    // Optional discovery must not break Bash for a busy or unreadable build tree.
    if (error instanceof RangeError || error.syscall) return;
    throw error;
  }
}
