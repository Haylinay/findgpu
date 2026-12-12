import fs from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PREFIX } from '../lib/profile.js';

const skip = process.env.FINDGPU_TEST_GPU !== '1' && 'set FINDGPU_TEST_GPU=1 on an NVIDIA host with CUDA PyTorch';
test('ordinary Bash trains, saves in cwd, and retains both file policies', { skip, timeout: 150000 }, t => {
  const base = process.env.FINDGPU_ISOLATION_TEST_ROOT;
  assert.ok(base && fs.realpathSync(base) === base && !['/', '/tmp'].includes(base));
  const root = fs.mkdtempSync(path.join(base, 'shell-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'work');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(root, 'outside.txt'), 'intact');
  fs.writeFileSync(path.join(cwd, 'train.py'), `
import os, torch
assert torch.cuda.is_available()
torch.manual_seed(7)
x = torch.ones(64, 4, device='cuda')
model = torch.nn.Sequential(torch.nn.Linear(4, 8), torch.nn.ReLU(), torch.nn.Linear(8, 1)).cuda()
opt = torch.optim.SGD(model.parameters(), lr=.02)
for step in range(12):
    opt.zero_grad()
    loss = (model(x)-2).square().mean()
    if not step: first = loss.item()
    loss.backward()
    opt.step()
assert model[0].weight.grad.is_cuda and loss.item() < first
torch.save(model.state_dict(), 'weights.tmp')
os.replace('weights.tmp', 'weights.pt')
print('TRAINED', loss.device, torch.cuda.get_device_name(), first, loss.item())`);
  const runner = fileURLToPath(new URL('../runner.js', import.meta.url));
  function invoke(extra, cmd) {
    const result = spawnSync(process.execPath, [runner, ...PREFIX, ...extra, '--', 'bash', '-c', cmd],
      { cwd, encoding: 'utf8', timeout: 120000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  const writable = ['--tmpfs', '/tmp', '--bind', cwd, cwd];
  const log = invoke(writable, `set -eu
    test ! -e /dev/nvidia-modeset
    test ! -e /dev/nvidia-uvm-tools
    if (echo wrong > ../outside.txt) 2>/dev/null; then exit 1; fi
    python3 train.py`);
  t.diagnostic(log);
  assert.match(log, /TRAINED cuda/);
  assert.equal(fs.readFileSync(path.join(root, 'outside.txt'), 'utf8'), 'intact');
  const weights = path.join(cwd, 'weights.pt');
  const before = fs.readFileSync(weights);
  assert.ok(before.length > 512);
  invoke([], 'test ! -e /dev/nvidiactl && ! (echo wrong > weights.pt) 2>/dev/null');
  assert.deepEqual(fs.readFileSync(weights), before);
});
