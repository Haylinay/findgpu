import fs from 'node:fs';
import path from 'node:path';

export const PREFIX = Object.freeze(['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']);
export function inside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}
export function absolute(value) {
  return typeof value === 'string' && path.isAbsolute(value) && path.normalize(value) === value && !value.includes('\0');
}
// Accept only the exact dialect emitted by sandbox-local 0.2.2-rc.5.
// The FIRST writable bind is workspaceRoot, later binds are additionalWritableRoots.
export function parseProfile(argv) {
  if (!Array.isArray(argv) || argv.some(v => typeof v !== 'string' || v.includes('\0'))) throw new Error('invalid argv');
  if (!PREFIX.every((v, i) => argv[i] === v)) throw new Error('unsupported bwrap profile prefix (Landlock and other runner profiles are not supported)');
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
