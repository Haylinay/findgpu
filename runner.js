import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { shellPlan } from './lib/shell.js';

const FAIL = 'dsh-local-cuda: ';
function fail(error) {
  console.error(FAIL + String(error.message ?? error).replace(/[\r\n]/gu, ' '));
  process.exitCode = 125;
}
try {
  if (process.platform !== 'linux') throw new Error('only native Linux with Bubblewrap is supported');
  const binary = '/usr/bin/bwrap';
  const trusted = [
    ...['runner.js', 'bin/python', 'lib/profile.js', 'lib/shell.js', 'lib/devices.js', 'lib/python-env.js', 'package.json']
      .map(file => fileURLToPath(new URL(file, import.meta.url))),
    process.execPath, binary,
  ];
  const plan = shellPlan(process.argv.slice(2), trusted);
  if (!fs.statSync(binary).isFile()) throw new Error('bwrapPath is not a file');
  fs.accessSync(binary, fs.constants.X_OK);
  const child = spawn(binary, plan.argv, { stdio: 'inherit', shell: false });
  const handlers = new Map();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const handler = () => child.kill(signal);
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  function cleanup() {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
  child.once('error', error => { cleanup(); fail(error); });
  child.once('exit', (code, signal) => {
    cleanup();
    if (signal) process.kill(process.pid, signal);
    else process.exitCode = code ?? 125;
  });
} catch (error) {
  fail(error);
}
