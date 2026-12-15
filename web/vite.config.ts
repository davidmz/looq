import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Hub server: `pnpm dev` in ../server in development, its own port in e2e (playwright.config.ts)
const api = process.env.LOOQ_API ?? 'http://localhost:3000';
const proxy = { '/api': { target: api } };

export default defineConfig(({ mode }) => {
  // Node has localStorage only with a backing file; without it every test worker warns.
  // A throwaway directory, removed when vitest exits.
  const execArgv: string[] = [];
  if (mode === 'test') {
    const dir = mkdtempSync(join(tmpdir(), 'looq-web-storage-'));
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
    execArgv.push('--experimental-webstorage', `--localstorage-file=${join(dir, 'localStorage')}`);
  }
  return {
    plugins: [react()],
    server: { proxy },
    preview: { proxy },
    test: { include: ['src/**/*.test.{ts,tsx}'], execArgv },
  };
});
