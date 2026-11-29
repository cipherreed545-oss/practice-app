// Scans through the API, with dummy test-pattern images generated here (never real scans).
// Phase 4 "Done when": practice A cannot open practice B's files.
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, devApp, storageForTests, user } from './helpers.ts';

const A = DEV_PRACTICES.A;
const B = DEV_PRACTICES.B;
let counter = 0;

/** A dummy page: grey background with "DUMMY PAGE n" written on it. Different every call. */
async function dummyPage(format: 'jpeg' | 'png' | 'webp' = 'jpeg', exif = false): Promise<Buffer> {
  counter += 1;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="560"><rect width="100%" height="100%" fill="#eee"/>` +
    `<text x="40" y="100" font-size="36" font-family="sans-serif">DUMMY PAGE ${counter}</text></svg>`;
  let img = sharp(Buffer.from(svg));
  if (exif) img = img.withExif({ IFD0: { Artist: 'Dummy Person', Copyright: 'Dummy camera owner' } });
  return format === 'png' ? img.png().toBuffer() : format === 'webp' ? img.webp().toBuffer() : img.jpeg().toBuffer();
}

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = new Map<string, string>();
function as(key: string) {
  const headers = bearer(tokens.get(key)!);
  return {
    get: (url: string) => t.app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload: object) => t.app.inject({ method: 'POST', url, headers, payload }),
    patch: (url: string, payload: object) => t.app.inject({ method: 'PATCH', url, headers, payload }),
    upload: (url: string, body: Buffer, type = 'image/jpeg') =>
      t.app.inject({ method: 'POST', url, headers: { ...headers, 'content-type': type }, payload: body }),
  };
}
const scansOf = (org: string, patientId: string) => `/api/practices/${org}/patients/${patientId}/scans`;
const imageUrl = (org: string, scanId: string) => `/api/practices/${org}/scans/${scanId}/image`;
const scanUrl = (org: string, scanId: string) => `/api/practices/${org}/scans/${scanId}`;
const keyOf = (org: string, patientId: string, scanId: string, ext = 'jpg') => `org/${org}/patient/${patientId}/${scanId}.${ext}`;

let aPatient = '';
let bPatient = '';
let bScan = '';
async function addPatient(key: string, org: string, code: string) {
  const res = await as(key).post(`/api/practices/${org}/patients`, { code });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}
async function upload(key = 'a_entry', org = A as string, patient = aPatient, query = '') {
  const res = await as(key).upload(`${scansOf(org, patient)}${query}`, await dummyPage());
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

beforeAll(async () => {
  t = await devApp();
  for (const k of ['a_admin', 'a_pract', 'a_entry', 'b_pract', 'b_entry', 'nobody']) tokens.set(k, await t.login(k));
  aPatient = await addPatient('a_entry', A, 'S001');
  bPatient = await addPatient('b_entry', B, 'S001');
  bScan = (await upload('b_entry', B, bPatient)).id;
});
afterAll(() => t.close());

describe('uploading', () => {
  it('stores a page under a name made only of codes, and lists it', async () => {
    const scan = await upload('a_entry', A, aPatient, '?pageNumber=3');
    expect(scan).toMatchObject({ patientId: aPatient, pageNumber: 3, rotation: 0, isIdentityPage: false, status: 'active',
      contentType: 'image/jpeg', width: 400, height: 560, uploadedBy: user('a_entry'), visitIds: [] });
    const stored = await storageForTests.storage.get(keyOf(A, aPatient, scan.id));   // exactly this name
    expect((await sharp(Buffer.from(await stored.toArray().then((c) => Buffer.concat(c)))).metadata()).width).toBe(400);
    const list = (await as('a_pract').get(scansOf(A, aPatient))).json().scans;
    expect(list.map((s: { id: string }) => s.id)).toContain(scan.id);
  });

  it('removes hidden metadata such as the camera owner', async () => {
    const withExif = await dummyPage('jpeg', true);
    expect((await sharp(withExif).metadata()).exif).toBeDefined();
    const res = await as('a_entry').upload(scansOf(A, aPatient), withExif);
    expect(res.statusCode).toBe(201);
    const image = await as('a_entry').get(imageUrl(A, res.json().id));
    expect(image.rawPayload.includes(Buffer.from('Dummy Person'))).toBe(false);
    expect((await sharp(image.rawPayload).metadata()).exif).toBeUndefined();
  });

  it.each([['png', 'image/png'], ['webp', 'image/webp']] as const)('accepts %s', async (format, type) => {
    const res = await as('a_entry').upload(scansOf(A, aPatient), await dummyPage(format), type);
    expect(res.statusCode).toBe(201);
    expect(res.json().contentType).toBe(type);
  });

  it.each([
    ['a text file called a JPEG', Buffer.from('this is not an image, just text pretending'), 'image/jpeg'],
    ['a PDF', Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\n'), 'application/octet-stream'],
    ['an empty file', Buffer.alloc(0), 'image/jpeg'],
  ])('refuses %s', async (_name, body, type) => {
    const res = await as('a_entry').upload(scansOf(A, aPatient), body, type);
    expect([400, 415]).toContain(res.statusCode);
  });

  it('refuses other kinds of upload, and files over 15 MB', async () => {
    expect((await as('a_entry').upload(scansOf(A, aPatient), Buffer.from('x'), 'text/plain')).statusCode).toBe(415);
    const big = await as('a_entry').upload(scansOf(A, aPatient), Buffer.alloc(16 * 1024 * 1024, 1), 'image/jpeg');
    expect(big.statusCode).toBe(413);
  });

  it('refuses the same image twice for one patient', async () => {
    const page = await dummyPage();
    expect((await as('a_entry').upload(`${scansOf(A, aPatient)}?pageNumber=9`, page)).statusCode).toBe(201);
    const again = await as('a_entry').upload(scansOf(A, aPatient), page);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('This image was already uploaded for this patient (page 9).');
  });

  it('has no way to delete a page', async () => {
    const scan = await upload();
    const res = await t.app.inject({ method: 'DELETE', url: scanUrl(A, scan.id), headers: bearer(tokens.get('a_admin')!) });
    expect(res.statusCode).toBe(404);
  });
});

describe('viewing', () => {
  it('serves the image only through the API, never cached', async () => {
    const scan = await upload();
    const res = await as('a_entry').get(imageUrl(A, scan.id));
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['cache-control']).toBe('no-store, private');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('opens identity pages only for practitioners and admins', async () => {
    const scan = await upload('a_entry', A, aPatient, '?pageNumber=1&identityPage=true');
    const entry = await as('a_entry').get(imageUrl(A, scan.id));
    expect(entry.statusCode).toBe(403);
    expect(entry.json().error).toBe('Identity pages can be opened by practitioners and admins only.');
    expect((await as('a_pract').get(imageUrl(A, scan.id))).statusCode).toBe(200);
    expect((await as('a_admin').get(imageUrl(A, scan.id))).statusCode).toBe(200);
    // Data entry still sees that the page exists, so they know page 1 was scanned.
    const listed = (await as('a_entry').get(scansOf(A, aPatient))).json().scans.find((s: { id: string }) => s.id === scan.id);
    expect(listed).toMatchObject({ isIdentityPage: true, pageNumber: 1 });
  });

  it('refuses anyone who asks the storage directly, without the API', async () => {
    const scan = await upload();
    const { endpoint, bucket, region } = storageForTests.settings;
    const anonymous = await fetch(`${endpoint}/${bucket}/${keyOf(A, aPatient, scan.id)}`);
    expect(anonymous.status).toBe(403);
    const wrongKeys = new S3Client({ region, endpoint, forcePathStyle: true, credentials: { accessKeyId: 'guessed', secretAccessKey: 'guessed-secret' } });
    await expect(wrongKeys.send(new GetObjectCommand({ Bucket: bucket, Key: keyOf(A, aPatient, scan.id) }))).rejects.toThrow();
  });
});

describe('correcting pages', () => {
  it('lets anyone fix rotation and page number', async () => {
    const scan = await upload();
    const res = await as('a_entry').patch(scanUrl(A, scan.id), { rotation: 90, pageNumber: 12 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ rotation: 90, pageNumber: 12 });
    expect((await as('a_entry').patch(scanUrl(A, scan.id), { rotation: 45 })).statusCode).toBe(400);
  });

  it('lets data entry mark an identity page or withdraw a page, but not undo either', async () => {
    const scan = await upload();
    expect((await as('a_entry').patch(scanUrl(A, scan.id), { isIdentityPage: true })).statusCode).toBe(200);
    const unmark = await as('a_entry').patch(scanUrl(A, scan.id), { isIdentityPage: false });
    expect(unmark.statusCode).toBe(403);
    expect((await as('a_pract').patch(scanUrl(A, scan.id), { isIdentityPage: false })).statusCode).toBe(200);

    expect((await as('a_entry').patch(scanUrl(A, scan.id), { status: 'withdrawn' })).json().status).toBe('withdrawn');
    expect((await as('a_entry').patch(scanUrl(A, scan.id), { status: 'active' })).statusCode).toBe(403);
    expect((await as('a_admin').patch(scanUrl(A, scan.id), { status: 'active' })).json().status).toBe('active');
  });

  it('hides withdrawn pages from the list unless asked', async () => {
    const scan = await upload();
    await as('a_entry').patch(scanUrl(A, scan.id), { status: 'withdrawn' });
    const ids = (s: { id: string }[]) => s.map((x) => x.id);
    expect(ids((await as('a_entry').get(scansOf(A, aPatient))).json().scans)).not.toContain(scan.id);
    expect(ids((await as('a_entry').get(`${scansOf(A, aPatient)}?includeWithdrawn=true`)).json().scans)).toContain(scan.id);
  });
});

describe('linking pages to visits', () => {
  const visitBody = (scanIds: string[], visitDate = '2021-04-04') =>
    ({ visitDate, visitType: 'follow_up', entryMode: 'historical', schemaVersion: '2.0', data: {}, scanIds });

  it("links the patient's pages to a visit, and shows the link on both", async () => {
    const s1 = await upload();
    const s2 = await upload();
    const res = await as('a_entry').post(`/api/practices/${A}/patients/${aPatient}/visits`, visitBody([s1.id, s2.id]));
    expect(res.statusCode).toBe(201);
    const visit = res.json().visit;
    expect(visit.scanIds).toEqual([s1.id, s2.id]);
    const listed = (await as('a_entry').get(scansOf(A, aPatient))).json().scans.find((s: { id: string }) => s.id === s1.id);
    expect(listed.visitIds).toEqual([visit.id]);
    const tl = (await as('a_entry').get(`/api/practices/${A}/patients/${aPatient}/timeline`)).json();
    expect(tl.visits.find((v: { id: string }) => v.id === visit.id).scanCount).toBe(2);
  });

  it("refuses another patient's or another practice's pages", async () => {
    const other = await addPatient('a_entry', A, 'S002');
    const theirs = await upload('a_entry', A, other);
    for (const ids of [[theirs.id], [bScan]]) {
      const res = await as('a_entry').post(`/api/practices/${A}/patients/${aPatient}/visits`, visitBody(ids));
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("Only this patient's own pages can be linked to the visit");
    }
  });

  it('sends a verified visit back to draft when its pages change', async () => {
    const s1 = await upload();
    const s2 = await upload();
    const v = (await as('a_entry').post(`/api/practices/${A}/patients/${aPatient}/visits`, visitBody([s1.id], '2021-05-05'))).json().visit;
    const ver = (await as('a_pract').post(`/api/practices/${A}/visits/${v.id}/verify`, { version: v.version })).json();
    expect((await as('a_entry').patch(`/api/practices/${A}/visits/${v.id}`, { version: ver.version, scanIds: [s1.id, s2.id] })).statusCode).toBe(403);
    const res = await as('a_pract').patch(`/api/practices/${A}/visits/${v.id}`, { version: ver.version, scanIds: [s1.id, s2.id] });
    expect(res.json().visit).toMatchObject({ status: 'draft', scanIds: [s1.id, s2.id] });
    expect(res.json().warnings[0]).toBe('This visit went back to draft and needs verifying again.');
  });
});

describe('practice A cannot reach practice B files', () => {
  it("cannot open, list or change B's pages, through either address", async () => {
    for (const org of [A, B]) {
      expect((await as('a_pract').get(imageUrl(org, bScan))).statusCode, `image via ${org}`).toBe(404);
      expect((await as('a_admin').patch(scanUrl(org, bScan), { status: 'withdrawn' })).statusCode).toBe(404);
      expect((await as('a_pract').get(scansOf(org, bPatient))).statusCode).toBe(404);
    }
    const stillB = (await as('b_pract').get(scansOf(B, bPatient))).json().scans.find((s: { id: string }) => s.id === bScan);
    expect(stillB.status).toBe('active');
  });

  it("cannot upload into B's patient, through either address", async () => {
    const before = (await as('b_pract').get(scansOf(B, bPatient))).json().scans.length;
    for (const org of [A, B]) {
      expect((await as('a_entry').upload(scansOf(org, bPatient), await dummyPage())).statusCode).toBe(404);
    }
    expect((await as('b_pract').get(scansOf(B, bPatient))).json().scans.length).toBe(before);
  });

  it('gives a signed-in user with no practice nothing', async () => {
    expect((await as('nobody').get(imageUrl(A, bScan))).statusCode).toBe(404);
  });
});
