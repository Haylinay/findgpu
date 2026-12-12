import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  PREFIX, inside, validateConfig, parseProfile, assertDirectory,
  assertTrusted, discoverDevices, buildPlan,
} from '../lib/policy.js';

const WORKSPACE = '/project/arbitrary';
const OTHER = '/srv/another-project';
const EXTRA = '/srv/extra';
const TRUSTED = ['/opt/local-cuda/runner.js', '/opt/local-cuda/gpu-policy.json',
  '/opt/local-cuda/lib/policy.js', '/opt/local-cuda/package.json', '/usr/bin/node'];
const SCAN_DIRS = ['/dev', '/dev/dri', '/dev/nvidia-caps'];
// Vendor identity is deliberately irrelevant to DRM device names. This fixture
// represents NVIDIA + AMD KFD + AMD/Intel DRM + WSL/mobile driver interfaces.
const MIXED = [
  '/dev/nvidia12', '/dev/nvidia0', '/dev/nvidiactl', '/dev/nvidia-uvm', '/dev/nvidia-uvm-tools',
  '/dev/nvidia-modeset', '/dev/nvidia-nvswitch0', '/dev/nvidia-nvswitchctl',
  '/dev/kfd', '/dev/dxg', '/dev/mali', '/dev/mali0', '/dev/mali25', '/dev/kgsl-3d0',
  '/dev/dri/card0', '/dev/dri/card1', '/dev/dri/renderD128', '/dev/dri/renderD129', '/dev/dri/controlD64',
  '/dev/nvidia-caps/nvidia-cap1', '/dev/nvidia-caps/nvidia-cap23',
];
const command = ['/bin/sh', '-c', 'printf ok'];
const baseConfig = { bwrapPath: '/usr/bin/bwrap' };
const config = (changes = {}) => ({
  ...baseConfig,
  allowedWorkspaces: [WORKSPACE, OTHER, EXTRA, '/project/arbitrary/sub'],
  allowedDevices: [...MIXED],
  ...changes,
});
const readOnly = (cmd = command) => [...PREFIX, '--', ...cmd];
const writable = (roots = [WORKSPACE], cmd = command) => [
  ...PREFIX, '--tmpfs', '/tmp', ...roots.flatMap(root => ['--bind', root, root]), '--', ...cmd,
];
const enoent = p => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
const failure = code => Object.assign(new Error(code), { code });

// Closed mock FS only. Never falls through to the host's /dev or invokes ioctl.
// Dynamic entry/list maps also test rescanning and TOCTOU fail-closed paths.
function fakeFs(devices = MIXED, overrides = {}, directoryLists = {}) {
  const entries = new Map([
    ...[WORKSPACE, OTHER, EXTRA, '/project', '/project/arbitrary-child', '/project/arbitrary/sub', '/tmp', ...SCAN_DIRS]
      .map(p => [p, { kind: 'directory' }]),
    ...devices.map(p => [p, { kind: 'character' }]),
    ...TRUSTED.map(p => [p, { kind: 'file' }]),
  ]);
  for (const [p, entry] of Object.entries(overrides)) entries.set(p, entry);
  const lists = new Map(Object.entries(directoryLists));
  const calls = [];
  function lookup(operation, p) {
    calls.push([operation, p]);
    const entry = entries.get(p);
    if (!entry) throw enoent(p);
    if (entry.error) throw entry.error;
    if (entry[`${operation}Error`]) throw entry[`${operation}Error`];
    return entry;
  }
  return {
    calls, entries, lists,
    lstatSync(p) {
      const entry = lookup('lstatSync', p);
      return {
        isDirectory: () => entry.kind === 'directory',
        isCharacterDevice: () => entry.kind === 'character' || entry.character === true,
        isSymbolicLink: () => entry.kind === 'symlink',
      };
    },
    realpathSync(p) { return lookup('realpathSync', p).real ?? p; },
    readdirSync(p) {
      const entry = lookup('readdirSync', p);
      if (entry.kind !== 'directory') throw failure('ENOTDIR');
      if (lists.has(p)) return [...lists.get(p)];
      return [...entries].filter(([candidate, item]) => item && candidate !== p && path.dirname(candidate) === p)
        .map(([candidate]) => path.basename(candidate)).reverse();
    },
  };
}
function plan(argv, cfg = config(), io = fakeFs(), trusted = TRUSTED) {
  return buildPlan(argv, cfg, trusted, io);
}
function expectedArgv(argv, devices) {
  const sorted = [...new Set(devices)].sort();
  const dirs = [...new Set(sorted.map(p => path.dirname(p)).filter(p => p !== '/dev'))].sort();
  const separator = argv.indexOf('--');
  return [...argv.slice(0, separator), ...dirs.flatMap(p => ['--dir', p]),
    ...sorted.flatMap(p => ['--dev-bind', p, p]), ...argv.slice(separator)];
}

// Explicit fixture scopes authorise only previously supported devices.
test('PREFIX preserves the exact immutable rc.5 file-isolation profile', () => {
  assert.deepEqual(PREFIX, ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']);
  assert.equal(Object.isFrozen(PREFIX), true);
});
test('discovers mixed GPU interfaces, sorted and deduplicated without vendor or device-count selection', () => {
  const io = fakeFs(MIXED, {}, { '/dev/dri': ['renderD129', 'card1', 'card0', 'renderD128', 'controlD64', 'card1'] });
  assert.deepEqual(discoverDevices(io), [...MIXED].sort());
  assert.deepEqual(io.calls.filter(([op]) => op === 'readdirSync').map(([, p]) => p), SCAN_DIRS);
});
for (const [label, argv] of [
  ['primary workspace', writable()], ['other approved workspace', writable([OTHER])],
  ['workspace subdirectory', writable(['/project/arbitrary/sub'])],
  ['with additional roots', writable([OTHER, WORKSPACE, EXTRA])],
]) {
  test(`all detected GPU interfaces are granted in ${label}`, () => {
    const original = [...argv];
    const cfg = config();
    const before = structuredClone(cfg);
    const result = plan(argv, cfg);
    assert.equal(result.enabled, true);
    assert.deepEqual(result.devices, [...MIXED].sort());
    assert.deepEqual(result.argv, expectedArgv(argv, MIXED));
    assert.deepEqual(result.profile, parseProfile(argv));
    assert.deepEqual(argv, original);
    assert.deepEqual(cfg, before);
    assert.equal(result.argv.includes('--dir') && result.argv.includes('/dev/dri'), true);
    // Nested destinations are created first; /dev already belongs to bwrap.
    const grants = result.argv.slice(result.profile.separator, result.argv.indexOf('--'));
    assert.deepEqual(grants.slice(0, 4), ['--dir', '/dev/dri', '--dir', '/dev/nvidia-caps']);
    assert.equal(grants.some((v, i) => v === '--dir' && grants[i + 1] === '/dev'), false);
  });
}
test('more than 64 devices are all passed; no former three-device or hidden count limit', () => {
  const devices = Array.from({ length: 130 }, (_, i) => `/dev/nvidia${i}`)
    .concat(Array.from({ length: 80 }, (_, i) => `/dev/dri/renderD${128 + i}`));
  const result = plan(writable(), config({ allowedDevices: devices }), fakeFs(devices));
  assert.equal(result.devices.length, 210);
  assert.deepEqual(result.devices, [...devices].sort());
  assert.equal(result.argv.filter(v => v === '--dev-bind').length, 210);
  assert.deepEqual(result.argv, expectedArgv(writable(), devices));
});
test('each buildPlan rescans additions and removals rather than caching discovery', () => {
  const io = fakeFs(['/dev/nvidia0']);
  const cfg = config({ allowedDevices: ['/dev/nvidia0', '/dev/dri/renderD155'] });
  assert.deepEqual(plan(writable(), cfg, io).devices, ['/dev/nvidia0']);
  io.entries.delete('/dev/nvidia0');
  io.entries.set('/dev/dri/renderD155', { kind: 'character' });
  assert.deepEqual(plan(writable([OTHER]), cfg, io).devices, ['/dev/dri/renderD155']);
  io.entries.delete('/dev/dri/renderD155');
  const empty = plan(writable(), cfg, io);
  assert.equal(empty.enabled, false);
  assert.deepEqual(empty.devices, []);
  assert.deepEqual(empty.argv, writable());
  assert.equal(io.calls.filter(([op]) => op === 'readdirSync').length, 9);
});
for (const argv of [readOnly(), writable(), writable([OTHER, EXTRA])]) {
  test(`no detected GPU leaves ${parseProfile(argv).mode}/${parseProfile(argv).workspace ?? 'none'} argv unchanged`, () => {
    const result = plan(argv, config(), fakeFs([]));
    assert.equal(result.enabled, false);
    assert.deepEqual(result.devices, []);
    assert.deepEqual(result.argv, argv);
  });
}
test('all optional scan directories may be absent with ENOENT', () => {
  const io = fakeFs([], Object.fromEntries(SCAN_DIRS.map(p => [p, null])));
  const result = plan(writable(), config(), io);
  assert.deepEqual(result.devices, []);
  assert.deepEqual(result.argv, writable());
});
test('root-only GPU devices need no extra --dir arguments', () => {
  const devices = ['/dev/kfd', '/dev/dxg', '/dev/nvidia999'];
  const cfg = config({ allowedDevices: devices });
  assert.deepEqual(plan(writable(), cfg, fakeFs(devices)).argv, expectedArgv(writable(), devices));
  assert.equal(plan(writable(), cfg, fakeFs(devices)).argv.includes('--dir'), false);
});
test('unrelated devices, by-path aliases and subdirectories are ignored without recursion or lstat', () => {
  const ignored = [
    '/dev/null', '/dev/input', '/dev/disk', '/dev/sda', '/dev/nvme0n1', '/dev/random', '/dev/tty',
    '/dev/nvidia', '/dev/nvidia-1', '/dev/nvidia0backup', '/dev/nvidia-uvm-tools-extra', '/dev/nvidia0\n',
    '/dev/mali-no', '/dev/kgsl-3d', '/dev/kfd0', '/dev/dxg0', '/dev/dri/by-path', '/dev/dri/card',
    '/dev/dri/card-1', '/dev/dri/renderD', '/dev/dri/renderD128foo', '/dev/dri/controlD',
    '/dev/nvidia-caps/nvidia-cap', '/dev/nvidia-caps/nvidia-cap-1', '/dev/nvidia-caps/by-path',
  ];
  const overrides = Object.fromEntries(ignored.map(p => [p, { kind: 'symlink', error: failure('MUST_NOT_ACCESS') }]));
  const io = fakeFs(['/dev/kfd'], overrides);
  assert.deepEqual(discoverDevices(io), ['/dev/kfd']);
  assert.deepEqual(io.calls.filter(([, p]) => ignored.includes(p)), []);
  assert.deepEqual(io.calls.filter(([op]) => op === 'readdirSync').map(([, p]) => p), SCAN_DIRS);
});
test('everything after profile -- is preserved verbatim, including option-looking and shell arguments', () => {
  const cmd = ['/bin/echo', '--', '--bind', '/', '/', '--dev-bind', '/dev', '/dev',
    '$(touch /tmp/never-run)', '; exit 9', 'a\nb', '', 'a b', '"quoted"'];
  for (const argv of [readOnly(cmd), writable([OTHER, EXTRA], cmd)]) {
    const result = plan(argv);
    assert.deepEqual(result.argv, expectedArgv(argv, parseProfile(argv).mode === 'read-only' ? [] : MIXED));
    const tail = argv.slice(argv.indexOf('--'));
    assert.deepEqual(result.argv.slice(-tail.length), tail);
    assert.deepEqual(result.argv.slice(0, PREFIX.length), PREFIX);
  }
});

const malformedProfiles = [
  ['non-array', null], ['argv string', 'bwrap --ro-bind / /'],
  ['non-string', [...PREFIX, '--', 42]], ['NUL in command', readOnly(['/bin/echo', 'x\0y'])],
  ['missing prefix', ['--', '/bin/true']], ['reordered prefix', ['--dev', '/dev', ...PREFIX.slice(0, 3), ...PREFIX.slice(5), '--', '/bin/true']],
  ['changed root mount', ['--bind', ...PREFIX.slice(1), '--', '/bin/true']],
  ['missing separator', [...PREFIX, '/bin/true']], ['missing command', [...PREFIX, '--']],
  ['empty command', readOnly([''])], ['wrong tmpfs', [...PREFIX, '--tmpfs', '/var/tmp', '--bind', WORKSPACE, WORKSPACE, '--', '/bin/true']],
  ['missing workspace', [...PREFIX, '--tmpfs', '/tmp', '--', '/bin/true']],
  ['duplicate workspace', writable([WORKSPACE, WORKSPACE])],
  ['bind source destination differ', [...PREFIX, '--tmpfs', '/tmp', '--bind', WORKSPACE, OTHER, '--', '/bin/true']],
  ['truncated bind', [...PREFIX, '--tmpfs', '/tmp', '--bind', WORKSPACE]],
  ...['relative', '/project/../project/arbitrary', '/project//arbitrary', '/dev', '/dev/nvidia0', '/proc', '/proc/self', '/sys', '/sys/class'].map(root => [`invalid bind ${root}`, writable([root])]),
  ...['--dev-bind', '--bind-try', '--ro-bind', '--share-net', '--unshare-all', '--args', '--file', '--setenv', '--unknown', ';', '$(id)'].map(flag => [`injected option ${flag}`, [...PREFIX, flag, WORKSPACE, WORKSPACE, '--', '/bin/true']]),
  ['injection after writable bind', [...PREFIX, '--tmpfs', '/tmp', '--bind', WORKSPACE, WORKSPACE, '--dev-bind', '/dev', '/dev', '--', '/bin/true']],
  ['bind without workspace-write tmpfs', [...PREFIX, '--bind', WORKSPACE, WORKSPACE, '--', '/bin/true']],
];
for (const [label, argv] of malformedProfiles) {
  test(`fail closed before discovery: ${label}`, () => {
    const io = fakeFs();
    assert.throws(() => plan(argv, config(), io));
    assert.deepEqual(io.calls, []);
  });
}
test('parser still reports original separator, workspace and mode', () => {
  assert.deepEqual(parseProfile(writable([WORKSPACE, EXTRA])), {
    mode: 'workspace-write', workspace: WORKSPACE, roots: [WORKSPACE, EXTRA], separator: PREFIX.length + 8,
  });
  assert.equal(parseProfile(readOnly()).mode, 'read-only');
});

const invalidConfigs = [
  ['missing config', undefined], ['null config', null], ['array config', []],
  ['null prototype', Object.assign(Object.create(null), config())],
  ['custom prototype', Object.assign(Object.create({ injected: true }), config())],
  ['unknown key', config({ command: '/bin/sh' })],
  ...[undefined, null, 'workspace-write', ['read-only'], ['unknown'], ['workspace-write', 'workspace-write'], [42]]
    .map(value => [`allowedModes ${JSON.stringify(value)}`, config({ allowedModes: value })]),
  ...[undefined, null, WORKSPACE, ['relative'], ['/'], ['/sys'], ['/dev'], ['/proc'],
    [`${WORKSPACE}/`], [WORKSPACE, WORKSPACE], ['/project//arbitrary'], ['/project/../project/arbitrary'], [42]]
    .map(value => [`allowedWorkspaces ${JSON.stringify(value)}`, config({ allowedWorkspaces: value })]),
  ...[undefined, null, '/dev/nvidia0', ['/dev/dri'], ['/dev/null'], ['/dev/unknown'], ['/dev/nvidia*'], ['relative'],
    ['/dev/nvidia0', '/dev/nvidia0'], ['/dev//nvidia0'], [42]]
    .map(value => [`allowedDevices ${JSON.stringify(value)}`, config({ allowedDevices: value })]),
  ...[undefined, [], ['/dev/nvidia0']].map(value => [`legacy devices ${JSON.stringify(value)}`, config({ devices: value })]),
  ...[undefined, null, '', 'bwrap', './bwrap', '/usr/../bin/bwrap', '/usr//bin/bwrap', '/usr/bin/bwrap\0']
    .map(value => [`bwrapPath ${JSON.stringify(value)}`, config({ bwrapPath: value })]),
];
for (const [label, cfg] of invalidConfigs) {
  test(`config whitelist rejects ${label} before any FS access`, () => {
    const io = fakeFs();
    assert.throws(() => buildPlan(writable(), cfg, TRUSTED, io));
    assert.deepEqual(io.calls, []);
  });
}
test('configuration is immutable and explicit empty lists are allowed', () => {
  const cfg = config({ allowedModes: [], allowedWorkspaces: [], allowedDevices: [] });
  const before = structuredClone(cfg);
  assert.equal(validateConfig(cfg), cfg);
  assert.deepEqual(cfg, before);
  assert.equal(validateConfig(baseConfig), baseConfig);
});
function assertDenied(argv, cfg) {
  const io = fakeFs();
  const result = plan(argv, cfg, io);
  assert.equal(result.enabled, false);
  assert.deepEqual(result.devices, []);
  assert.deepEqual(result.argv, argv);
  assert.equal(io.calls.some(([, p]) => p === '/dev' || p.startsWith('/dev/')), false,
    'a denied call must not discover host devices');
}
for (const [label, cfg] of [
  ['legacy minimal config', baseConfig],
  ['no workspace scope', { ...baseConfig, allowedDevices: MIXED }],
  ['no device scope', { ...baseConfig, allowedWorkspaces: [WORKSPACE] }],
  ['empty mode list', config({ allowedModes: [] })],
  ['empty workspace list', config({ allowedWorkspaces: [] })],
  ['empty device list', config({ allowedDevices: [] })],
]) {
  test(`GPU denied with ${label}, original sandbox unchanged`, () => assertDenied(writable(), cfg));
}
test('read-only never receives GPU access, even with approved device and workspace lists', () => {
  assertDenied(readOnly(), config());
});
test('scope is exact and every writable root must be approved', () => {
  const cfg = config({ allowedWorkspaces: [WORKSPACE] });
  assert.equal(plan(writable(), cfg).enabled, true);
  for (const roots of [[OTHER], [WORKSPACE, EXTRA], ['/project/arbitrary/sub'],
    ['/project/arbitrary-child'], [OTHER, WORKSPACE]]) {
    assertDenied(writable(roots), cfg);
  }
  assert.equal(plan(writable([WORKSPACE, EXTRA]), config({ allowedWorkspaces: [WORKSPACE, EXTRA] })).enabled, true);
});
test('only the intersection of approved and discovered exact device paths is permitted', () => {
  const allowed = ['/dev/dri/renderD128', '/dev/nvidia0', '/dev/nvidia999'];
  const result = plan(writable(), config({ allowedDevices: allowed }));
  const expected = ['/dev/dri/renderD128', '/dev/nvidia0'];
  assert.deepEqual(result.devices, expected);
  assert.deepEqual(result.argv, expectedArgv(writable(), expected));
  const missing = plan(writable(), config({ allowedDevices: ['/dev/nvidia999'] }));
  assert.equal(missing.enabled, false);
  assert.deepEqual(missing.argv, writable());
});
test('omitted allowedModes defaults only to workspace-write, not read-only', () => {
  const cfg = { ...baseConfig, allowedWorkspaces: [WORKSPACE], allowedDevices: ['/dev/nvidia0'] };
  assert.deepEqual(plan(writable(), cfg).devices, ['/dev/nvidia0']);
  assertDenied(readOnly(), cfg);
});
test('denied calls retain trusted-path validation and fail closed on malformed profiles', () => {
  const io = fakeFs();
  assert.throws(() => plan(writable(), baseConfig, io, ['/missing/runner.js']), /ENOENT/);
  assert.equal(io.calls.some(([op]) => op === 'readdirSync'), false);
});

for (const directory of SCAN_DIRS) {
  for (const [label, entry] of [
    ['symbolic link', { kind: 'symlink', real: '/elsewhere' }],
    ['ordinary file', { kind: 'file' }], ['noncanonical directory', { kind: 'directory', real: '/elsewhere' }],
    ['permission error', { error: failure('EACCES') }],
    ['realpath permission error', { kind: 'directory', realpathSyncError: failure('EPERM') }],
    ['readdir permission error', { kind: 'directory', readdirSyncError: failure('EACCES') }],
  ]) {
    test(`reject scanning ${directory}: ${label}`, () => {
      assert.throws(() => discoverDevices(fakeFs([], { [directory]: entry })));
    });
  }
  test(`missing ${directory} is skipped but other available devices remain`, () => {
    const devices = directory === '/dev/dri' ? ['/dev/kfd'] : ['/dev/dri/renderD128'];
    const io = fakeFs(devices, { [directory]: null });
    assert.deepEqual(discoverDevices(io), devices);
  });
}
for (const device of ['/dev/nvidia0', '/dev/kfd', '/dev/dri/renderD128', '/dev/nvidia-caps/nvidia-cap1']) {
  for (const [label, entry] of [
    ['ordinary file', { kind: 'file' }], ['directory', { kind: 'directory' }],
    ['symlink', { kind: 'symlink', real: '/dev/another' }],
    ['symlink even with character predicate', { kind: 'symlink', character: true }],
    ['noncanonical parent', { kind: 'character', real: '/elsewhere/device' }],
    ['permission error', { error: failure('EACCES') }],
    ['realpath permission error', { kind: 'character', realpathSyncError: failure('EACCES') }],
    ['listed device disappeared', null],
  ]) {
    test(`reject matched node ${device}: ${label}`, () => {
      const directory = path.dirname(device);
      const io = fakeFs([], { [device]: entry }, { [directory]: [path.basename(device)] });
      assert.throws(() => plan(writable(), config(), io));
    });
  }
}

// Existing file confinement and trustworthy launcher requirements are retained.
test('inside compares components, not textual prefixes', () => {
  for (const p of [WORKSPACE, `${WORKSPACE}/child`]) assert.equal(inside(WORKSPACE, p), true);
  for (const p of ['/project/arbitrary-evil', '/project/arbitrar', '/project/other', '/']) assert.equal(inside(WORKSPACE, p), false);
});
for (const [label, entry] of [
  ['symbolic link', { kind: 'symlink', real: '/elsewhere' }], ['ordinary file', { kind: 'file' }],
  ['noncanonical directory', { kind: 'directory', real: '/canonical/elsewhere' }], ['missing directory', null],
]) {
  test(`workspace must still be a canonical directory: ${label}`, () => {
    assert.throws(() => plan(writable(), config(), fakeFs([], { [WORKSPACE]: entry })));
    assert.throws(() => assertDirectory(WORKSPACE, fakeFs([], { [WORKSPACE]: entry })));
    assert.throws(() => plan(writable([OTHER, EXTRA]), config(), fakeFs([], { [EXTRA]: entry })));
  });
}
test('a trailing-slash workspace alias is rejected by canonical-directory validation', () => {
  const alias = `${WORKSPACE}/`;
  assert.throws(() => plan(writable([alias]), config(), fakeFs([], { [alias]: { kind: 'directory', real: WORKSPACE } })), /canonical directory/);
});
for (const [label, p, real] of [
  ['workspace file', `${WORKSPACE}/runner.js`, `${WORKSPACE}/runner.js`],
  ['extraRoot file', `${EXTRA}/gpu-policy.json`, `${EXTRA}/gpu-policy.json`],
  ['tmp file', '/tmp/runner.js', '/tmp/runner.js'],
  ['workspace alias outside', `${WORKSPACE}/linked-runner.js`, '/opt/canonical/runner.js'],
  ['outside alias into workspace', '/opt/linked-runner.js', `${WORKSPACE}/runner.js`],
  ['outside alias into extraRoot', '/opt/linked-config.json', `${EXTRA}/gpu-policy.json`],
  ['outside alias into tmp', '/opt/linked-node', '/tmp/node'],
  ['workspace root itself', WORKSPACE, WORKSPACE], ['tmp root itself', '/tmp', '/tmp'],
]) {
  test(`trusted files still rejected when writable: ${label}`, () => {
    const io = fakeFs([], { [p]: { kind: p === WORKSPACE || p === '/tmp' ? 'directory' : 'file', real } });
    const profile = parseProfile(writable([WORKSPACE, EXTRA]));
    assert.throws(() => assertTrusted([p], profile, io), /sandbox-writable/);
    assert.throws(() => plan(writable([WORKSPACE, EXTRA]), config(), io, [p]), /sandbox-writable/);
    assert.equal(io.calls.some(([op]) => op === 'readdirSync'), false, 'reject before device discovery');
  });
}
test('trusted siblings remain outside workspace boundary; read-only has no writable file roots', () => {
  const trusted = ['/project/arbitrary-neighbor/runner.js', '/tmp-neighbor/node'];
  const io = fakeFs([], Object.fromEntries(trusted.map(p => [p, { kind: 'file' }])));
  assert.doesNotThrow(() => assertTrusted(trusted, parseProfile(writable()), io));
  assert.doesNotThrow(() => assertTrusted(['/tmp/runner.js'], parseProfile(readOnly()), fakeFs([], { '/tmp/runner.js': { kind: 'file' } })));
});
test('trusted path resolution errors fail closed before device discovery', () => {
  const io = fakeFs();
  assert.throws(() => plan(writable(), config(), io, ['/missing/runner.js']), /ENOENT/);
  assert.equal(io.calls.some(([op]) => op === 'readdirSync'), false);
});

// Black-box tests exercise rejection only, before device discovery. A preload
// guard makes any accidental real-/dev access fail loudly; no ioctl or bwrap.
test('runner rejects malformed profiles and writable trusted files before scanning any real devices', { skip: process.platform !== 'linux' }, t => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const fixture = fs.mkdtempSync(path.join(testDir, '.runner-rejection-'));
  t.after(() => {
    const resolved = path.resolve(fixture);
    assert.equal(path.dirname(resolved), testDir);
    assert.ok(path.basename(resolved).startsWith('.runner-rejection-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(fixture, 'lib'));
  fs.mkdirSync(path.join(fixture, 'bin'));
  fs.copyFileSync(new URL('../bin/python', import.meta.url), path.join(fixture, 'bin/python'));
  fs.mkdirSync(path.join(fixture, 'workspace'));
  fs.copyFileSync(new URL('../runner.js', import.meta.url), path.join(fixture, 'runner.js'));
  for (const name of ['profile.js', 'devices.js', 'shell.js', 'python-env.js']) {
    fs.copyFileSync(new URL('../lib/' + name, import.meta.url), path.join(fixture, 'lib', name));
  }
  fs.writeFileSync(path.join(fixture, 'package.json'), '{"type":"module"}');
  const sentinel = path.join(fixture, 'SPAWNED');
  const fakeBwrap = path.join(fixture, 'fake-bwrap.mjs');
  fs.writeFileSync(fakeBwrap, `#!${process.execPath}\nimport fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(sentinel)}, 'unexpected spawn');\n`, { mode: 0o700 });
  fs.writeFileSync(path.join(fixture, 'gpu-policy.json'), JSON.stringify(config({ bwrapPath: fakeBwrap })));
  const guard = path.join(fixture, 'guard.mjs');
  fs.writeFileSync(guard, `import fs from 'node:fs';\nfor (const name of ['lstatSync', 'realpathSync', 'readdirSync']) {\n const original = fs[name];\n fs[name] = function(p, ...args) { if (typeof p === 'string' && (p === '/dev' || p.startsWith('/dev/'))) throw new Error('REAL_DEV_SCAN_FORBIDDEN'); return original.call(this, p, ...args); };\n}\n`);
  const cases = [
    { label: 'unknown option', argv: [...PREFIX, '--share-net', '--', '/bin/true'], error: /unsupported profile/ },
    { label: 'missing command', argv: [...PREFIX, '--'], error: /missing command/ },
    { label: 'workspace trusted runner', argv: writable([fixture]), error: /sandbox-writable/ },
    { label: 'extraRoot trusted runner', argv: writable([path.join(fixture, 'workspace'), fixture]), error: /sandbox-writable/ },
  ];
  for (const c of cases) {
    const child = spawnSync(process.execPath, ['--import', guard, path.join(fixture, 'runner.js'), ...c.argv], {
      encoding: 'utf8', timeout: 10000, env: { ...process.env, NODE_OPTIONS: '' },
    });
    assert.ifError(child.error);
    assert.equal(child.signal, null, c.label);
    assert.equal(child.status, 125, `${c.label}: ${child.stderr}`);
    assert.match(child.stderr, /^dsh-local-cuda: /);
    assert.match(child.stderr, c.error);
    assert.doesNotMatch(child.stderr, /REAL_DEV_SCAN_FORBIDDEN/);
    assert.equal(child.stdout, '');
    assert.equal(fs.existsSync(sentinel), false, `${c.label} must never invoke bwrap`);
  }
});
