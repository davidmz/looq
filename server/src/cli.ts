// Service commands: pnpm looq <command>, or looq <command> in the image.
import { existsSync } from 'node:fs';
import { dbPath, openCtx } from './app.ts';
import { createInvite } from './auth/invites.ts';
import { ADMIN_ROLE } from './auth/permissions.ts';
import { nowSec } from './clock.ts';
import { type Config, ConfigError, loadConfig } from './config.ts';
import { createHost } from './hosts/hosts.ts';
import { createBackup, verifyBackup } from './maintenance/backup-core.ts';
import {
  backupRoot,
  isBackupId,
  listBackups,
  newBackupId,
  recordVerify,
} from './maintenance/backups.ts';
import { restoreBackup } from './maintenance/restore.ts';
import { SERVER_VERSION } from './version.ts';

const HELP = `Usage: looq <command>

  host add <name>   Create a host and print its agent token (shown once)
  host list         List hosts
  create-admin <email>
                    Print an invite link for a new administrator
  backup            Make a backup now and check it (the server may be running)
  backup list       List backups
  backup verify [id]
                    Check a backup again (the newest by default)
  restore <id>      Restore a backup; the server must be stopped, current data are set aside
`;

type Out = (line: string) => void;

const BACKUP_COMMANDS = new Set(['list', 'verify']);

/** Backups and restore need the configuration only: restore must not open the database it replaces. */
async function backupCommand(
  config: Config,
  group: string,
  command: string | undefined,
  rest: string[],
  out: Out,
): Promise<number> {
  const root = backupRoot(config);
  const nowMs = Date.now();
  try {
    if (group === 'restore') {
      const { manifest, aside } = await restoreBackup(config, command as string, nowMs);
      out(
        `Restored backup ${manifest.id} from ${new Date(manifest.createdAt * 1000).toISOString()}.`,
      );
      out(`The previous data are in ${aside}.`);
      return 0;
    }
    if (command === 'list') {
      for (const b of listBackups(config)) {
        const state = b.verify ? (b.verify.ok ? 'verified' : 'FAILED') : 'not checked';
        out(`${b.id}  ${b.kind}  ${(b.db.size / 1048576).toFixed(1)} MB  ${state}`);
      }
      return 0;
    }
    let id = rest[0];
    if (command === 'verify') {
      id ??= listBackups(config)[0]?.id;
      if (!id) throw new Error('No backups yet');
      if (!isBackupId(id)) throw new Error(`"${id}" is not a backup id (see: looq backup list)`);
    } else {
      if (!existsSync(dbPath(config))) throw new Error('There is no database yet');
      id = newBackupId(nowMs);
      await createBackup({
        dbPath: dbPath(config),
        root,
        id,
        kind: 'manual',
        appVersion: SERVER_VERSION,
        now: Math.floor(nowMs / 1000),
      });
    }
    const verify = await verifyBackup({ root, id, now: Math.floor(nowMs / 1000) });
    recordVerify(root, id, verify);
    out(`${id}: ${verify.ok ? 'ok' : `FAILED\n  ${verify.errors.join('\n  ')}`}`);
    return verify.ok ? 0 : 1;
  } catch (e) {
    out((e as Error).message);
    return 1;
  }
}

/** Runs a command; returns the exit code. */
export async function run(
  args: string[],
  env: Record<string, string | undefined> = process.env,
  out: Out = console.log,
): Promise<number> {
  const [group, command, ...rest] = args;
  const known =
    (group === 'host' && command) ||
    (group === 'create-admin' && command?.includes('@')) ||
    (group === 'backup' && (command === undefined || BACKUP_COMMANDS.has(command))) ||
    (group === 'restore' && command);
  if (!known) {
    out(HELP);
    return group === undefined || group === 'help' ? 0 : 1;
  }
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig(env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    out(e.message);
    return 1;
  }
  if (group === 'backup' || group === 'restore') {
    return backupCommand(config, group, command, rest, out);
  }
  const ctx = openCtx(config);
  try {
    if (group === 'create-admin') {
      const invite = createInvite(ctx, {
        email: command as string,
        role: ADMIN_ROLE,
        invitedBy: null,
      });
      out(`Invite for ${invite.email}: ${invite.link}`);
      return 0;
    }
    if (command === 'add' && rest.length > 0) {
      const name = rest.join(' ').trim();
      const host = createHost(ctx.db, name, nowSec(ctx.clock));
      out(`Host "${name}" created, id ${host.publicId}.`);
      out(`Agent token (shown once, keep it in the agent's token file):`);
      out(host.token);
      return 0;
    }
    if (command === 'list') {
      const rows = ctx.db
        .prepare(
          `SELECT public_id, name, hostname, last_seen, token_hash IS NULL AS revoked
           FROM hosts WHERE deleted_at IS NULL ORDER BY name`,
        )
        .all() as {
        public_id: string;
        name: string;
        hostname: string | null;
        last_seen: number | null;
        revoked: number;
      }[];
      for (const r of rows) {
        const seen = r.last_seen ? new Date(r.last_seen * 1000).toISOString() : 'never';
        out(
          `${r.public_id}  ${r.name}  ${r.hostname ?? '-'}  last seen ${seen}${r.revoked ? '  (token revoked)' : ''}`,
        );
      }
      return 0;
    }
    out(HELP);
    return 1;
  } finally {
    ctx.db.close();
  }
}

if (import.meta.main) process.exitCode = await run(process.argv.slice(2));
