import fs from 'node:fs';
import path from 'node:path';

export const PREFIX = Object.freeze(['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']);
// Kernel device interfaces, not GPU vendor IDs or a fixed device count.
const DEVICE_GROUPS = Object.freeze([
  ['/dev', /^(?:nvidia(?:[0-9]+|ctl|-uvm(?:-tools)?|-modeset|-nvswitch(?:[0-9]+|ctl))|kfd|dxg|mali[0-9]*|kgsl-3d[0-9]+)$/u],
  ['/dev/dri', /^(?:card[0-9]+|renderD[0-9]+|controlD[0-9]+)$/u],
  ['/dev/nvidia-caps', /^nvidia-cap[0-9]+$/u],
]);
export function inside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}
function absolute(value) {
  return typeof value === 'string' && path.isAbsolute(value) && path.normalize(value) === value && !value.includes('\0');
}
export function validateConfig(config) {
  if (!config || Object.getPrototypeOf(config) !== Object.prototype) throw new Error('config must be an object');
  if (Object.keys(config).some(k => k !== 'bwrapPath')) throw new Error('unknown config key (remove legacy workspace/device restrictions)');
  if (!absolute(config.bwrapPath)) throw new Error('bwrapPath must be absolute');
  return config;
}
// Accept only the exact dialect emitted by sandbox-local 0.2.2-rc.5.
// The FIRST writable bind is workspaceRoot, later binds are additionalWritableRoots.
export function parseProfile(argv) {
  if (!Array.isArray(argv) || argv.some(v => typeof v !== 'string' || v.includes('\0'))) throw new Error('invalid argv');
  if (!PREFIX.every((v, i) => argv[i] === v)) throw new Error('unsupported bwrap profile prefix');
  let i = PREFIX.length;
  const roots = [];
  let mode = 'read-only';
  if (argv[i] === '--tmpfs' && argv[i + 1] === '/tmp') {
    mode = 'workspace-write'; i += 2;
    while (argv[i] === '--bind') {
      const source = argv[i + 1], dest = argv[i + 2];
      if (!absolute(source) || source !== dest || ['/dev', '/proc', '/sys'].some(p => inside(p, source))) throw new Error('invalid writable bind');
      roots.push(source); i += 3;
    }
    if (!roots.length || new Set(roots).size !== roots.length) throw new Error('missing or duplicate workspace bind');
  }
  if (argv[i] !== '--' || argv.length <= i + 1 || !argv[i + 1]) throw new Error('unsupported profile or missing command');
  return { mode, workspace: roots[0], roots, separator: i };
}
export function assertDirectory(p, io = fs) {
  if (!io.lstatSync(p).isDirectory() || io.realpathSync(p) !== p) throw new Error(`not a canonical directory: ${p}`);
}
// This is defense in depth, not a substitute for installing trusted files outside
// EVERY workspace writable by agents in the profile.
export function assertTrusted(trustedPaths, profile, io = fs) {
  const roots = profile.mode === 'workspace-write' ? [...profile.roots, '/tmp'] : [];
  for (const p of trustedPaths) {
    const real = io.realpathSync(p);
    if (roots.some(root => inside(root, real) || inside(root, p))) throw new Error(`trusted runner file is sandbox-writable: ${p}`);
  }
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
  // Deliberately independent of workspace and file-policy mode: even read-only
  // commands receive read/write GPU device access. File mounts stay unchanged.
  const devices = discoverDevices(io);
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
