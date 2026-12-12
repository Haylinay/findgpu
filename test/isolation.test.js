import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { PREFIX, buildPlan, inside } from '../lib/policy.js';

const rootSetting = process.env.FINDGPU_ISOLATION_TEST_ROOT;
const skip = process.platform !== 'linux'
  ? 'native Linux required'
  : !rootSetting && 'set FINDGPU_ISOLATION_TEST_ROOT to an existing dedicated test directory';

// Only writes to two temporary sentinel files created by this test. The
// protected sentinel is never a user's existing file. This test deliberately
// uses a deny-all GPU policy and verifies that it never constructs device grants.
const childCheck = `
  const fs = require('node:fs');
  const [workspaceMarker, outsideMarker, mode] = process.argv.slice(1);
  for (const marker of [workspaceMarker, outsideMarker]) {
    if (fs.readFileSync(marker, 'utf8') !== 'original') {
      throw new Error('test marker was not readable or had unexpected contents');
    }
  }
  function checkWrite(marker, permitted) {
    try {
      fs.writeFileSync(marker, 'changed');
    } catch (error) {
      if (permitted || !['EROFS', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      return;
    }
    if (!permitted) throw new Error('a protected test marker was writable');
  }
  checkWrite(workspaceMarker, mode === 'workspace-write');
  checkWrite(outsideMarker, false);
`;

test('real Bubblewrap preserves workspace-write and read-only file isolation with GPU denied', { skip }, t => {
  const root = fs.realpathSync(rootSetting);
  assert.ok(path.isAbsolute(rootSetting) && path.resolve(rootSetting) === root);
  assert.ok(root !== '/' && !['/tmp', '/dev', '/proc', '/sys'].some(dir => inside(dir, root)),
    'use a dedicated existing test directory outside temporary or system device trees');
  assert.ok(fs.statSync(root).isDirectory());

  const fixture = fs.mkdtempSync(path.join(root, '.findgpu-isolation-'));
  t.after(() => {
    assert.equal(path.dirname(fixture), root);
    assert.ok(path.basename(fixture).startsWith('.findgpu-isolation-'));
    fs.rmSync(fixture, { recursive: true, force: true });
  });

  const workspace = path.join(fixture, 'workspace');
  const protectedDir = path.join(fixture, 'outside');
  fs.mkdirSync(workspace);
  fs.mkdirSync(protectedDir);
  const workspaceMarker = path.join(workspace, 'marker.txt');
  const outsideMarker = path.join(protectedDir, 'marker.txt');
  const bwrapPath = '/usr/bin/bwrap';
  const trusted = [
    process.execPath,
    fileURLToPath(new URL('../runner.js', import.meta.url)),
    fileURLToPath(new URL('../lib/policy.js', import.meta.url)),
    fileURLToPath(new URL('../gpu-policy.json', import.meta.url)),
    bwrapPath,
  ];
  const noGpuConfig = { bwrapPath, allowedModes: [], allowedWorkspaces: [], allowedDevices: [] };

  for (const mode of ['workspace-write', 'read-only']) {
    fs.writeFileSync(workspaceMarker, 'original');
    fs.writeFileSync(outsideMarker, 'original');
    const mounts = mode === 'workspace-write' ? ['--tmpfs', '/tmp', '--bind', workspace, workspace] : [];
    const argv = [...PREFIX, ...mounts, '--', process.execPath, '-e', childCheck, workspaceMarker, outsideMarker, mode];
    const plan = buildPlan(argv, noGpuConfig, trusted);
    assert.equal(plan.enabled, false);
    assert.deepEqual(plan.devices, []);
    assert.deepEqual(plan.argv, argv, 'never run this integration check with added device access');

    const child = spawnSync(bwrapPath, plan.argv, {
      encoding: 'utf8', timeout: 20000, env: { ...process.env, NODE_OPTIONS: '' },
    });
    assert.ifError(child.error);
    assert.equal(child.signal, null, mode);
    assert.equal(child.status, 0, mode + ': ' + child.stderr);
    assert.equal(fs.readFileSync(outsideMarker, 'utf8'), 'original');
    assert.equal(fs.readFileSync(workspaceMarker, 'utf8'), mode === 'workspace-write' ? 'changed' : 'original');
  }
});
