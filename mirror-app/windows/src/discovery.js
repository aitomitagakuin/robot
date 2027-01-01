import { randomBytes } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { Bonjour } from 'bonjour-service';
import { SERVICE_TYPE } from './protocol.js';

/** この端末のIPv4アドレス。Wi-Fiや有線を、仮想アダプターより先に並べる。 */
export function localAddresses() {
  const isVirtual = (name) => /vethernet|virtual|vmware|vbox|wsl|docker|tailscale|vpn/i.test(name);
  return Object.entries(networkInterfaces())
    .flatMap(([name, items]) => items.map((item) => ({ name, ...item })))
    .filter((item) => item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.'))
    .sort((a, b) => isVirtual(a.name) - isVirtual(b.name))
    .map((item) => item.address);
}

/** Windowsは仮想アダプター側にだけ流れることがあるので、アダプターごとに動かす。 */
function openAll() {
  const options = process.platform === 'win32'
    ? localAddresses().map((address) => ({ interface: address })) : [{}];
  return options.map((option) => new Bonjour(option, (error) => console.error('mDNS:', error.message)));
}

/** 近くの端末に公開する。戻り値を呼ぶと止まる。 */
export function advertise(name, port) {
  const all = openAll();
  // PC名は日本語のこともあり、.localも付かないので、探索専用の名前を使う
  const host = `miseru-${randomBytes(4).toString('hex')}.local`;
  for (const bonjour of all) {
    bonjour.publish({ name, type: SERVICE_TYPE, port, host, probe: false });
  }
  return () => {
    for (const bonjour of all) bonjour.unpublishAll(() => bonjour.destroy());
  };
}

/** 映す先を探す。onChangeには { id, name, hosts, port } の一覧が渡る。 */
export function browse(onChange) {
  const found = new Map();
  const report = () => onChange([...found.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja')));
  const all = openAll();
  const browsers = all.map((bonjour) => {
    const browser = bonjour.find({ type: SERVICE_TYPE });
    const update = (service) => {
      const addresses = [service.referer?.address, ...(service.addresses ?? [])]
        .filter((address) => address && isIPv4(address));
      const known = found.get(service.fqdn)?.hosts ?? [];
      found.set(service.fqdn, {
        id: service.fqdn,
        name: service.name,
        hosts: [...new Set([...addresses, ...known, service.host.replace(/\.$/, '')])],
        port: service.port,
      });
      report();
    };
    browser.on('up', update);
    browser.on('srv-update', update);
    browser.on('down', (service) => {
      found.delete(service.fqdn);
      report();
    });
    return browser;
  });
  const timer = setInterval(() => browsers.forEach((browser) => browser.update()), 3000);
  return () => {
    clearInterval(timer);
    browsers.forEach((browser) => browser.stop());
    all.forEach((bonjour) => bonjour.destroy());
  };
}
