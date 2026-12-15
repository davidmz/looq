import { expect, test } from 'vitest';
import { ICON_PATHS, iconKey } from './osIcons.ts';

test('a Linux system is told by its distribution, from the real os-release names', () => {
  const cases: [string, string][] = [
    ['Debian GNU/Linux 12 (bookworm), kernel 6.1.0-18-amd64', 'debian'],
    ['Ubuntu 22.04.3 LTS, kernel 5.15.0', 'ubuntu'],
    ['Fedora Linux 39 (Server Edition), kernel 6.5.6-300.fc39.aarch64', 'fedora'],
    ['Arch Linux, kernel 6.6.1-arch1-1', 'archlinux'],
    ['CentOS Linux 7 (Core)', 'centos'],
    ['Red Hat Enterprise Linux 9.3 (Plow)', 'redhat'],
    ['Rocky Linux 9.3 (Blue Onyx)', 'rockylinux'],
    ['AlmaLinux 9.3 (Shamrock Pampas Cat)', 'almalinux'],
    ['openSUSE Leap 15.5', 'opensuse'],
    ['SUSE Linux Enterprise Server 15 SP5', 'suse'],
    ['Alpine Linux v3.19', 'alpinelinux'],
    ['Raspbian GNU/Linux 11 (bullseye)', 'raspberrypi'],
    ['Linux Mint 21.2', 'linuxmint'],
    ['Pop!_OS 22.04 LTS', 'popos'],
    ['Kali GNU/Linux Rolling', 'kalilinux'],
  ];
  for (const [text, key] of cases) expect(iconKey('linux', text), text).toBe(key);
});

test('the kernel part never names a distribution', () => {
  // "aarch64" and a kernel built by Arch must not turn a Fedora or Debian host into Arch
  expect(iconKey('linux', 'Debian GNU/Linux 12 (bookworm), kernel 6.1.0-aarch64')).toBe('debian');
  expect(iconKey('linux', 'Unknown Linux, kernel 6.6.1-arch1-1')).toBe('linux');
});

test('falls back to the system itself, and nothing for an unknown one', () => {
  expect(iconKey('linux', null)).toBe('linux');
  expect(iconKey('linux', 'Some Homemade Linux 1')).toBe('linux');
  expect(iconKey('freebsd', 'FreeBSD 14.5-RELEASE')).toBe('freebsd');
  expect(iconKey('freebsd', 'OPNsense 24.1')).toBe('opnsense');
  expect(iconKey('Windows', 'Windows 11 Pro 26H2')).toBe('windows');
  expect(iconKey('darwin', 'macOS 14')).toBe('darwin');
  expect(iconKey('plan9', 'Plan 9')).toBeUndefined();
  expect(iconKey(null)).toBeUndefined();
});

test('every key the rules can produce has a path', () => {
  for (const k of ['linux', 'freebsd', 'windows', 'darwin', 'debian', 'ubuntu', 'proxmox'])
    expect(ICON_PATHS[k], k).toBeTruthy();
});
