import { shellPlan } from '../lib/shell.js';
import { PREFIX } from '../lib/profile.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { computeDevices } from '../lib/devices.js';
const control = ['/dev/nvidiactl', '/dev/nvidia-uvm'];
function gpu(cards = [0]) {
  const entries = new Map([...control.map((file, i) => [file, [195 * 256 + 255, 508 * 256][i]]),
    ...cards.map(i => ['/dev/nvidia' + i, 195 * 256 + i])]);
  return {
    readdirSync: () => [...Array.from(entries.keys(), k => k.slice(5)), 'random', 'sda', 'dri', 'nvidia-modeset', 'nvidia-uvm-tools', 'nvidia09', 'nvidia0x'],
    readFileSync: () => '195 nvidia\n508 nvidia-uvm\n',
    lstatSync: name => ({ isCharacterDevice: () => entries.has(name), rdev: entries.get(name) }),
    realpathSync: file => file,
  };
}

test('GPU compute uses only verified NVIDIA control, UVM and compute nodes', () => {
  assert.deepEqual(computeDevices({}, gpu([2, 0])), [...control, '/dev/nvidia0', '/dev/nvidia2']);
  assert.deepEqual(computeDevices({ CUDA_VISIBLE_DEVICES: '0' }, gpu()), [...control, '/dev/nvidia0']);
  assert.throws(() => computeDevices({}, gpu([])), /No NVIDIA/);
  for (const env of [{ NVIDIA_VISIBLE_DEVICES: 'none' }, { CUDA_VISIBLE_DEVICES: '' },
    { CUDA_VISIBLE_DEVICES: '-1' }, { CUDA_VISIBLE_DEVICES: '0' }, { CUDA_VISIBLE_DEVICES: 'GPU-1' }]) {
    assert.throws(() => computeDevices(env, gpu([0, 1])), /restricts/);
  }
  assert.throws(() => computeDevices({}, { ...gpu(), readFileSync: () => '' }), /UVM/);
  assert.throws(() => computeDevices({}, { ...gpu(), realpathSync: () => '/dev/null' }), /Unexpected NVIDIA/);
  assert.throws(() => computeDevices({}, { ...gpu(), lstatSync: () => ({ isCharacterDevice: () => true, rdev: 1 }) }), /Unexpected NVIDIA/);
  assert.throws(() => computeDevices({}, { ...gpu(), lstatSync: () => ({ isCharacterDevice: () => false }) }), /Unexpected NVIDIA/);
});

const node = '/opt/node/bin/node';
const trusted = [node, '/opt/trusted/runner.js'];
const writable = [...PREFIX, '--tmpfs', '/tmp', '--bind', '/project', '/project'];
const cmd = ['bash', '-c', 'python3 train.py "$@" | tee /tmp/my-log'];
const argv = [...writable, '--', ...cmd];
const env = { PATH: '/usr/bin:/bin' };
function io(extra = {}) {
  return { ...gpu(), lstatSync(name) {
    if (name.startsWith('/dev/')) return gpu().lstatSync(name);
    return { isDirectory: () => true, isFile: () => false };
  }, existsSync: () => false, ...extra };
}

test('only the workspace-write Bash profile gains verified compute nodes; preserves exact command', () => {
  const plan = shellPlan(argv, trusted, env, io(), '/project');
  assert.deepEqual(plan.devices, [...control, '/dev/nvidia0']);
  assert.deepEqual(plan.argv, [...writable, ...plan.devices.flatMap(n => ['--dev-bind', n, n]), '--', ...cmd]);
});

test('read-only, interactive and non-shell operations keep exact base argv without probing hardware', () => {
  const never = () => assert.fail('unexpected probe');
  const noProbe = io({ readdirSync: never, existsSync: never });
  for (const input of [[...PREFIX, '--', ...cmd],
    [...writable, '--', 'bash', '-i'], [...writable, '--', 'node', 'fs-worker.js'],
    [...writable, '--', ...cmd, 'extra']]) {
    assert.deepEqual(shellPlan(input, trusted, env, noProbe, '/project'), { argv: input, devices: [] });
  }
});

test('restricted GPUs and missing or malformed nodes yield no partial grants', () => {
  for (const system of [io({ readdirSync: () => [] }), io({ readFileSync: () => '' }),
    io({ realpathSync: f => f === '/dev/nvidia0' ? '/unexpected' : f }),
    io({ readdirSync() { throw Object.assign(new Error(), { code: 'EACCES' }); } })]) {
    assert.deepEqual(shellPlan(argv, trusted, env, system, '/project'), { argv, devices: [] });
  }
  assert.deepEqual(shellPlan(argv, trusted, { ...env, CUDA_VISIBLE_DEVICES: '' }, io(), '/project').devices, []);
});

test('fail closed on a changed mount dialect, noncanonical root or writable runtime', () => {
  assert.throws(() => shellPlan([...writable, '--unknown', '--', ...cmd], trusted, env, io(), '/project'), /unsupported/);
  assert.throws(() => shellPlan(argv, ['/project/runner.js'], env, io(), '/project'), /sandbox-writable/);
  assert.throws(() => shellPlan(argv, trusted, env, io({realpathSync: () => '/elsewhere'}), '/project'), /canonical/);
  const extended = [...writable, '--bind', '/opt/node', '/opt/node', '--', ...cmd];
  assert.throws(() => shellPlan(extended, trusted, env, io(), '/project'), /sandbox-writable/);
});
