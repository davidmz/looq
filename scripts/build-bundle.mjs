import { chmodSync, existsSync } from 'node:fs';
import { access, cp, mkdir, readdir, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const pnpmBin = join(process.env.LOCALAPPDATA ?? '', 'pnpm', 'bin', 'pnpm.cmd');
const banner = {
  js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
};

function run(command, args, cwd, shell = false) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    shell,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with ${result.status}`);
}

export async function buildBundle({ skipWeb = false, outDir = join(repoRoot, 'dist') } = {}) {
  outDir = resolve(outDir);
  const bundleDir = join(outDir, 'looq-hub');
  const webDist = join(repoRoot, 'web', 'dist');
  const { build } = await import('../server/node_modules/esbuild/lib/main.js');

  await rm(bundleDir, { recursive: true, force: true });
  await mkdir(bundleDir, { recursive: true });

  if (!skipWeb || !(await fileExists(join(webDist, 'index.html')))) {
    const pnpm = process.platform === 'win32' && existsSync(pnpmBin) ? pnpmBin : 'pnpm';
    run(pnpm, ['--dir', 'web', 'build'], repoRoot, process.platform === 'win32');
  }

  await build({
    entryPoints: [join(repoRoot, 'server', 'src', 'bundle-entry.ts')],
    outfile: join(bundleDir, 'looq-hub.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    banner,
    define: { 'import.meta.main': 'false' },
  });
  await build({
    entryPoints: [join(repoRoot, 'server', 'src', 'maintenance', 'worker.ts')],
    outfile: join(bundleDir, 'worker.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    banner,
  });

  const entryFile = join(bundleDir, 'looq-hub.mjs');
  if (process.platform !== 'win32') chmodSync(entryFile, 0o755);

  const migrationsDir = join(bundleDir, 'migrations');
  await mkdir(migrationsDir, { recursive: true });
  const migrations = join(repoRoot, 'server', 'src', 'db', 'migrations');
  for (const name of await readdir(migrations)) {
    if (name.endsWith('.sql')) await cp(join(migrations, name), join(migrationsDir, name));
  }
  await cp(webDist, join(bundleDir, 'web'), { recursive: true });

  const archive = 'looq-hub.tar.gz';
  run('tar', ['-czf', archive, 'looq-hub'], outDir);
  return join(outDir, archive);
}

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

if (import.meta.main) {
  await buildBundle({ skipWeb: process.argv.includes('--skip-web') });
}
