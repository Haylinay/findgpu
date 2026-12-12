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
  assert.equal(projectPython(root, cwd, env), backup);
  const main = create(root);
  assert.equal(projectPython(root, cwd, env), main);
  const sub = create(path.dirname(cwd), 'venv');
  assert.equal(projectPython(root, cwd, env), sub);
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
