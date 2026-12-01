// Server-side file rules; the test stack allows 5 files.
import { expectStatus, type Api } from '../../support/api';
import { regression, expect, test } from '../../support/fixtures';

const id = (n: number) => `TC-FILE-${String(n).padStart(2, '0')}`;

function upload(api: Api, token: string, name: string, content: Buffer | string = 'int main(){}',
  extra: Record<string, string> = {}, mimeType = 'text/plain') {
  return api.post('/files', {
    token,
    multipart: { file: { name, mimeType, buffer: Buffer.from(content) }, ...extra },
  });
}

const names = async (api: Api, token: string): Promise<string[]> =>
  (await api.get('/files', { token })).body.data.files.map((f: any) => f.name).sort();

test(`${id(1)} upload, open, download, rename and delete`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  const created = await upload(api, token, 'template.cpp', 'int main(){}', { label: 'starter' });
  expectStatus(created, 200);
  const fileId = created.body.data.id;

  expect((await api.get(`/files/${fileId}`, { token })).body.data.text).toBe('int main(){}');
  const download = await api.get(`/files/${fileId}/download`, { token });
  expect(download.text).toBe('int main(){}');
  expect(download.headers['content-disposition']).toContain('attachment');

  const renamed = await api.patch(`/files/${fileId}`, { token, data: { name: 'solve.cpp' } });
  expectStatus(renamed, 200);
  expect(await names(api, token)).toEqual(['solve.cpp']);

  expectStatus(await api.delete(`/files/${fileId}`, { token }), 200);
  expect(await names(api, token)).toEqual([]);
});

for (const [n, name] of [[2, 'run.exe'], [3, 'page.html'], [4, 'vector.svg'], [5, 'noextension'],
  [6, 'double.cpp.exe'], [7, '.cpp']] as const) {
  test(`${id(n)} a file named ${name} is refused`, async ({ api, make }) => {
    const { token } = await make.signedIn();
    expectStatus(await upload(api, token, name), 400);
  });
}

test(`${id(8)} a file cannot be renamed to a refused type`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  const created = await upload(api, token, 'ok.txt');

  expectStatus(await api.patch(`/files/${created.body.data.id}`, {
    token, data: { name: 'evil.html' },
  }), 400);
});

test(`${id(9)} a path in the file name is dropped`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  const created = await upload(api, token, '../../../etc/passwd.txt');
  expectStatus(created, 200);
  expect(created.body.data.name).toBe('passwd.txt');
});

test(`${id(10)} the served type comes from the extension, not from the uploader`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  const created = await upload(api, token, 'notes.txt', '<script>alert(1)</script>', {}, 'text/html');

  const download = await api.get(`/files/${created.body.data.id}/download`, { token });

  expect(download.headers['content-type']).toContain('text/plain');
  expect(download.headers['x-content-type-options']).toBe('nosniff');
});

test(`${id(11)} binary bytes behind a text name are not shown as text`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  const created = await upload(api, token, 'binary.txt', Buffer.from([65, 0, 66]));
  const opened = await api.get(`/files/${created.body.data.id}`, { token });
  expectStatus(opened, 200);
  expect(opened.body.data.text).toBeNull();
});

test(`${id(12)} an empty file is refused`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  expectStatus(await upload(api, token, 'empty.txt', ''), 400);
});

test(`${id(13)} a file over 2 MB is refused`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  expectStatus(await upload(api, token, 'big.txt', Buffer.alloc(2 * 1024 * 1024 + 1, 97)), 413);
});

test(`${id(14)} a file of exactly 2 MB is accepted`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  expectStatus(await upload(api, token, 'edge.txt', Buffer.alloc(2 * 1024 * 1024, 97)), 200);
});

test(`${id(15)} a file far beyond the request limit is refused cleanly`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  expectStatus(await upload(api, token, 'huge.txt', Buffer.alloc(9 * 1024 * 1024, 97)), 413);
});

test(`${id(16)} the same name is refused unless replacement is asked for`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  expectStatus(await upload(api, token, 'a.txt', 'one'), 200);

  expectStatus(await upload(api, token, 'a.txt', 'two'), 409);
  const replaced = await upload(api, token, 'a.txt', 'three', { replace: 'true' });

  expectStatus(replaced, 200);
  expect((await api.get(`/files/${replaced.body.data.id}`, { token })).body.data.text).toBe('three');
  expect(await names(api, token)).toEqual(['a.txt']);
});

test(`${id(17)} the sixth file is refused when the limit is five`, async ({ api, make }) => {
  const { token } = await make.signedIn();
  for (let i = 1; i <= 5; i++) expectStatus(await upload(api, token, `f${i}.txt`), 200);

  expectStatus(await upload(api, token, 'f6.txt'), 413);
});

test(`${id(18)} the file limit holds when uploads arrive at the same moment`,
  regression('BUG-010'), async ({ api, make }) => {
    const { token } = await make.signedIn();

    await Promise.all(Array.from({ length: 20 }, (_, i) => upload(api, token, `p${i}.txt`)));

    expect((await names(api, token)).length).toBeLessThanOrEqual(5);
  });
