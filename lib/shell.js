import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeDevices, DeviceUnavailable } from './devices.js';
import { assertDirectory, assertTrusted, parseProfile } from './profile.js';
import { projectPython } from './python-env.js';

// Only the ordinary one-shot DSH bash executor emits this exact argv.
// Never parse the shell source: redirections, quoting, pipelines, virtual
// environments and Python child processes all belong to Bash.
export function shellPlan(argv, trusted, env = process.env, io = fs, cwd = process.cwd()) {
  const profile = parseProfile(argv);
  for (const root of profile.roots) assertDirectory(root, io);
  assertTrusted(trusted, profile, io);
  const command = argv.slice(profile.separator + 1);
  if (profile.mode !== 'workspace-write' || command.length !== 3 ||
      command[0] !== 'bash' || command[1] !== '-c') return { argv, devices: [] };

  const additions = [];
  // Only Bubblewrap's child receives a project PATH. Keep the host runner
  // and the existing Bash environment unchanged when there is no match.
  const { venv, layers } = projectPython(profile.workspace, cwd, env, io) ?? {};
  if (venv) {
    additions.push('--setenv', 'PATH', path.join(venv, 'bin') + ':' + env.PATH,
      '--setenv', 'VIRTUAL_ENV', venv);
  } else if (layers) {
    // Preserve all existing commands. Only fill in a missing 'python' spelling.
    const fallback = fileURLToPath(new URL('../bin', import.meta.url));
    if (!fallback.includes(':')) additions.push('--setenv', 'PATH', env.PATH + ':' + fallback);
  }
  if (layers) additions.push('--setenv', 'PYTHONPATH', layers.join(path.delimiter));

  let devices = [];
  try {
    devices = computeDevices(env, io);
  } catch (error) {
    // A CPU-only machine, masked devices, or driver reset must not prevent
    // ordinary shell commands. No partial grants and no unrestricted retry.
    if (!(error instanceof DeviceUnavailable) && !['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
  for (const device of devices) additions.push('--dev-bind', device, device);
  const i = profile.separator;
  return { argv: [...argv.slice(0, i), ...additions, ...argv.slice(i)], devices };
}
