// Self-registration is closed: every account is made by an administrator.
import { expectStatus, type Method, type Reply } from '../../support/api';
import { strongPassword, unique } from '../../support/data';
import { query, userByUsername } from '../../support/db';
import { expect, regression, test } from '../../support/fixtures';
import { mailTo, waitForMail } from '../../support/mailbox';

const id = (n: number) => `TC-REG-${String(n).padStart(2, '0')}`;

function applicant() {
  const username = unique('self');
  return { username, email: `${username}@e2e.test`, password: strongPassword() };
}

function expectClosed(reply: Reply) {
  expectStatus(reply, 403);
  expect(reply.body.message).toContain('Registration is closed');
}

const usersLike = (stem: string) => query(
  `SELECT 1 FROM users WHERE username ILIKE :'s' OR email ILIKE :'s'`, { s: `%${stem}%` });

test.describe('Signing yourself up', () => {
  test(`${id(1)} a complete, valid sign-up is refused and says why`, async ({ api }) => {
    const account = applicant();

    expectClosed(await api.post('/auth/register', { data: { ...account, fullName: 'Walk In' } }));

    expect(userByUsername(account.username)).toBeUndefined();
    expect(usersLike(account.username)).toEqual([]);
  });

  test(`${id(2)} the refusal opens no session`, async ({ api }) => {
    const account = applicant();
    const reply = await api.post('/auth/register', { data: account });

    expect(reply.headers['set-cookie']).toBeUndefined();
    expect(reply.text).not.toMatch(/accessToken|refreshToken|eyJ[\w-]+\./);
    expectStatus(await api.post('/auth/refresh', { data: {} }), 401);
    expectStatus(await api.login(account.username, account.password), 401);
    expectStatus(await api.login(account.email, account.password), 401);
  });

  test(`${id(3)} nothing is created for the attempt anywhere`, async ({ api }) => {
    const count = () => query<{ users: number; scores: number; tokens: number }>(
      `SELECT (SELECT count(*) FROM users) AS users,
              (SELECT count(*) FROM unified_scores) AS scores,
              (SELECT count(*) FROM refresh_tokens r JOIN users u USING (user_id)
                WHERE u.username LIKE 'self\\_%') AS tokens`)[0];

    const account = applicant();
    expectClosed(await api.post('/auth/register', { data: account }));

    expect(count().tokens).toBe(0);
    expect(usersLike(account.username)).toEqual([]);
    expect(mailTo(account.email)).toEqual([]);
  });

  test(`${id(4)} each blocked attempt is audited without its password`, async ({ api }) => {
    const account = applicant();
    await api.post('/auth/register', { data: account });

    const entries = () => query<{ user_id: number | null; row: string }>(
      `SELECT user_id, row_to_json(a)::text AS row FROM audit_log a
        WHERE action = 'REGISTER_BLOCKED' AND entity_id = :'e'`, { e: account.email });
    await expect.poll(() => entries().length).toBe(1);
    expect(entries()[0].user_id).toBeNull();
    expect(entries()[0].row).not.toContain(account.password);
  });

  for (const [n, what, change] of [
    [5, 'claiming to be a super admin', { role: 'SUPER_ADMIN' }],
    [6, 'claiming to be an admin', { role: 'ADMIN' }],
    [7, 'claiming to be verified and active', { isVerified: true, isActive: true }],
    [8, 'choosing its own id', { userId: 1 }],
    [9, 'asking for registration to be on', { registrationEnabled: true }],
  ] as const) {
    test(`${id(n)} a sign-up ${what} is refused`, async ({ api }) => {
      const account = applicant();

      expectClosed(await api.post('/auth/register', {
        data: { ...account, ...change }, params: { registrationEnabled: 'true' },
        headers: { 'X-Registration-Enabled': 'true' },
      }));

      expect(usersLike(account.username)).toEqual([]);
    });
  }

  test(`${id(10)} a taken name gets the same answer as a free one`, async ({ api, make }) => {
    const owner = await make.user();
    const before = userByUsername(owner.username);

    const free = await api.post('/auth/register', { data: applicant() });
    for (const data of [
      { ...applicant(), username: owner.username },
      { ...applicant(), email: owner.email },
      { ...applicant(), username: owner.username.toUpperCase() },
      { ...applicant(), email: owner.email.toUpperCase() },
    ]) {
      const taken = await api.post('/auth/register', { data });
      expectClosed(taken);
      expect(taken.body.message).toBe(free.body.message);
    }

    expect(userByUsername(owner.username)).toEqual(before);
    expect(usersLike(owner.username)).toHaveLength(1);
  });

  test(`${id(11)} an attempt on a name does not stop its owner signing in`,
    regression('BUG-001'), async ({ api, make }) => {
      const owner = await make.user();
      for (const data of [
        { ...applicant(), username: owner.username.toUpperCase() },
        { ...applicant(), email: owner.email.toUpperCase() },
      ]) await api.post('/auth/register', { data });

      expectStatus(await api.login(owner.username, owner.password), 200);
      expectStatus(await api.login(owner.email, owner.password), 200);
    });

  for (const [n, what, data] of [
    [12, 'an empty body', {}],
    [13, 'only a username', { username: 'walk_in_only' }],
    [14, 'a weak password', { ...applicant(), password: 'aaa' }],
    [15, 'a script as the username', { ...applicant(), username: '<script>' }],
    [16, 'an invalid address', { ...applicant(), email: 'nobody' }],
    [17, 'a NUL character', { ...applicant(), fullName: 'a\u0000b' }],
  ] as const) {
    test(`${id(n)} a sign-up with ${what} is refused without an internal error`, async ({ api }) => {
      const before = query<{ n: number }>(`SELECT count(*) AS n FROM users
        WHERE username IN ('walk_in_only', '<script>') OR email = 'nobody'`)[0].n;

      const reply = await api.post('/auth/register', { data });

      expectStatus(reply, 400, 403);
      expect(query<{ n: number }>(`SELECT count(*) AS n FROM users
        WHERE username IN ('walk_in_only', '<script>') OR email = 'nobody'`)[0].n).toBe(before);
    });
  }

  test(`${id(18)} eight sign-ups at once all fail`, async ({ api }) => {
    const account = applicant();

    const replies = await Promise.all(Array.from({ length: 8 },
      () => api.post('/auth/register', { data: account })));

    expect(replies.map(r => r.status)).toEqual(Array(8).fill(403));
    expect(usersLike(account.username)).toEqual([]);
  });

  const SPELLINGS = [
    '/api/v1/auth/register/', '/api/v1/auth/regist%65r', '/api/v1//auth/register',
    '/api/v1/auth/register;x=1', '/api/v1/auth/REGISTER', '/api/auth/register',
    '/api/v2/auth/register', '/api/v1/auth/register.json', '/api/v1/auth/./register',
  ];
  SPELLINGS.forEach((path, i) => {
    test(`${id(20 + i)} the address ${path} creates no account either`, async ({ api }) => {
      const account = applicant();

      const reply = await api.post(path, { data: account });

      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(reply.status).toBeLessThan(500);
      expect(usersLike(account.username)).toEqual([]);
    });
  });

  (['GET', 'PUT', 'PATCH', 'DELETE'] as Method[]).forEach((method, i) => {
    test(`${id(30 + i)} ${method} on the sign-up address creates no account`, async ({ api }) => {
      const account = applicant();

      const reply = await api.call(method, '/auth/register', {
        data: method === 'GET' ? undefined : account,
        headers: { 'X-HTTP-Method-Override': 'POST' },
      });

      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(reply.status).toBeLessThan(500);
      expect(usersLike(account.username)).toEqual([]);
    });
  });

  for (const [n, role] of [[40, 'USER'], [41, 'ADMIN']] as const) {
    test(`${id(n)} the sign-up route is closed to a signed-in ${role} too`, async ({ api, make }) => {
      const caller = await make.signedIn(role);
      const account = applicant();

      expectClosed(await api.post('/auth/register', { token: caller.token, data: account }));

      expect(usersLike(account.username)).toEqual([]);
    });
  }

  test(`${id(42)} the sign-up route is closed even to the super admin`, async ({ api, superAdmin }) => {
    const account = applicant();
    expectClosed(await api.post('/auth/register', { token: superAdmin.token, data: account }));
    expect(usersLike(account.username)).toEqual([]);
  });

  test(`${id(43)} asking for a reset link creates no account`, async ({ api }) => {
    const account = applicant();

    expectStatus(await api.post('/auth/forgot-password', { data: { email: account.email } }), 200);

    expect(usersLike(account.username)).toEqual([]);
    expect(mailTo(account.email)).toEqual([]);
  });
});

test.describe('The ways an account is made', () => {
  test(`${id(50)} nobody signed out can use the admin routes that make accounts`, async ({ api }) => {
    const account = applicant();
    for (const [path, data] of [
      ['/admin/users', account],
      ['/admin/groups/1/members/import', { text: `username,email\n${account.username},${account.email}`, dryRun: false }],
      ['/admin/classrooms/1/tas', { email: account.email, username: account.username }],
    ] as const) {
      expectStatus(await api.post(path, { data }), 401);
    }
    expect(usersLike(account.username)).toEqual([]);
  });

  test(`${id(51)} an ordinary user cannot use them either`, async ({ api, make }) => {
    const user = await make.signedIn();
    const room = await make.classroom();
    const team = await make.team(room.classroomId);
    const account = applicant();
    for (const [path, data] of [
      ['/admin/users', account],
      [`/admin/groups/${team.groupId}/members/import`, { text: `username,email\n${account.username},${account.email}`, dryRun: false }],
      [`/admin/classrooms/${room.classroomId}/tas`, { email: account.email, username: account.username }],
    ] as const) {
      expectStatus(await api.post(path, { token: user.token, data }), 403);
    }
    expect(usersLike(account.username)).toEqual([]);
  });

  test(`${id(52)} an account an admin creates can sign in at once`, async ({ api, make }) => {
    const admin = await make.signedIn('ADMIN');
    const account = applicant();

    const created = await api.post('/admin/users', { token: admin.token, data: account });

    expectStatus(created, 201);
    expect(created.text).not.toContain(account.password);
    expect(userByUsername(account.username)!.password_hash).toMatch(/^\$argon2id\$/);
    expectStatus(await api.login(account.username, account.password), 200);
    // Nothing mails the first password by itself.
    expect(mailTo(account.email)).toEqual([]);
  });

  test(`${id(53)} a roster import creates accounts whose issued passwords work`, async ({ api, make }) => {
    const team = await make.team((await make.classroom()).classroomId);
    const account = applicant();

    const reply = await api.post(`/admin/groups/${team.groupId}/members/import`, {
      token: make.superToken,
      data: { text: `username,email\n${account.username},${account.email}`, dryRun: false },
    });

    expectStatus(reply, 200);
    const issued = reply.body.data.rows.find((r: any) => r.username === account.username).generatedPassword;
    expectStatus(await api.login(account.username, issued), 200);
    expect(mailTo(account.email)).toEqual([]);
  });

  test(`${id(54)} adding an unknown teaching assistant creates their account`, async ({ api, make }) => {
    const room = await make.classroom();
    const account = applicant();

    const reply = await api.post(`/admin/classrooms/${room.classroomId}/tas`, {
      token: make.superToken, data: { email: account.email, username: account.username },
    });

    expectStatus(reply, 200);
    expect(reply.body.data.created).toBe(true);
    expect(userByUsername(account.username)!.role).toBe('USER');
    expectStatus(await api.login(account.username, reply.body.data.password), 200);
  });

  test(`${id(55)} the new owner sets their own password`, async ({ api, make }) => {
    const user = await make.signedIn();
    const own = strongPassword();

    expectStatus(await api.post('/auth/change-password', {
      token: user.token, data: { currentPassword: user.password, newPassword: own },
    }), 200);

    expectStatus(await api.login(user.username, own), 200);
    expect((await waitForMail(user.email)).to).toEqual([user.email]);
  });
});
