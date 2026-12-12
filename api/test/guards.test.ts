// Checks on the source code and the logs that keep the safety rules from being bypassed by accident.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loggerOptions } from '../src/app.ts';
import { bearer, devApp } from './helpers.ts';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
function sources(dir = SRC): { file: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [{ file: join(dir, e.name).slice(SRC.length), text: readFileSync(join(dir, e.name), 'utf8') }] : [],
  );
}

describe('source code', () => {
  it('only db.ts talks to the database driver or sets app.user_id', () => {
    for (const { file, text } of sources()) {
      if (file === 'db.ts') continue;
      expect(text, file).not.toMatch(/from ['"]pg['"]/);
      expect(text, file).not.toMatch(/set_config|app\.user_id/);
    }
  });

  it('only storage.ts, idp.ts and ai/bedrock.ts use the AWS libraries', () => {
    for (const { file, text } of sources()) {
      if (file === 'storage.ts' || file === 'idp.ts' || file === 'ai/bedrock.ts') continue;
      expect(text, file).not.toMatch(/@aws-sdk/);
    }
  });

  it('only config.ts and server.ts read environment variables', () => {
    for (const { file, text } of sources()) {
      if (file === 'config.ts' || file === 'server.ts') continue;
      expect(text, file).not.toMatch(/process\.env/);
    }
  });

  it('has no delete routes', () => {
    // A route is registered as app.delete('/api/...') or with method: 'DELETE'. (Map.delete is fine.)
    for (const { file, text } of sources()) expect(text, file).not.toMatch(/\.delete\(\s*['"`]\/|method:\s*['"]DELETE/);
  });
});

describe('logs', () => {
  it('never contain tokens or request bodies', async () => {
    let output = '';
    const stream = new Writable({ write(chunk, _enc, done) { output += chunk.toString(); done(); } });
    const t = await devApp({ logger: { ...loggerOptions, level: 'trace', stream } });
    try {
      const token = await t.login('a_entry');
      await t.app.inject({ method: 'GET', url: '/api/me', headers: bearer(token) });
      await t.app.inject({ method: 'POST', url: '/api/dev/login', payload: { userId: 'not-a-uuid', note: 'SECRET-MARKER' } });
      expect(output.length).toBeGreaterThan(0);
      expect(output).not.toContain(token);
      expect(output).not.toContain('SECRET-MARKER');
      expect(output).not.toMatch(/authorization/i);
    } finally {
      await t.close();
    }
  });
});
