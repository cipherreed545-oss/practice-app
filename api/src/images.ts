// Checks that an upload really is a single-page image, and re-saves it. Re-saving:
// - turns the picture upright using the camera's orientation tag;
// - removes every piece of hidden metadata (camera details, GPS location, comments);
// - drops anything that is not image data, so nothing else can hide inside the file.
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { HttpError } from './errors.ts';

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const FORMATS = { jpeg: { type: 'image/jpeg', ext: 'jpg' }, png: { type: 'image/png', ext: 'png' }, webp: { type: 'image/webp', ext: 'webp' } } as const;
type Format = keyof typeof FORMATS;
const NOT_AN_IMAGE = 'Upload a JPEG, PNG or WebP image of one page.';

export interface CleanImage {
  data: Buffer;
  contentType: string;
  ext: string;
  width: number;
  height: number;
  sha256: string;
}

export async function cleanImage(input: Buffer): Promise<CleanImage> {
  if (input.length === 0) throw new HttpError(400, 'The file is empty.');
  if (input.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'The image is larger than 15 MB.');
  const options = { failOn: 'error', limitInputPixels: 80_000_000 } as const;
  let format: Format;
  try {
    const meta = await sharp(input, options).metadata();
    if (!meta.format || !(meta.format in FORMATS)) throw new Error('unsupported');
    if ((meta.pages ?? 1) > 1) throw new HttpError(415, 'Upload one page per image (this file has several).');
    format = meta.format as Format;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(415, NOT_AN_IMAGE);
  }
  try {
    let pipeline = sharp(input, options).rotate();   // upright; sharp writes no metadata unless asked
    if (format === 'jpeg') pipeline = pipeline.jpeg({ quality: 90 });
    else if (format === 'png') pipeline = pipeline.png();
    else pipeline = pipeline.webp({ quality: 90 });
    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    return {
      data,
      contentType: FORMATS[format].type,
      ext: FORMATS[format].ext,
      width: info.width,
      height: info.height,
      sha256: createHash('sha256').update(data).digest('hex'),
    };
  } catch {
    throw new HttpError(415, NOT_AN_IMAGE);
  }
}
