import fs from 'node:fs';
import path from 'node:path';
import { absolute, assertDirectory, assertTrusted, inside, parseProfile } from './profile.js';
export { PREFIX, assertDirectory, assertTrusted, inside, parseProfile } from './profile.js';

// Legacy manual-policy fixtures only. Not part of the active bundle.

// Kernel device interfaces, not GPU vendor IDs or a fixed device count.
const DEVICE_GROUPS = Object.freeze([
  ['/dev', /^(?:nvidia(?:[0-9]+|ctl|-uvm(?:-tools)?|-modeset|-nvswitch(?:[0-9]+|ctl))|kfd|dxg|mali[0-9]*|kgsl-3d[0-9]+)$/u],
  ['/dev/dri', /^(?:card[0-9]+|renderD[0-9]+|controlD[0-9]+)$/u],
  ['/dev/nvidia-caps', /^nvidia-cap[0-9]+$/u],
]);
const CONFIG_KEYS = new Set(['bwrapPath', 'allowedModes', 'allowedWorkspaces', 'allowedDevices']);
const DEFAULT_MODES = Object.freeze(['workspace-write']);

function exactPath(value) {
  return absolute(value) && path.resolve(value) === value;
}
function workspaceScope(value) {
  return exactPath(value) && value !== '/' &&
    !['/dev', '/proc', '/sys'].some(root => inside(root, value));
}
function gpuScope(value) {
  return exactPath(value) && DEVICE_GROUPS.some(([directory, pattern]) =>
    path.dirname(value) === directory && pattern.test(path.basename(value)));
}
function validateList(config, key, predicate) {
  if (!Object.hasOwn(config, key)) return;
  const values = config[key];
  if (!Array.isArray(values) || Array.from(values).some(value => !predicate(value)) ||
      new Set(values).size !== values.length) {
    throw new Error(`invalid ${key}: expected unique, explicitly supported values`);
  }
}
export function validateConfig(config) {
  if (!config || Object.getPrototypeOf(config) !== Object.prototype) throw new Error('config must be an object');
  if (Object.keys(config).some(k => !CONFIG_KEYS.has(k))) throw new Error('unknown config key');
  if (!absolute(config.bwrapPath)) throw new Error('bwrapPath must be absolute');
  // The rc.5 read-only profile carries no workspace identity. It cannot be
  // safely scoped by this runner; only workspace-write may receive GPU grants.
  validateList(config, 'allowedModes', value => value === 'workspace-write');
  validateList(config, 'allowedWorkspaces', workspaceScope);
  validateList(config, 'allowedDevices', gpuScope);
  return config;
}
function permitsGpu(profile, config) {
  const modes = config.allowedModes ?? DEFAULT_MODES;
  const workspaces = config.allowedWorkspaces ?? [];
  const devices = config.allowedDevices ?? [];
  return modes.includes(profile.mode) && profile.mode === 'workspace-write' &&
    workspaces.length > 0 && devices.length > 0 &&
    profile.roots.every(root => workspaces.includes(root));
}
// A snapshot per invocation: no cache, shell glob, driver loading, or recursion.
// /dev/dri is vendor-neutral (AMD, Intel, NVIDIA nouveau, virtual GPUs, etc.).
// Other known interfaces cover proprietary/compute/mobile GPU drivers.
export function discoverDevices(io = fs) {
  const devices = new Set();
  for (const [directory, pattern] of DEVICE_GROUPS) {
    try {
      io.lstatSync(directory);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    assertDirectory(directory, io);
    for (const name of io.readdirSync(directory)) {
      if (!pattern.test(name)) continue;
      const device = path.join(directory, name);
      const st = io.lstatSync(device);
      if (!st.isCharacterDevice() || st.isSymbolicLink() || io.realpathSync(device) !== device) throw new Error(`not a canonical character device: ${device}`);
      devices.add(device);
    }
  }
  return [...devices].sort();
}
export function buildPlan(argv, config, trustedPaths, io = fs) {
  validateConfig(config);
  const profile = parseProfile(argv);
  for (const root of profile.roots) assertDirectory(root, io);
  assertTrusted(trustedPaths, profile, io);
  // Policies only subtract from the already-validated discovery set. Absent
  // or empty scopes deny GPU access; unapproved calls do not scan host devices.
  // The original file mounts and command remain unchanged in every case.
  const devices = permitsGpu(profile, config)
    ? discoverDevices(io).filter(device => config.allowedDevices.includes(device))
    : [];
  const directories = [...new Set(devices.map(p => path.dirname(p)).filter(p => p !== '/dev'))].sort();
  const grants = [
    ...directories.flatMap(p => ['--dir', p]),
    ...devices.flatMap(p => ['--dev-bind', p, p]),
  ];
  return {
    enabled: devices.length > 0, devices, profile,
    argv: [...argv.slice(0, profile.separator), ...grants, ...argv.slice(profile.separator)],
  };
}
