import { expect, test } from 'vitest';
import {
  debianCommand,
  installInstructions,
  updateCommand,
  windowsCommand,
  windowsUpdateCommand,
} from './install.ts';

const HUB = 'https://looq.example.com';

test('Linux steps follow the systemd unit and carry the hub and the token', () => {
  const s = installInstructions('linux', HUB, 'tok123');
  expect(s).toContain("printf '%s\\n' 'tok123' > /etc/looq/token");
  expect(s).toContain("echo 'LOOQ_HUB=https://looq.example.com' > /etc/looq/agent.env");
  expect(s).toContain('systemctl enable --now looq-agent');
  expect(s).toContain('install -m 0640 -g looq /dev/null /etc/looq/token');
});

test('FreeBSD steps use rc.d and sysrc', () => {
  const s = installInstructions('freebsd', HUB, 'tok123');
  expect(s).toContain("sysrc looq_agent_enable=YES looq_agent_hub='https://looq.example.com'");
  expect(s).toContain('/usr/local/etc/looq/token');
  expect(s).toContain('service looq_agent start');
});

test('Windows steps run the installer with the hub and name the token', () => {
  const s = installInstructions('windows', HUB, 'tok123');
  expect(s).toContain('.\\install-windows.ps1 -Hub https://looq.example.com');
  expect(s).toContain('tok123');
});

test('a quote in the token cannot break out of the shell word', () => {
  const s = installInstructions('linux', HUB, "a'b");
  expect(s).toContain("'a'\\''b'");
});

test('the Debian command fetches install.sh from the hub and carries the hub and the code', () => {
  expect(debianCommand(HUB, 'c0de')).toBe(
    "curl -fsSL 'https://looq.example.com/agent/install.sh' | sudo LOOQ_HUB='https://looq.example.com' LOOQ_CODE='c0de' sh",
  );
});

test('a quote in the code cannot break out of the shell word', () => {
  expect(debianCommand(HUB, "a'b")).toContain("LOOQ_CODE='a'\\''b'");
});

test('the update command has no code, so the token stays', () => {
  const s = updateCommand(HUB);
  expect(s).toBe("curl -fsSL 'https://looq.example.com/agent/install.sh' | sudo sh");
  expect(s).not.toContain('LOOQ_CODE');
});

test('the Windows command sets the hub and the code and pipes install.ps1 into iex', () => {
  expect(windowsCommand(HUB, 'c0de')).toBe(
    "$env:LOOQ_HUB='https://looq.example.com'; $env:LOOQ_CODE='c0de'; irm 'https://looq.example.com/agent/install.ps1' | iex",
  );
});

test('a quote in the code cannot break out of the PowerShell string', () => {
  expect(windowsCommand(HUB, "a'b")).toContain("$env:LOOQ_CODE='a''b'");
});

test('the Windows update command has no code, so the token stays', () => {
  const s = windowsUpdateCommand(HUB);
  expect(s).toBe("irm 'https://looq.example.com/agent/install.ps1' | iex");
  expect(s).not.toContain('LOOQ_CODE');
});
