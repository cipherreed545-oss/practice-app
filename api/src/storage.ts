// Scan image storage. In AWS this is a private S3 bucket that only the API's own role can reach;
// on a developer's machine it is SeaweedFS, which speaks the same S3 interface. Same code for both.
// No other file talks to storage (a test checks this).
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Readable } from 'node:stream';
import type { StorageSettings } from './config.ts';

export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Readable>;
}

export function s3Storage(settings: StorageSettings): Storage {
  const client = new S3Client({
    region: settings.region,
    endpoint: settings.endpoint,
    forcePathStyle: !!settings.endpoint,   // local storage uses http://host/bucket/key addresses
    // Only send checksums when S3 requires them: keeps the local stand-in compatible.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    // Credentials: in AWS from the ECS task role; locally from AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY.
  });
  return {
    async put(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: settings.bucket, Key: key, Body: body, ContentType: contentType }));
    },
    async get(key) {
      const res = await client.send(new GetObjectCommand({ Bucket: settings.bucket, Key: key }));
      return res.Body as Readable;
    },
  };
}
