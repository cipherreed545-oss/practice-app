// Settings for the local scan storage started by `make storage-start` (scripts/storage_local.sh).
import { existsSync, readFileSync } from 'node:fs';
import type { StorageSettings } from '../src/config.ts';

export const STORAGE_ENV = `${process.env.PRACTICE_S3_DIR ?? '/tmp/practice-s3'}/env`;

/** Reads the local storage settings and puts its access keys where the AWS library looks for them. */
export function localStorage(): StorageSettings & { accessKeyId: string; secretAccessKey: string } {
  if (!existsSync(STORAGE_ENV)) {
    throw new Error('Local scan storage is not set up. Start it first: make storage-start (see README).');
  }
  const vars = Object.fromEntries(
    readFileSync(STORAGE_ENV, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1)];
    }),
  ) as Record<string, string>;
  process.env.AWS_ACCESS_KEY_ID = vars.AWS_ACCESS_KEY_ID;
  process.env.AWS_SECRET_ACCESS_KEY = vars.AWS_SECRET_ACCESS_KEY;
  return {
    bucket: vars.S3_BUCKET!, region: vars.S3_REGION!, endpoint: vars.S3_ENDPOINT!,
    accessKeyId: vars.AWS_ACCESS_KEY_ID!, secretAccessKey: vars.AWS_SECRET_ACCESS_KEY!,
  };
}
