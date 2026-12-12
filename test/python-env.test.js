import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { projectPython } from '../lib/python-env.js';
import { shellPlan } from '../lib/shell.js';
import { PREFIX } from '../lib/profile.js';

const env = Object.freeze({ PATH: '/usr/local/bin:/usr/bin:/bin' });
function fixture(t) {
  const base = fs.mkdtempSync('/tmp/python-env-');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'my project');
  const cwd = path.join(root, 'sub', 'src');
  fs.mkdirSync(cwd, { recursive: true });
  function create(at, name = '.venv') {
    const dir = path.join(at, name);
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'pyvenv.cfg'), 'home = /usr/bin\n');
    fs.writeFileSync(path.join(dir, 'bin/activate'), 'exit 2\n');
    fs.symlinkSync(process.execPath, path.join(dir, 'bin/python3'));
    fs.symlinkSync('python3', path.join(dir, 'bin/python'));
    return dir;
  }
  return { base, root, cwd, create };
}

test('prefer the nearest valid env, dot-venv before venv, within workspace', t => {
  const {base, root, cwd, create} = fixture(t);
  create(base);
  assert.equal(projectPython(root, cwd, env), undefined);
  const backup = create(root, 'venv');
  assert.deepEqual(projectPython(root, cwd, env), { venv: backup });
  const main = create(root);
  assert.deepEqual(projectPython(root, cwd, env), { venv: main });
  const sub = create(path.dirname(cwd), 'venv');
  assert.deepEqual(projectPython(root, cwd, env), { venv: sub });
  assert.equal(projectPython(root, base, env), undefined);
  assert.equal(projectPython(root + '/', cwd, env), undefined);
});

test('active Python selections and explicit paths win without probing local files', () => {
  const noProbe = { realpathSync() { assert.fail('unexpected lookup'); } };
  for (const key of ['VIRTUAL_ENV', 'CONDA_PREFIX', 'PYENV_VERSION', 'PYTHONHOME', 'UV_PROJECT_ENVIRONMENT']) {
    assert.equal(projectPython('/p', '/p', { ...env, [key]: 'selected' }, noProbe), undefined);
  }
  assert.equal(projectPython('/p', '/p', {}, noProbe), undefined);
});

test('skip unsafe or incomplete project environments', t => {
  const {base, root, cwd, create} = fixture(t);
  const dir = create(root);
  const shell = path.join(dir, 'bin/bash');
  fs.symlinkSync('/usr/bin/bash', shell);
  assert.equal(projectPython(root, cwd, env), undefined);
  fs.unlinkSync(shell);
  fs.unlinkSync(path.join(dir,'bin/python3'));
  assert.equal(projectPython(root, cwd, env), undefined);
  const other = create(base);
  fs.symlinkSync(other, path.join(cwd, '.venv'));
  assert.equal(projectPython(root, cwd, env), undefined);
  const odd = path.join(root,'dir:extra');
  create(odd);
  assert.equal(projectPython(root, odd, env), undefined);
});

test('no private Python assumed; the inherited PATH and literal Bash source survive', t => {
  const {root, cwd, create} = fixture(t);
  const flags = [...PREFIX, '--tmpfs', '/tmp', '--bind', root, root];
  const command = ['--', 'bash', '-c', 'python3 train.py --label "two words"'];
  const args = [...flags, ...command];
  const masked = { ...env, CUDA_VISIBLE_DEVICES: '' };
  assert.deepEqual(shellPlan(args, [], masked, fs, cwd).argv, args);
  const venv = create(root);
  assert.deepEqual(shellPlan(args, [], masked, fs, cwd).argv,
    [...flags, '--setenv', 'PATH', venv + '/bin:' + env.PATH, '--setenv', 'VIRTUAL_ENV', venv, ...command]);
  for (const key of ['VIRTUAL_ENV', 'CONDA_PREFIX']) {
    assert.deepEqual(shellPlan(args, [], { ...masked, [key]: '/chosen' }, fs, cwd).argv, args);
  }
  const ro = [...PREFIX, ...command];
  assert.deepEqual(shellPlan(ro, [], masked, fs, cwd).argv, ro);
});

test('select Python for each invocation without changing a later session or the parent', t => {
  const { root, cwd, create } = fixture(t);
  const dir = create(root);
  const masked = Object.freeze({ ...env, CUDA_VISIBLE_DEVICES: '-1' });
  const command = ['--', 'bash', '-c', '/other/bin/python train.py'];
  const args = [...PREFIX, '--tmpfs', '/tmp', '--bind', root, root, ...command];
  const plan = shellPlan(args, [], masked, fs, cwd);
  assert.equal(plan.argv.at(-1), command.at(-1));
  assert.equal(plan.argv[plan.argv.indexOf('VIRTUAL_ENV') + 1], dir);
  fs.renameSync(dir, dir + '-offline');
  assert.deepEqual(shellPlan(args, [], masked, fs, cwd).argv, args);
  assert.equal(masked.PATH, env.PATH);
  assert.equal(masked.VIRTUAL_ENV, undefined);
});

function sdk(at, stem, { cuda = true, extension = '_C.so' } = {}) {
  const dir = path.join(at, 'target', stem + '-env');
  const torch = path.join(dir, 'torch');
  fs.mkdirSync(path.join(torch, 'lib'), {recursive: true});
  fs.writeFileSync(path.join(torch, '__init__.py'), 'raise AssertionError("never import during discovery")');
  if (extension) fs.writeFileSync(path.join(torch, extension), '');
  if (cuda) fs.writeFileSync(path.join(torch, 'lib/libtorch_cuda.so'), '');
  return dir;
}

test('a CUDA package tree wins over the CPU reference with matching layers in project order', t => {
  const {root, cwd, base} = fixture(t);
  sdk(root, 'deepinfer-reference', {cuda: false});
  const dir = sdk(root, 'deepinfer-sm120');
  const overlay = path.join(root, 'target/deepinfer-sm120-overlay');
  const app = path.join(root, 'target/deepinfer-app-python');
  for (const d of [overlay, app, path.join(root, 'target/unrelated-app-python')]) fs.mkdirSync(d);
  const expected = {venv: undefined, layers: [dir, overlay, app]};
  assert.deepEqual(projectPython(root, cwd, env), expected);
  assert.deepEqual(projectPython(root, root, env), expected);
  assert.equal(projectPython(cwd, cwd, env), undefined);
  assert.equal(projectPython(root, base, env), undefined);
  const nearer = sdk(cwd, 'another-project');
  assert.deepEqual(projectPython(root, cwd, env).layers, [nearer]);
});

test('explicit environments, project venvs and custom Python paths keep priority', t => {
  const {root, cwd, create} = fixture(t);
  const dir = sdk(root, 'demo');
  for (const key of ['VIRTUAL_ENV', 'PYTHONPATH', 'CONDA_PREFIX', 'PYTHONHOME', 'PYENV_VERSION', 'UV_PROJECT_ENVIRONMENT']) {
    assert.equal(projectPython(root, cwd, {...env, [key]: '/chosen'}), undefined);
  }
  const paired = create(path.dirname(dir), 'demo-venv');
  assert.deepEqual(projectPython(root, cwd, env), {venv: paired, layers:[dir]});
  const normal = create(root);
  assert.deepEqual(projectPython(root, cwd, env), {venv: normal});
});

test('reject ambiguous, incomplete and known ABI-incompatible CUDA packages', t => {
  const {root, cwd} = fixture(t);
  const interpreters = path.join(root, 'interpreters');
  fs.mkdirSync(interpreters);
  fs.writeFileSync(path.join(interpreters, 'python3.14'), 'do not execute', {mode: 0o755});
  fs.symlinkSync('python3.14', path.join(interpreters, 'python3'));
  const current = {PATH: interpreters};
  sdk(root, 'incomplete', {extension: null});
  sdk(root, 'cpu', {cuda:false});
  sdk(root, 'other-version', {extension: '_C.cpython-312-x86_64-linux-gnu.so'});
  assert.equal(projectPython(root, cwd, current), undefined);
  const correct = sdk(root, 'matching', {extension: '_C.cpython-314-x86_64-linux-gnu.so'});
  assert.deepEqual(projectPython(root, cwd, current).layers, [correct]);
  sdk(root, 'another-one');
  assert.equal(projectPython(root, cwd, current), undefined);
});

test('do not follow directory links or put unsafe directory names on PYTHONPATH', t => {
  const {base, root, cwd} = fixture(t);
  const outside = sdk(base, 'external');
  const target = path.join(root,'target');
  fs.symlinkSync(path.dirname(outside), target);
  assert.equal(projectPython(root, cwd, env), undefined);
  fs.unlinkSync(target);
  fs.mkdirSync(target);
  fs.symlinkSync(outside, path.join(target, 'outside-env'));
  sdk(root,'dir:bad');
  assert.equal(projectPython(root, cwd, env), undefined);
  const local = sdk(root,'clean');
  fs.symlinkSync(outside, path.join(target, 'clean-overlay'));
  assert.deepEqual(projectPython(root, cwd, env).layers, [local]);
  const other = path.join(root, 'other:project');
  sdk(other, 'unsafe');
  assert.equal(projectPython(other, other, env), undefined);
});

test('only ordinary workspace Bash receives the package paths and fallback command', t => {
  const {root, cwd} = fixture(t);
  const dir = sdk(root,'local');
  const flags = [...PREFIX, '--tmpfs', '/tmp', '--bind', root, root];
  const command = ['--', 'bash', '-c', 'python train.py "$@"'];
  const masked = Object.freeze({...env, CUDA_VISIBLE_DEVICES: ''});
  const plan = shellPlan([...flags, ...command], [], masked, fs, cwd);
  const fallback = path.resolve(import.meta.dirname, '../bin');
  assert.deepEqual(plan.argv, [...flags, '--setenv', 'PATH', env.PATH + ':' + fallback,
    '--setenv', 'PYTHONPATH', dir, ...command]);
  assert.deepEqual(plan.devices, []);
  assert.equal(masked.PYTHONPATH, undefined);
  for (const input of [[...PREFIX, ...command], [...flags, '--','bash','-i']]) {
    assert.deepEqual(shellPlan(input, [], masked, fs, cwd).argv, input);
  }
  fs.renameSync(dir, dir + '-gone');
  assert.deepEqual(shellPlan([...flags, ...command], [], masked, fs, cwd).argv, [...flags, ...command]);
});

test('skip incomplete scans and close directory handles', t => {
  const {root, cwd} = fixture(t);
  sdk(root,'local');
  let closed = 0;
  let count = 0;
  const io = Object.create(fs);
  io.opendirSync = () => ({
    readSync() { count++; return { isDirectory: () => false }; },
    closeSync() { closed++; }
  });
  assert.equal(projectPython(root, cwd, env, io), undefined);
  assert.equal(closed, 1);
  assert.equal(count, 1025);
});
