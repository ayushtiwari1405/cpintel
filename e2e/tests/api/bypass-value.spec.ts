// Bypass level 1 (value): send what the forms block; expect a 4xx.
import { expectStatus, type Api, type Reply } from '../../support/api';
import { minutesFromNow, strongPassword, unique } from '../../support/data';
import { query, userByUsername } from '../../support/db';
import { regression, expect, test } from '../../support/fixtures';
import { waitForResetToken } from '../../support/mailbox';

let counter = 0;
const id = () => `TC-BPV-${String(++counter).padStart(2, '0')}`;

// Neither accepted nor a server error.
function expectRefused(reply: Reply) {
  expect(reply.status, `expected a 4xx refusal, got ${reply.status}: ${reply.text.slice(0, 300)}`)
    .toBeGreaterThanOrEqual(400);
  expect(reply.status, `server error instead of a refusal: ${reply.text.slice(0, 300)}`)
    .toBeLessThan(500);
}

const base = () => {
  const username = unique('bp');
  return { username, email: `${username}@e2e.test`, password: strongPassword() };
};

type Case = { name: string; change: Record<string, unknown>; bugId?: string };

// Invalid account fields.
const ACCOUNT_CASES: Case[] = [
  { name: 'no username', change: { username: undefined } },
  { name: 'a blank username', change: { username: '   ' } },
  { name: 'a 2 character username', change: { username: 'ab' } },
  { name: 'a 51 character username', change: { username: 'a'.repeat(51) } },
  { name: 'spaces in the username', change: { username: 'john doe' } },
  { name: 'markup in the username', change: { username: '<script>alert(1)</script>' } },
  { name: 'SQL in the username', change: { username: "x'; DROP TABLE users;--" } },
  { name: 'non-Latin letters in the username', change: { username: 'пользователь' } },
  { name: 'an array as the username', change: { username: ['a', 'b'] } },
  { name: 'no email', change: { email: undefined } },
  { name: 'an email with no @', change: { email: 'not-an-address' } },
  { name: 'an email with two @', change: { email: 'a@@b.com' } },
  { name: 'an email with a space', change: { email: 'a b@e2e.test' } },
  { name: 'no password', change: { password: undefined } },
  { name: 'a blank password', change: { password: '          ' } },
  { name: 'a 101 character full name', change: { fullName: 'n'.repeat(101) } },
];

const WEAK_PASSWORDS: Array<[string, string]> = [
  ['of 9 characters', 'Qz7#abcVm'.slice(0, 9)],
  ['with no upper-case letter', 'qz7#abcdefgh'],
  ['with no lower-case letter', 'QZ7#ABCDEFGH'],
  ['with no digit', 'Qzz#abcdefgh'],
  ['with no symbol', 'Qz7abcdefghi'],
  ['that is a decorated common password', 'P@ssw0rd!2026'],
  ['that is "Welcome" with digits', 'Welcome@12345'],
  ['of 201 characters', `Qz7#${'a'.repeat(197)}`],
];

test.describe('New account fields (the dialog is the only way in)', () => {
  const create = (api: Api, token: string, data: unknown, headers?: Record<string, string>) =>
    api.post('/admin/users', { token, data, headers });

  for (const c of ACCOUNT_CASES) {
    test(`${id()} an account with ${c.name} is refused`, async ({ api, superAdmin }) => {
      const request: Record<string, unknown> = { ...base(), ...c.change };
      expectRefused(await create(api, superAdmin.token, request));
      if (typeof request.email === 'string') {
        expect(query(`SELECT 1 FROM users WHERE email = :'e'`, { e: request.email })).toHaveLength(0);
      }
    });
  }

  test(`${id()} an over-long password is refused for being too long`,
    regression('BUG-015'), async ({ api, superAdmin }) => {
      const reply = await create(api, superAdmin.token,
        { ...base(), password: `Qz7#${'a'.repeat(250)}` });
      expectStatus(reply, 400);
      expect(reply.body.errors.password).toMatch(/at most/i);
    });

  test(`${id()} an address longer than its database column is refused, not a crash`,
    regression('BUG-006'), async ({ api, superAdmin }) => {
      // Valid address longer than the 255 column.
      const label = 'd'.repeat(60);
      const email = `${unique('x').padEnd(64, 'x')}@${[label, label, label, label].join('.')}.test`;
      expectRefused(await create(api, superAdmin.token, { ...base(), email }));
    });

  for (const field of ['username', 'fullName', 'email'] as const) {
    test(`${id()} a NUL character in a new ${field} is refused, not a crash`,
      regression('BUG-005'), async ({ api, superAdmin }) => {
        const request: Record<string, string> = { ...base(), fullName: 'Name' };
        request[field] = field === 'email' ? `a\u0000b${unique()}@e2e.test` : 'Na\u0000me';
        expectRefused(await create(api, superAdmin.token, request));
      });
  }

  test(`${id()} active and verified flags sent by the client are ignored`, async ({ api, superAdmin }) => {
    const request = base();
    const reply = await create(api, superAdmin.token,
      { ...request, isVerified: true, isActive: false, userId: 1, passwordHash: 'x' });
    expectStatus(reply, 201);
    expect(reply.body.data.userId).not.toBe(1);
    expect(userByUsername(request.username)).toMatchObject({ role: 'USER', is_active: true });
  });

  test(`${id()} a form-encoded body is refused`, async ({ api, superAdmin }) => {
    expectRefused(await create(api, superAdmin.token, 'username=abc&password=b',
      { 'Content-Type': 'application/x-www-form-urlencoded' }));
  });
});

test.describe('Sign-in form (both fields "required")', () => {
  const cases: Array<[string, unknown, string?]> = [
    ['both fields empty', { identifier: '', password: '' }],
    ['only spaces', { identifier: '   ', password: '   ' }],
    ['no fields at all', {}],
    ['an object as the identifier', { identifier: { $ne: null }, password: 'x' }],
    ['a 256 character identifier', { identifier: 'a'.repeat(256), password: 'x' }],
    ['an SQL tautology', { identifier: "' OR '1'='1", password: "' OR '1'='1" }],
    ['a NUL character in the identifier', { identifier: 'a\u0000b', password: 'x' }, 'BUG-005'],
  ];
  for (const [what, data, bugId] of cases) {
    test(`${id()} sign-in with ${what} is refused`, bugId ? regression(bugId) : {}, async ({ api }) => {
      expectRefused(await api.post('/auth/login', { data }));
    });
  }

  test(`${id()} a one megabyte password is refused without an internal error`, async ({ api, make }) => {
    const user = await make.user();
    expectRefused(await api.login(user.username, 'a'.repeat(1_000_000)));
    expectStatus(await api.login(user.username, user.password), 200);
  });
});

test.describe('Password forms (the checklist keeps the button disabled)', () => {
  for (const [what, password] of WEAK_PASSWORDS) {
    test(`${id()} changing to a password ${what} is refused`, async ({ api, make }) => {
      const user = await make.signedIn();
      expectRefused(await api.post('/auth/change-password', {
        token: user.token, data: { currentPassword: user.password, newPassword: password },
      }));
      expectStatus(await api.login(user.username, user.password), 200);
    });
  }

  test(`${id()} changing to a password containing the username is refused`, async ({ api, make }) => {
    const user = await make.signedIn();
    expectRefused(await api.post('/auth/change-password', {
      token: user.token, data: { currentPassword: user.password, newPassword: `Qz7#${user.username}` },
    }));
  });

  test(`${id()} changing to an over-long password says it is too long`,
    regression('BUG-015'), async ({ api, make }) => {
      const user = await make.signedIn();
      const reply = await api.post('/auth/change-password', {
        token: user.token,
        data: { currentPassword: user.password, newPassword: `Qz7#${'a'.repeat(250)}` },
      });
      expectStatus(reply, 400);
      expect(reply.body.errors.newPassword).toMatch(/at most/i);
    });

  test(`${id()} changing to the same password is refused`, async ({ api, make }) => {
    const user = await make.signedIn();
    expectRefused(await api.post('/auth/change-password', {
      token: user.token, data: { currentPassword: user.password, newPassword: user.password },
    }));
  });

  test(`${id()} a reset link does not accept a weak password, and survives the attempt`,
    async ({ api, make }) => {
      const user = await make.user();
      await api.post('/auth/forgot-password', { data: { email: user.email } });
      const token = await waitForResetToken(user.email);

      expectRefused(await api.post('/auth/reset-password', {
        data: { token, newPassword: 'aaaaaaaaaa' },
      }));
      expectStatus(await api.post('/auth/reset-password', {
        data: { token, newPassword: strongPassword() },
      }), 200);
    });

  for (const [what, data] of [
    ['no token', { newPassword: 'Qz7#abcdefghVm' }],
    ['a made-up token', { token: 'made-up-token', newPassword: 'Qz7#abcdefghVm' }],
  ] as const) {
    test(`${id()} a reset with ${what} is refused`, async ({ api }) => {
      expectRefused(await api.post('/auth/reset-password', { data }));
    });
  }

  test(`${id()} the forgotten-password form refuses a value that is not an address`, async ({ api }) => {
    expectRefused(await api.post('/auth/forgot-password', { data: { email: 'someone' } }));
  });
});

test.describe('Admin "New account" dialog', () => {
  const cases: Case[] = [
    { name: 'a 2 character username', change: { username: 'ab' } },
    { name: 'a hyphen in the username', change: { username: 'a-b-c' } },
    { name: 'a 7 character password', change: { password: 'Abc1!de' } },
    { name: 'a blank password', change: { password: '        ' } },
    { name: 'no email', change: { email: '' } },
    { name: 'a 101 character full name', change: { fullName: 'n'.repeat(101) } },
    { name: 'a role that is not offered (SUPER_ADMIN)', change: { role: 'SUPER_ADMIN' } },
    { name: 'a role that does not exist', change: { role: 'ROOT' } },
    // The dialog requires name@domain.tld.
    { name: 'an address with no top-level domain', change: { email: '' }, bugId: 'BUG-016' },
  ];
  for (const c of cases) {
    test(`${id()} creating an account with ${c.name} is refused`,
      c.bugId ? regression(c.bugId) : {}, async ({ api, superAdmin }) => {
        const request = { ...base(), role: 'USER', ...c.change };
        if (c.bugId === 'BUG-016') request.email = `${request.username}@localhost`;
        expectRefused(await api.post('/admin/users', { token: superAdmin.token, data: request }));
        expect(userByUsername(String(request.username))).toBeUndefined();
      });
  }

  test(`${id()} a NUL character in a new account's name is refused, not a crash`,
    regression('BUG-005'), async ({ api, superAdmin }) => {
      expectRefused(await api.post('/admin/users', {
        token: superAdmin.token, data: { ...base(), fullName: 'a\u0000b' },
      }));
    });
});

test.describe('Profile form (no limits in the browser at all)', () => {
  const cases: Case[] = [
    { name: 'a 101 character full name', change: { fullName: 'n'.repeat(101) } },
    { name: 'a 101 character country', change: { country: 'n'.repeat(101) } },
    { name: 'a 201 character institution', change: { institution: 'n'.repeat(201) } },
    { name: 'a 501 character avatar address', change: { avatarUrl: `https://a.test/${'x'.repeat(500)}` } },
    { name: 'a javascript: avatar address', change: { avatarUrl: 'javascript:alert(document.cookie)' }, bugId: 'BUG-018' },
    { name: 'a NUL character in the name', change: { fullName: 'a\u0000b' }, bugId: 'BUG-005' },
  ];
  for (const c of cases) {
    test(`${id()} saving a profile with ${c.name} is refused`,
      c.bugId ? regression(c.bugId) : {}, async ({ api, make }) => {
        const user = await make.signedIn();
        expectRefused(await api.put('/users/me', { token: user.token, data: c.change }));
      });
  }
});

test.describe('Classroom and team forms (maxLength and disabled button)', () => {
  const classroomCases: Case[] = [
    { name: 'a blank name', change: { name: '   ' } },
    { name: 'a 121 character name', change: { name: 'n'.repeat(121) } },
    { name: 'a 501 character description', change: { description: 'd'.repeat(501) } },
    { name: 'no judge address', change: { domjudgeUrl: '' } },
    { name: 'a javascript: judge address', change: { domjudgeUrl: 'javascript:alert(1)' } },
    { name: 'a file: judge address', change: { domjudgeUrl: 'file:///etc/passwd' } },
    { name: 'an address with no host', change: { domjudgeUrl: 'http://' } },
    { name: 'a 101 character service account', change: { serviceUsername: 'a'.repeat(101), servicePassword: 'x' } },
  ];
  for (const c of classroomCases) {
    test(`${id()} creating a classroom with ${c.name} is refused`,
      async ({ api, make, superAdmin }) => {
        const request = { name: unique('room'), domjudgeUrl: make.judgeUrl(), ...c.change };
        expectRefused(await api.post('/admin/classrooms', { token: superAdmin.token, data: request }));
        expect(query(`SELECT 1 FROM classrooms WHERE name = :'n'`, { n: String(request.name) }))
          .toHaveLength(0);
      });
  }

  const teamCases: Case[] = [
    { name: 'a blank name', change: { name: '  ' } },
    { name: 'a 121 character name', change: { name: 'n'.repeat(121) } },
    { name: 'a 501 character description', change: { description: 'd'.repeat(501) } },
    { name: 'no classroom', change: { classroomId: null } },
    { name: 'a classroom that does not exist', change: { classroomId: 999999999 } },
    { name: 'a NUL character in the name', change: { name: 'a\u0000b' }, bugId: 'BUG-005' },
  ];
  for (const c of teamCases) {
    test(`${id()} creating a team with ${c.name} is refused`,
      c.bugId ? regression(c.bugId) : {}, async ({ api, make, superAdmin }) => {
        const room = await make.classroom();
        expectRefused(await api.post('/admin/groups', {
          token: superAdmin.token,
          data: { name: unique('team'), classroomId: room.classroomId, ...c.change },
        }));
      });
  }
});

test.describe('Examination form', () => {
  const cases: Case[] = [
    { name: 'a kind that does not exist', change: { kind: 'QUIZ' } },
    { name: 'a platform that does not exist', change: { platform: 'LEETCODE' } },
    { name: 'a blank name', change: { name: ' ' } },
    { name: 'a 201 character name', change: { name: 'n'.repeat(201) } },
    { name: 'a 2001 character description', change: { description: 'd'.repeat(2001) } },
    { name: 'an end before the start', change: { startsAt: minutesFromNow(200), endsAt: minutesFromNow(100) } },
    { name: 'a date that is not a date', change: { startsAt: 'next Tuesday' } },
    { name: 'an away threshold of 0', change: { awayThresholdSeconds: 0 } },
    { name: 'an away threshold over an hour', change: { awayThresholdSeconds: 3601 } },
    { name: 'a problem with no label', change: { problems: [{ label: ' ' }] } },
    { name: 'a 17 character problem label', change: { problems: [{ label: 'L'.repeat(17) }] }, bugId: 'BUG-024' },
    { name: 'a 201 character problem title', change: { problems: [{ label: 'A', title: 't'.repeat(201) }] }, bugId: 'BUG-024' },
    { name: 'a 101 character problem id', change: { problems: [{ label: 'A', externalId: 'x'.repeat(101) }] }, bugId: 'BUG-024' },
    { name: 'two problems with one label', change: { problems: [{ label: 'A' }, { label: 'a' }] } },
    { name: 'negative marks', change: { problems: [{ label: 'A', points: -50 }] }, bugId: 'BUG-019' },
    { name: 'marks too large to store', change: { problems: [{ label: 'A', points: 1e12 }] }, bugId: 'BUG-024' },
  ];
  for (const c of cases) {
    test(`${id()} creating an examination with ${c.name} is refused`,
      c.bugId ? regression(c.bugId) : {}, async ({ api, make, superAdmin }) => {
        const room = await make.classroom();
        expectRefused(await api.post('/admin/events', {
          token: superAdmin.token, data: make.eventRequest(room.classroomId, c.change),
        }));
        expect(query(`SELECT 1 FROM group_contests WHERE classroom_id = :'c'`,
          { c: room.classroomId })).toHaveLength(0);
      });
  }
});

test.describe('Examination client reports (sent by the app, never typed)', () => {
  const event = () => ({ eventId: unique('ev'), type: 'FOCUS_LOST' });
  const cases: Array<[string, Record<string, unknown>, string?]> = [
    ['no event type', { type: undefined }],
    ['no event id', { eventId: undefined }, 'BUG-024'],
    ['a 65 character event id', { eventId: 'e'.repeat(65) }, 'BUG-024'],
    ['a 41 character event type', { type: 'T'.repeat(41) }],
    ['a 501 character detail', { detail: 'd'.repeat(501) }, 'BUG-024'],
  ];
  for (const [what, change, bugId] of cases) {
    test(`${id()} a report with ${what} is refused or ignored without a server error`,
      bugId ? regression(bugId) : {}, async ({ api, make }) => {
        const exam = await make.examWithCandidate({
          startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60),
        });
        const login = await api.login(exam.student.username, exam.passcode);
        expectStatus(login, 200);

        const reply = await api.post(`/exams/${exam.eventId}/events`, {
          token: login.body.data.accessToken, data: { events: [{ ...event(), ...change }] },
        });

        expect(reply.status, reply.text).toBeLessThan(500);
        // Ignoring is fine; storing is not.
        if (reply.status === 200) expect(reply.body.data.stored).toBe(0);
      });
  }
});

test.describe('Identifiers and query parameters', () => {
  for (const [what, path] of [
    ['a word as a user id', '/admin/users/abc'],
    ['an id too large for a number', '/admin/users/99999999999999999999'],
    ['a word as the page size', '/admin/users?size=lots'],
    ['a word as the page number', '/admin/users?page=first'],
  ] as const) {
    test(`${id()} ${what} is refused`, async ({ api, superAdmin }) => {
      expectRefused(await api.get(path, { token: superAdmin.token }));
    });
  }

  for (const [what, params, size] of [
    ['a negative page and size', { page: -5, size: -5 }, 1],
    ['a page size of a million', { page: 0, size: 1_000_000 }, 100],
  ] as const) {
    test(`${id()} ${what} is clamped to a safe value`, async ({ api, superAdmin }) => {
      const reply = await api.get('/admin/users', { token: superAdmin.token, params });
      expectStatus(reply, 200);
      expect(reply.body.data.page).toBe(0);
      expect(reply.body.data.size).toBe(size);
    });
  }

  test(`${id()} an underscore in the user search matches only an underscore`,
    regression('BUG-017'), async ({ api, superAdmin }) => {
      const stem = unique('w').replace('_', '');
      for (const username of [`${stem}_x`, `${stem}9x`]) {
        expectStatus(await api.post('/admin/users', {
          token: superAdmin.token,
          data: { username, email: `${username}@e2e.test`, password: strongPassword() },
        }), 201);
      }
      const reply = await api.get('/admin/users', {
        token: superAdmin.token, params: { query: `${stem}_x` },
      });
      expect(reply.body.data.users.map((u: any) => u.username)).toEqual([`${stem}_x`]);
    });

  test(`${id()} a percent sign in the user search is not a wildcard`,
    regression('BUG-017'), async ({ api, superAdmin, make }) => {
      await make.user();
      const reply = await api.get('/admin/users', { token: superAdmin.token, params: { query: '%' } });
      // No test data contains a percent sign.
      expect(reply.body.data.total).toBe(0);
    });

  test(`${id()} SQL in the user search is treated as text`, async ({ api, superAdmin }) => {
    const reply = await api.get('/admin/users', {
      token: superAdmin.token, params: { query: "'; DELETE FROM users; --" },
    });
    expectStatus(reply, 200);
    expect(reply.body.data.total).toBe(0);
  });

});
