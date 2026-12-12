import fs from 'node:fs';

export class DeviceUnavailable extends Error {}

// CUDA compute only. Never accept a device path from a tool call, grant a
// device directory, change permissions, or try to create/load driver nodes.
export function computeDevices(env = process.env, io = fs) {
  const cards = io.readdirSync('/dev').filter(x => /^nvidia(?:0|[1-9]\d{0,2})$/u.test(x))
    .map(x => Number(x.slice(6))).filter(n => n < 255).sort((a, b) => a - b);
  if (!cards.length) throw new DeviceUnavailable('No NVIDIA compute device is visible to the DSH host.');
  for (const key of ['NVIDIA_VISIBLE_DEVICES', 'CUDA_VISIBLE_DEVICES']) {
    const mask = env[key];
    if (mask === undefined || (key === 'NVIDIA_VISIBLE_DEVICES' && mask === 'all')) continue;
    // CUDA ordinals can differ from device minors. Never infer a physical
    // assignment from an ordinal or UUID on a restricted multi-card host.
    if (!(cards.length === 1 && cards[0] === 0 && mask === '0')) {
      throw new DeviceUnavailable(key + ' restricts GPU visibility. Cannot safely infer an assignment.');
    }
  }
  const uvm = Number(io.readFileSync('/proc/devices', 'utf8').match(/^\s*(\d+) nvidia-uvm$/mu)?.[1]);
  if (!uvm) throw new DeviceUnavailable('NVIDIA UVM driver is unavailable.');
  function device(name, major, minor) {
    const file = '/dev/' + name;
    const st = io.lstatSync(file);
    const expected = (major * 256) + minor;
    if (!st.isCharacterDevice() || st.rdev !== expected || io.realpathSync(file) !== file) {
      throw new DeviceUnavailable('Unexpected NVIDIA device: ' + file);
    }
    return file;
  }
  return [device('nvidiactl', 195, 255), device('nvidia-uvm', uvm, 0),
    ...cards.map(n => device('nvidia' + n, 195, n))];
}
