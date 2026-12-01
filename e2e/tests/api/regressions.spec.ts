// Edges of the fixes in docs/bug-report.md that the original cases did not reach.
import { expectStatus, refreshCookie } from '../../support/api';
import { minutesFromNow, strongPassword, unique } from '../../support/data';
import { query, userByUsername } from '../../support/db';
import { expect, regression, test } from '../../support/fixtures';

const id = (bug: string, n: number) => `TC-REGR-${bug}-${n}`;
const running = () => ({ startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60) });
const upcoming = () => ({ startsAt: minutesFromNow(600), endsAt: minutesFromNow(690) });
const account = (stem = unique('rg')) => ({ username: stem, email: `${stem}@e2e.test`, password: strongPassword() });

for (const [n, what, change] of [
  [1, 'username', (a: { username: string }) => ({ username: a.username.toUpperCase() })],
  [2, 'address', (a: { email: string }) => ({ email: a.email.toUpperCase() })],
] as const) {
  test(`${id('001', n)} an admin cannot create a case variant of a taken ${what}`,
    regression('BUG-001'), async ({ api, make, superAdmin }) => {
      const owner = await make.user();

      expectStatus(await api.post('/admin/users', {
        token: superAdmin.token, data: { ...account(), ...change(owner) },
      }), 409);
      expectStatus(await api.login(owner.username, owner.password), 200);
    });
}

test(`${id('001', 3)} an account may change the capitals of its own address`,
  regression('BUG-001'), async ({ api, make, superAdmin }) => {
    const user = await make.user();

    expectStatus(await api.put(`/admin/users/${user.userId}`, {
      token: superAdmin.token, data: { email: user.email.toUpperCase() },
    }), 200);
  });

test(`${id('001', 4)} a roster row differing only in capitals links the existing account`,
  regression('BUG-001'), async ({ api, make, superAdmin }) => {
    const team = await make.team((await make.classroom()).classroomId);
    const user = await make.user();

    const reply = await api.post(`/admin/groups/${team.groupId}/members/import`, {
      token: superAdmin.token,
      data: { text: `username,email\n${user.username.toUpperCase()},${user.email.toUpperCase()}`, dryRun: false },
    });

    expect(reply.body.data).toMatchObject({ toCreate: 0, toAdd: 1 });
    expect(query(`SELECT 1 FROM users WHERE lower(username) = :'u'`, { u: user.username })).toHaveLength(1);
  });

test(`${id('001', 5)} the database itself refuses a case variant`, regression('BUG-001'), async ({ make }) => {
  const user = await make.user();
  const indexes = query<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes WHERE tablename = 'users' AND indexdef ILIKE '%lower(%'`);

  expect(user.userId).toBeGreaterThan(0);
  expect(indexes.filter(i => i.indexdef.includes('UNIQUE'))).toHaveLength(2);
});

for (const [n, state] of [[1, 'DRAFT'], [2, 'SCHEDULED']] as const) {
  test(`${id('002', n)} only a running event can be ended (from ${state}, before its start)`,
    regression('BUG-002'), async ({ make }) => {
      const room = await make.classroom();
      const { eventId } = await make.event(room.classroomId, upcoming());
      if (state === 'SCHEDULED') expectStatus(await make.lifecycle(eventId, 'SCHEDULED'), 200);

      expectStatus(await make.lifecycle(eventId, 'ENDED'), 400);

      expect(query(`SELECT 1 FROM group_contests WHERE contest_id = :'e' AND ends_at < starts_at`,
        { e: eventId })).toEqual([]);
    });

  test(`${id('003', n)} an event that has not been sat cannot be archived (${state})`,
    regression('BUG-003'), async ({ make }) => {
      const room = await make.classroom();
      const { eventId } = await make.event(room.classroomId, upcoming());
      if (state === 'SCHEDULED') expectStatus(await make.lifecycle(eventId, 'SCHEDULED'), 200);

      expectStatus(await make.lifecycle(eventId, 'ARCHIVED'), 400);
    });
}

test(`${id('003', 3)} a paper that was sat stays readable once archived`,
  regression('BUG-003'), async ({ api, make }) => {
    const exam = await make.examWithCandidate(running());
    expectStatus(await make.lifecycle(exam.eventId, 'ENDED'), 200);
    expectStatus(await make.lifecycle(exam.eventId, 'ARCHIVED'), 200);

    // The examination lock is re-read every 30 s.
    await expect.poll(async () => (await api.login(exam.student.username, exam.student.password)).status,
      { timeout: 45_000, intervals: [3_000] }).toBe(200);
    const seen = await api.get(`/exams/${exam.eventId}`, { token: await make.token(exam.student) });

    expect(seen.text).toContain('Secret problem title');
  });

for (const [n, what, window] of [[1, 'before the paper', upcoming()], [2, 'after the paper', running()]] as const) {
  test(`${id('004', n)} a student can be removed from the classroom ${what}`,
    regression('BUG-004'), async ({ api, make, superAdmin }) => {
      const exam = await make.examWithCandidate(window);
      if (what === 'after the paper') expectStatus(await make.lifecycle(exam.eventId, 'ENDED'), 200);

      expectStatus(await api.delete(
        `/admin/classrooms/${exam.room.classroomId}/members/${exam.student.userId}`,
        { token: superAdmin.token }), 200);
    });
}

test(`${id('004', 3)} a candidate named directly is protected too`,
  regression('BUG-004'), async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(running(), false);

    expectStatus(await api.delete(
      `/admin/classrooms/${exam.room.classroomId}/members/${exam.student.userId}`,
      { token: superAdmin.token }), 409);
  });

for (const [n, path] of [
  [1, '/admin/users?query=a%00b'], [2, '/admin/users?role=%00'], [3, '/admin/events?kind=%00'],
  [4, '/practice/problems?search=%00'], [5, '/submissions/recent?limit=%00'],
] as const) {
  test(`${id('005', n)} ${path} is refused`, regression('BUG-005'), async ({ api, superAdmin }) => {
    expectStatus(await api.get(path, { token: superAdmin.token }), 400);
  });
}

test(`${id('005', 6)} tabs and new lines are still accepted`, regression('BUG-005'), async ({ api, make }) => {
  const user = await make.signedIn();

  expectStatus(await api.put('/users/me', { token: user.token, data: { institution: 'a\tb\nc' } }), 200);
});

test(`${id('006', 1)} a very long address on the reset form is refused`, regression('BUG-006'), async ({ api }) => {
  const label = 'd'.repeat(60);
  const email = `${'x'.repeat(64)}@${[label, label, label, label].join('.')}.test`;

  expectStatus(await api.post('/auth/forgot-password', { data: { email } }), 400);
});

test(`${id('007', 1)} the loser of a race is not told what the database holds`,
  regression('BUG-007'), async ({ api, superAdmin }) => {
    const data = account();
    const replies = await Promise.all(Array.from({ length: 8 },
      () => api.post('/admin/users', { token: superAdmin.token, data })));

    for (const reply of replies.filter(r => r.status === 409)) {
      expect(reply.text).not.toMatch(/constraint|duplicate key|users_|SQL|e2e\.test/i);
    }
  });

test(`${id('008', 1)} a rename differing only in capitals from another team is refused`,
  regression('BUG-008'), async ({ api, make, superAdmin }) => {
    const room = await make.classroom();
    const first = await make.team(room.classroomId);
    const second = await make.team(room.classroomId);

    expectStatus(await api.put(`/admin/groups/${second.groupId}`, {
      token: superAdmin.token, data: { name: `  ${first.name.toUpperCase()} ` },
    }), 409);
  });

test(`${id('008', 2)} a team may recapitalise its own name`, regression('BUG-008'),
  async ({ api, make, superAdmin }) => {
    const team = await make.team((await make.classroom()).classroomId);

    expectStatus(await api.put(`/admin/groups/${team.groupId}`, {
      token: superAdmin.token, data: { name: team.name.toUpperCase() },
    }), 200);
  });

test(`${id('008', 3)} two classrooms may each have a team of one name`, regression('BUG-008'),
  async ({ api, make, superAdmin }) => {
    const team = await make.team((await make.classroom()).classroomId);
    const other = await make.classroom();

    expectStatus(await api.post('/admin/groups', {
      token: superAdmin.token, data: { name: team.name, classroomId: other.classroomId },
    }), 200);
  });

test(`${id('010', 1)} replacing one file many times at once keeps one copy`,
  regression('BUG-010'), async ({ api, make }) => {
    const user = await make.signedIn();

    await Promise.all(Array.from({ length: 12 }, (_, i) => api.post('/files', {
      token: user.token,
      multipart: { replace: 'true', file: { name: 'same.txt', mimeType: 'text/plain', buffer: Buffer.from(`${i}`) } },
    })));

    expect((await api.get('/files', { token: user.token })).body.data.files).toHaveLength(1);
  });

test(`${id('011', 1)} a wrong current password is a 400 with its own code`,
  regression('BUG-011'), async ({ api, make }) => {
    const user = await make.signedIn();

    const reply = await api.post('/auth/change-password', {
      token: user.token, data: { currentPassword: 'not-it', newPassword: strongPassword() },
    });

    expectStatus(reply, 400);
    expect(reply.body.code).toBe('WRONG_CURRENT_PASSWORD');
    expectStatus(await api.get('/users/me', { token: user.token }), 200);
  });

for (const [n, email] of [[1, 'someone@localhost'], [2, 'a@b'], [3, 'two words@e2e.test']] as const) {
  test(`${id('016', n)} an edit cannot set the address "${email}"`,
    regression('BUG-016'), async ({ api, make, superAdmin }) => {
      const user = await make.user();

      expectStatus(await api.put(`/admin/users/${user.userId}`, { token: superAdmin.token, data: { email } }), 400);
      expect(userByUsername(user.username)!.email).toBe(user.email);
    });
}

test(`${id('017', 1)} a backslash in the search is only a backslash`,
  regression('BUG-017'), async ({ api, superAdmin }) => {
    const reply = await api.get('/admin/users', { token: superAdmin.token, params: { query: '\\' } });

    expectStatus(reply, 200);
    expect(reply.body.data.total).toBe(0);
  });

for (const [n, avatarUrl] of [
  [1, 'data:text/html,<script>alert(1)</script>'], [2, 'file:///etc/passwd'], [3, '//evil.example/a.png'],
  [4, ' javascript:alert(1)'], [5, 'JAVASCRIPT:alert(1)'], [6, 'https://a.test/x y'],
] as const) {
  test(`${id('018', n)} the avatar address ${JSON.stringify(avatarUrl)} is refused`,
    regression('BUG-018'), async ({ api, make }) => {
      const user = await make.signedIn();

      expectStatus(await api.put('/users/me', { token: user.token, data: { avatarUrl } }), 400);
    });
}

for (const [n, points, status] of [[1, -0.01, 400], [2, 0, 200], [3, 100_000, 200], [4, 100_000.01, 400]] as const) {
  test(`${id('019', n)} a problem worth ${points} marks answers ${status}`,
    regression('BUG-019'), async ({ api, make, superAdmin }) => {
      const { eventId } = await make.event((await make.classroom()).classroomId);

      expectStatus(await api.put(`/admin/events/${eventId}/problems`, {
        token: superAdmin.token, data: { problems: [{ label: 'A', points }] },
      }), status);
    });
}

test(`${id('021', 1)} only the right password learns that an account is off`,
  regression('BUG-021'), async ({ api, make, superAdmin }) => {
    const user = await make.user();
    await api.put(`/admin/users/${user.userId}/active`, { token: superAdmin.token, data: { active: false } });

    const right = await api.login(user.username, user.password);

    expectStatus(right, 403);
    expect(right.headers['set-cookie']).toBeUndefined();
  });

for (const [n, list] of [[1, [null]], [2, [{ label: 'A' }, null]]] as const) {
  test(`${id('024', n)} a null in the problem list is refused (${list.length} items)`,
    regression('BUG-024'), async ({ api, make, superAdmin }) => {
      const { eventId } = await make.event((await make.classroom()).classroomId);

      expectStatus(await api.put(`/admin/events/${eventId}/problems`, {
        token: superAdmin.token, data: { problems: list },
      }), 400);
    });
}

test(`${id('026', 1)} the same browser asking again gets the same successor`,
  regression('BUG-026'), async ({ api, make }) => {
    const user = await make.user();
    const headers = { 'User-Agent': 'e2e-browser' };
    const login = await api.post('/auth/login', {
      data: { identifier: user.username, password: user.password }, headers,
    });
    const retired = { ...headers, Cookie: refreshCookie(login) };

    const first = await api.post('/auth/refresh', { headers: retired });
    const again = await api.post('/auth/refresh', { headers: retired });

    expectStatus(first, 200);
    expectStatus(again, 200);
    expect(refreshCookie(again)).toBe(refreshCookie(first));
  });

test(`${id('026', 2)} another browser asking again is refused`, regression('BUG-026'), async ({ api, make }) => {
  const user = await make.user();
  const cookie = refreshCookie(await api.post('/auth/login', {
    data: { identifier: user.username, password: user.password }, headers: { 'User-Agent': 'e2e-browser' },
  }));
  expectStatus(await api.post('/auth/refresh', { headers: { Cookie: cookie, 'User-Agent': 'e2e-browser' } }), 200);

  expectStatus(await api.post('/auth/refresh', { headers: { Cookie: cookie, 'User-Agent': 'thief' } }), 401);
});

test(`${id('026', 3)} a used successor is not handed out again`, regression('BUG-026'), async ({ api, make }) => {
  const user = await make.user();
  const first = refreshCookie(await api.login(user.username, user.password));
  const second = refreshCookie(await api.post('/auth/refresh', { headers: { Cookie: first } }));
  expectStatus(await api.post('/auth/refresh', { headers: { Cookie: second } }), 200);

  expectStatus(await api.post('/auth/refresh', { headers: { Cookie: first } }), 401);
});

test(`${id('026', 4)} signing out ends the grace period`, regression('BUG-026'), async ({ api, make }) => {
  const user = await make.user();
  const login = await api.login(user.username, user.password);
  const cookie = refreshCookie(login);
  const renewed = await api.post('/auth/refresh', { headers: { Cookie: cookie } });
  await api.post('/auth/logout', { token: renewed.body.data.accessToken });

  expectStatus(await api.post('/auth/refresh', { headers: { Cookie: cookie } }), 401);
});
