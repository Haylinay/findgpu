import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertTrusted, buildPlan } from './lib/policy.js';

const FAIL = 'dsh-local-cuda: ';
function fail(error) {
  console.error(FAIL + String(error.message ?? error).replace(/[\r\n]/gu, ' '));
  process.exitCode = 125;
}
try {
  if (process.platform !== 'linux') throw new Error('only native Linux with Bubblewrap is supported');
  const configPath = fileURLToPath(new URL('./gpu-policy.json', import.meta.url));
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const trusted = [
    fileURLToPath(import.meta.url), configPath,
    fileURLToPath(new URL('./lib/policy.js', import.meta.url)),
    fileURLToPath(new URL('./package.json', import.meta.url)),
    process.execPath,
  ];
  // Validate and authorize before any subprocess is started. No shell and no
  // search through PATH; the operator chooses the absolute bwrap executable.
  const plan = buildPlan(process.argv.slice(2), config, trusted);
  const binary = fs.realpathSync(config.bwrapPath);
  assertTrusted([config.bwrapPath, binary], plan.profile);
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
