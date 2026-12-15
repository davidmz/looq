// Ready-to-paste agent installation steps, taken from agent/dist/ (systemd unit, rc.d script,
// install-windows.ps1) with the Hub address and the host token filled in.
export type Os = 'linux' | 'freebsd' | 'windows';
export const OSES: Os[] = ['linux', 'freebsd', 'windows'];

/** A single-quoted shell word. */
const sh = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/** One command for Debian-family Linux: install.sh from the Hub swaps the one-time code for a token. */
export function debianCommand(hub: string, code: string): string {
  return `curl -fsSL ${sh(`${hub}/agent/install.sh`)} | sudo LOOQ_HUB=${sh(hub)} LOOQ_CODE=${sh(code)} sh`;
}

/** A single-quoted PowerShell string. */
const ps = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** One command for Windows (elevated PowerShell): install.ps1 from the Hub swaps the one-time code for a token. */
export function windowsCommand(hub: string, code: string): string {
  return `$env:LOOQ_HUB=${ps(hub)}; $env:LOOQ_CODE=${ps(code)}; irm ${ps(`${hub}/agent/install.ps1`)} | iex`;
}

/** The same script without a code: it only updates; the hub is read from the installed service. */
export function windowsUpdateCommand(hub: string): string {
  return `irm ${ps(`${hub}/agent/install.ps1`)} | iex`;
}

/** The same script without a code: it only updates, keeping the token; the hub comes from agent.env. */
export function updateCommand(hub: string): string {
  return `curl -fsSL ${sh(`${hub}/agent/install.sh`)} | sudo sh`;
}

export function installInstructions(os: Os, hub: string, token: string): string {
  if (os === 'linux') {
    return [
      'useradd --system --no-create-home --shell /usr/sbin/nologin looq',
      'install -m 0755 looq-agent /usr/local/bin/',
      'install -d -m 0755 /etc/looq/plugins',
      'install -m 0640 -g looq /dev/null /etc/looq/token',
      `printf '%s\\n' ${sh(token)} > /etc/looq/token`,
      `echo ${sh(`LOOQ_HUB=${hub}`)} > /etc/looq/agent.env`,
      'cp looq-agent.service /etc/systemd/system/',
      'systemctl enable --now looq-agent',
    ].join('\n');
  }
  if (os === 'freebsd') {
    return [
      'pw useradd looq -d /nonexistent -s /usr/sbin/nologin -c "Looq agent"',
      'install -m 0755 looq-agent-freebsd-amd64 /usr/local/bin/looq-agent',
      'install -d -m 0755 /usr/local/etc/looq/plugins',
      'install -m 0640 -g looq /dev/null /usr/local/etc/looq/token',
      `printf '%s\\n' ${sh(token)} > /usr/local/etc/looq/token`,
      'install -m 0555 looq_agent.rc /usr/local/etc/rc.d/looq_agent',
      `sysrc looq_agent_enable=YES looq_agent_hub=${sh(hub)}`,
      'service looq_agent start',
    ].join('\n');
  }
  // the PowerShell script asks for the token when %ProgramData%\Looq\token is missing
  return [
    '# elevated PowerShell, next to build\\looq-agent-windows-amd64.exe',
    `.\\install-windows.ps1 -Hub ${hub}`,
    `# when asked for the token, paste: ${token}`,
  ].join('\n');
}
