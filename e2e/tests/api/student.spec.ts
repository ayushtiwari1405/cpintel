// What an ordinary account can do outside examinations.
import { expectStatus } from '../../support/api';
import { unique } from '../../support/data';
import { query, userByUsername } from '../../support/db';
import { expect, test } from '../../support/fixtures';

const id = (n: number) => `TC-STU-${String(n).padStart(2, '0')}`;

// A new account has no history; each page must still answer.
const PAGES = [
  '/users/me', '/users/dashboard', '/analytics/overview', '/analytics/topics', '/analytics/contests',
  '/analytics/nodes', '/analytics/trends', '/analytics/skill-basis', '/roadmaps/current', '/roadmaps/next',
  '/roadmaps/gauntlet', '/recommendations/daily', '/recommendations/weekly', '/recommendations/contest-prep',
  '/recommendations/revision', '/integrations', '/files', '/exams', '/groups', '/groups/contests',
  '/groups/contests/active?platform=CODEFORCES&externalId=1', '/classrooms/mine', '/labs/mine', '/submissions/recent', '/evaluation/exams',
  '/question-bank/classrooms', '/run/status', '/run/languages', '/practice/languages', '/practice/cf-session',
];

PAGES.forEach((path, i) => {
  test(`${id(i + 1)} a new account can open ${path}`, async ({ api, make }) => {
    const user = await make.signedIn();

    const reply = await api.get(path, { token: user.token });

    expectStatus(reply, 200);
    expect(reply.text).not.toMatch(/argon2|passwordHash/i);
  });
});

test(`${id(38)} an account with no judge login is told to ask for one`, async ({ api, make }) => {
  const user = await make.signedIn();

  const reply = await api.get('/domjudge/contests', { token: user.token });

  expectStatus(reply, 403);
  expect(reply.body.message).toContain('No DOMjudge account');
});

test(`${id(39)} a classroom's judge login is not shown to an outsider`, async ({ api, make }) => {
  const user = await make.signedIn();
  const room = await make.classroom();

  const reply = await api.get('/domjudge/account', { token: user.token, params: { classroomId: room.classroomId } });

  if (reply.status === 200) expect(reply.body.data.linked).toBe(false);
  else expectStatus(reply, 403, 404);
});

test(`${id(40)} the server never runs code outside an examination`, async ({ api, make }) => {
  const user = await make.signedIn();

  const reply = await api.post('/run', {
    token: user.token, data: { language: 'python3', source: 'print(1)', tests: [{ input: '', expected: '1' }] },
  });

  expect(reply.status, reply.text).toBeGreaterThanOrEqual(400);
  expect(reply.status, reply.text).toBeLessThan(500);
});

test(`${id(41)} the runner reports that it is off`, async ({ api, make }) => {
  const user = await make.signedIn();

  expect((await api.get('/run/status', { token: user.token })).body.data.enabled).toBe(false);
});

test(`${id(42)} linking and removing a Codeforces handle`, async ({ api, make }) => {
  const user = await make.signedIn();
  const handle = unique('cf');

  expectStatus(await api.post('/integrations/codeforces/link', { token: user.token, data: { handle } }), 200, 201);
  expect((await api.get('/integrations', { token: user.token })).text).toContain(handle);
  expectStatus(await api.delete('/integrations/codeforces', { token: user.token }), 200);
  expect((await api.get('/integrations', { token: user.token })).text).not.toContain(handle);
});

for (const [n, what, handle] of [
  [43, 'a handle Codeforces does not know', 'nobody-at-all'],
  [44, 'a blank handle', ' '],
  [45, 'a one character handle', 'a'],
  [46, 'a 101 character handle', 'h'.repeat(101)],
  [47, 'a path in the handle', '../../user.info'],
  [48, 'a second parameter in the handle', 'cf_x&gym=true'],
] as const) {
  test(`${id(n)} linking ${what} is refused`, async ({ api, make }) => {
    const user = await make.signedIn();

    const reply = await api.post('/integrations/codeforces/link', { token: user.token, data: { handle } });

    expect(reply.status, reply.text).toBeGreaterThanOrEqual(400);
    expect(reply.status, reply.text).toBeLessThan(500);
    expect(query(`SELECT 1 FROM platform_accounts WHERE user_id = :'u'`, { u: user.userId })).toEqual([]);
  });
}

test(`${id(49)} syncing is rate limited per person`, async ({ api, make }) => {
  const user = await make.signedIn();
  const other = await make.signedIn();
  const statuses = [];
  // Limit: 5 per 5 minutes.
  for (let i = 0; i < 6; i++) {
    statuses.push((await api.post('/integrations/codeforces/sync', { token: user.token })).status);
  }

  expect(statuses.slice(0, 5)).not.toContain(429);
  expect(statuses[5]).toBe(429);
  expect((await api.post('/integrations/codeforces/sync', { token: other.token })).status).not.toBe(429);
});

test(`${id(50)} rebuilding analytics is rate limited per person`, async ({ api, make }) => {
  const user = await make.signedIn();
  const statuses = [];
  // Limit: 10 per 5 minutes.
  for (let i = 0; i < 11; i++) {
    statuses.push((await api.post('/analytics/refresh', { token: user.token })).status);
  }

  expect(statuses.slice(0, 10)).not.toContain(429);
  expect(statuses[10]).toBe(429);
});

test(`${id(51)} a trailing slash does not get round that limit`, async ({ api, make }) => {
  const user = await make.signedIn();
  for (let i = 0; i < 10; i++) await api.post('/analytics/refresh', { token: user.token });

  for (const path of ['/analytics/refresh/', '/analytics/refres%68']) {
    expect((await api.post(path, { token: user.token })).status).toBeGreaterThanOrEqual(400);
  }
});

test(`${id(52)} regenerating the roadmap keeps one set of skills`, async ({ api, make }) => {
  const user = await make.signedIn();
  await api.get('/roadmaps/current', { token: user.token });
  const count = () => query(`SELECT 1 FROM roadmap_nodes WHERE user_id = :'u'`, { u: user.userId }).length;
  const before = count();

  expectStatus(await api.post('/roadmaps/regenerate', { token: user.token }), 200);

  expect(before).toBeGreaterThan(0);
  expect(count()).toBe(before);
});

test(`${id(53)} a profile is saved and each field cleared`, async ({ api, make }) => {
  const user = await make.signedIn();
  const filled = { fullName: 'Asha Rao', country: 'India', institution: 'IIIT-B', avatarUrl: 'https://e2e.test/a.png' };

  expectStatus(await api.put('/users/me', { token: user.token, data: filled }), 200);
  expect((await api.get('/users/me', { token: user.token })).body.data).toMatchObject(filled);

  expectStatus(await api.put('/users/me', { token: user.token, data: { fullName: '', avatarUrl: '' } }), 200);
  expect((await api.get('/users/me', { token: user.token })).body.data.avatarUrl || '').toBe('');
});

test(`${id(54)} text in other scripts is kept exactly`, async ({ api, make }) => {
  const user = await make.signedIn();
  const fullName = 'आशा राव 😀 "O’Brien" <b>';

  expectStatus(await api.put('/users/me', { token: user.token, data: { fullName } }), 200);

  expect(userByUsername(user.username)!.full_name).toBe(fullName);
});

for (const [n, path] of [[60, '/api/version'], [61, '/api/v1/desktop/release'], [62, '/actuator/health']] as const) {
  test(`${id(n)} ${path} is public and names no internals`, async ({ api }) => {
    const reply = await api.get(path);

    expectStatus(reply, 200);
    expect(reply.text).not.toMatch(/jdbc|password|secret|127\.0\.0\.1/i);
  });
}

for (const [n, name] of [[63, '..%2F..%2Fetc%2Fpasswd'], [64, '%2Fetc%2Fpasswd'], [65, 'no-such-installer.exe']] as const) {
  test(`${id(n)} the download route serves nothing for ${name}`, async ({ api }) => {
    const reply = await api.get(`/api/v1/desktop/download/${name}`);

    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(reply.status).toBeLessThan(500);
    expect(reply.text).not.toContain('root:');
  });
}
