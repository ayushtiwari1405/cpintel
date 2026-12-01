// API workflows, verified in the database.
import { expectStatus } from '../../support/api';
import { minutesFromNow, strongPassword, unique } from '../../support/data';
import { query, userByUsername } from '../../support/db';
import { expect, test } from '../../support/fixtures';

const id = (n: number) => `TC-WF-${String(n).padStart(2, '0')}`;

test(`${id(1)} an admin's account life cycle: create, edit, re-password, deactivate, delete`,
  async ({ api, superAdmin }) => {
    const token = superAdmin.token;
    const username = unique('life');
    const password = strongPassword();

    const created = await test.step('create', async () => {
      const reply = await api.post('/admin/users', {
        token, data: { username, email: `${username.toUpperCase()}@E2E.TEST`, password, fullName: ' Padded ' },
      });
      expectStatus(reply, 201);
      expect(userByUsername(username)).toMatchObject({
        email: `${username}@e2e.test`, full_name: 'Padded', password_changed_at: null,
      });
      return reply.body.data.userId as number;
    });

    await test.step('edit', async () => {
      expectStatus(await api.put(`/admin/users/${created}`, {
        token, data: { fullName: 'Asha Rao', institution: 'IIIT-B', country: 'India' },
      }), 200);
      expect(userByUsername(username)).toMatchObject({
        full_name: 'Asha Rao', institution: 'IIIT-B', country: 'India',
      } as any);
    });

    const generated = await test.step('set a generated password', async () => {
      const reply = await api.post(`/admin/users/${created}/password`, { token, data: {} });
      expectStatus(reply, 200);
      expect(reply.body.data.password).toMatch(/^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
      expectStatus(await api.login(username, password), 401);
      return reply.body.data.password as string;
    });

    await test.step('deactivate and reactivate', async () => {
      expectStatus(await api.put(`/admin/users/${created}/active`, { token, data: { active: false } }), 200);
      expectStatus(await api.login(username, generated), 403);
      expectStatus(await api.put(`/admin/users/${created}/active`, { token, data: { active: true } }), 200);
      expectStatus(await api.login(username, generated), 200);
    });

    await test.step('delete', async () => {
      expectStatus(await api.delete(`/admin/users/${created}`, { token }), 200);
      expect(userByUsername(username)).toBeUndefined();
      expectStatus(await api.login(username, generated), 401);
    });

    await test.step('every step is audited', async () => {
      await expect.poll(() => query<{ action: string }>(
        `SELECT action FROM audit_log WHERE user_id = :'a' AND split_part(entity_id, ':', 1) = :'t'`,
        { a: superAdmin.userId, t: created },
      ).map(r => r.action)).toEqual(expect.arrayContaining([
        'ADMIN_USER_CREATED', 'ADMIN_USER_UPDATED', 'ADMIN_USER_DEACTIVATED', 'ADMIN_USER_ACTIVATED', 'ADMIN_USER_DELETED',
      ]));
    });
  });

test(`${id(2)} a promoted user gains the console and loses it again`, async ({ api, make, superAdmin }) => {
  const user = await make.user();
  expectStatus(await api.put(`/admin/users/${user.userId}/role`, {
    token: superAdmin.token, data: { role: 'ADMIN' },
  }), 200);
  expect(userByUsername(user.username)!.role).toBe('ADMIN');
  expectStatus(await api.get('/admin/users', { token: await make.token(user) }), 200);

  expectStatus(await api.put(`/admin/users/${user.userId}/role`, {
    token: superAdmin.token, data: { role: 'user' },
  }), 200);
  expect(userByUsername(user.username)!.role).toBe('USER');
});

test(`${id(3)} classroom, staff, students and teams`, async ({ api, make, superAdmin }) => {
  const token = superAdmin.token;
  const admin = await make.signedIn('ADMIN');
  const room = await make.classroom();
  const roomId = room.classroomId;
  const student = await make.user();

  // Not staff yet.
  expectStatus(await api.get(`/admin/classrooms/${roomId}`, { token: admin.token }), 403);
  expectStatus(await api.post(`/admin/classrooms/${roomId}/staff`, {
    token, data: { userId: admin.userId },
  }), 200);

  const first = await api.post('/admin/groups', {
    token: admin.token, data: { name: 'Red', classroomId: roomId },
  });
  expectStatus(first, 200);
  const red = first.body.data.groupId;
  const blue = (await make.team(roomId)).groupId;

  expectStatus(await api.post(`/admin/groups/${red}/members`, {
    token: admin.token, data: { userId: student.userId, externalHandle: 'team-007' },
  }), 200);
  const members = () => query<{ group_id: number; external_handle: string }>(
    `SELECT group_id, external_handle FROM group_members WHERE user_id = :'u'`, { u: student.userId });
  expect(members()).toEqual([{ group_id: red, external_handle: 'team-007' }]);
  // Joining a team enrols in the classroom.
  expect(query(`SELECT 1 FROM classroom_members WHERE user_id = :'u' AND classroom_id = :'c'`,
    { u: student.userId, c: roomId })).toHaveLength(1);

  expectStatus(await api.post(`/admin/groups/${red}/members/${student.userId}/move`, {
    token: admin.token, data: { targetGroupId: blue },
  }), 200);
  expect(members()).toEqual([{ group_id: blue, external_handle: 'team-007' }]);

  expectStatus(await api.delete(`/admin/groups/${red}`, { token: admin.token }), 200);
  expect(query<{ is_active: boolean }>(`SELECT is_active FROM contest_groups WHERE group_id = :'g'`,
    { g: red })[0].is_active).toBe(false);

  expectStatus(await api.delete(`/admin/classrooms/${roomId}/members/${student.userId}`, {
    token: admin.token,
  }), 200);
  expect(members()).toEqual([]);

  expectStatus(await api.post(`/admin/classrooms/${roomId}/archive`, { token }), 200);
  expect(query<{ is_active: boolean }>(`SELECT is_active FROM classrooms WHERE classroom_id = :'c'`,
    { c: roomId })[0].is_active).toBe(false);
  expectStatus(await api.post(`/admin/classrooms/${roomId}/restore`, { token }), 200);
});

test(`${id(4)} roster import: preview writes nothing, import creates accounts and members`,
  async ({ api, make, superAdmin }) => {
    const team = await make.team((await make.classroom()).classroomId);
    const existing = await make.user();
    const a = unique('ros');
    const b = unique('ros');
    const text = [
      'Email\tUsername\tFull Name',
      `${a}@e2e.test\t${a}\t"Rao, Asha"`,
      `${b}@e2e.test\t${b}\tBala`,
      `${existing.email}\t\t`,
      `${a}@e2e.test\t${a}\tDuplicate`,
      'not-an-address\t\t',
    ].join('\n');
    const url = `/admin/groups/${team.groupId}/members/import`;

    const preview = await api.post(url, { token: superAdmin.token, data: { text, dryRun: true } });
    expectStatus(preview, 200);
    expect(preview.body.data).toMatchObject({ dryRun: true, total: 5, toCreate: 2 });
    expect(preview.body.data.invalid).toBeGreaterThanOrEqual(1);
    expect(userByUsername(a)).toBeUndefined();

    expectStatus(await api.post(url, { token: superAdmin.token, data: { text, dryRun: false } }), 200);
    expect(userByUsername(a)).toMatchObject({ full_name: 'Rao, Asha', role: 'USER' });
    expect(userByUsername(b)).toBeDefined();
    expect(query(`SELECT 1 FROM group_members WHERE group_id = :'g'`, { g: team.groupId }))
      .toHaveLength(3);

    // Re-import adds nobody.
    const again = await api.post(url, { token: superAdmin.token, data: { text, dryRun: false } });
    expectStatus(again, 200);
    expect(query(`SELECT 1 FROM group_members WHERE group_id = :'g'`, { g: team.groupId }))
      .toHaveLength(3);
  });

for (const [what, text] of [
  ['without a header naming an identity column', 'name,marks\nAsha,10'],
  ['of more than 1000 rows', `username\n${Array.from({ length: 1001 }, (_, i) => `many${i}`).join('\n')}`],
] as const) {
  test(`${id(what.startsWith('without') ? 5 : 6)} a roster ${what} is refused`,
    async ({ api, make, superAdmin }) => {
      const team = await make.team((await make.classroom()).classroomId);
      expectStatus(await api.post(`/admin/groups/${team.groupId}/members/import`, {
        token: superAdmin.token, data: { text, dryRun: true },
      }), 400);
    });
}

test(`${id(7)} an examination from draft to review`, async ({ api, make, superAdmin }) => {
  const token = superAdmin.token;
  const stored = (eventId: number) => query<{ lifecycle: string; name: string }>(
    `SELECT lifecycle, name FROM group_contests WHERE contest_id = :'e'`, { e: eventId })[0];

  const student = await make.user();
  const room = await make.classroom();
  const team = await make.team(room.classroomId, [student]);
  const { eventId, request } = await make.event(room.classroomId, {
    teamIds: [team.groupId], startsAt: minutesFromNow(-1), endsAt: minutesFromNow(45),
    problems: [{ label: 'A', title: 'Sum', points: 40 }, { label: 'B', title: 'Graph', points: 60 }],
  });
  expect(stored(eventId).lifecycle).toBe('DRAFT');
  expect(query(`SELECT 1 FROM contest_problems WHERE contest_id = :'e'`, { e: eventId })).toHaveLength(2);

  expectStatus(await make.lifecycle(eventId, 'SCHEDULED'), 200);
  const codes = await api.post(`/admin/events/${eventId}/passwords/candidates`, { token });
  const code = codes.body.data[0].code;

  const sitting = await api.login(student.username, code);
  expectStatus(sitting, 200);
  const examToken = sitting.body.data.accessToken;
  const entered = await api.post(`/exams/${eventId}/enter`, { token: examToken });
  expectStatus(entered, 200);
  expect(entered.body.data.problems.map((p: any) => p.label)).toEqual(['A', 'B']);
  expectStatus(await api.post(`/exams/${eventId}/monitor/heartbeat`, { token: examToken }), 200);

  // Duplicate report counts once.
  const report = {
    events: [{ eventId: unique('ev'), type: 'FOCUS_LOST', detail: 'left', durationMs: 12000 }],
  };
  expectStatus(await api.post(`/exams/${eventId}/events`, { token: examToken, data: report }), 200);
  const repeat = await api.post(`/exams/${eventId}/events`, { token: examToken, data: report });
  expect(repeat.body.data.stored).toBe(0);

  // Only the end time may move.
  const detail = await api.get(`/admin/events/${eventId}`, { token });
  expect(detail.body.data.settingsLocked).toBe(true);
  expectStatus(await api.put(`/admin/events/${eventId}`, {
    token,
    data: {
      ...request, problems: undefined, teamIds: undefined,
      startsAt: detail.body.data.event.startsAt, endsAt: minutesFromNow(75),
    },
  }), 200);

  expectStatus(await make.lifecycle(eventId, 'ENDED'), 200);
  expectStatus(await api.get(`/exams/${eventId}/submissions`, {
    token: await make.token(student),
  }), 200);
  expectStatus(await api.delete(`/admin/events/${eventId}`, { token }), 400);
  expectStatus(await make.lifecycle(eventId, 'ARCHIVED'), 200);
  expect(stored(eventId).lifecycle).toBe('ARCHIVED');
});

test(`${id(8)} an unused draft can be deleted`, async ({ api, make, superAdmin }) => {
  const room = await make.classroom();
  const { eventId } = await make.event(room.classroomId);

  expectStatus(await api.delete(`/admin/events/${eventId}`, { token: superAdmin.token }), 200);

  expect(query(`SELECT 1 FROM group_contests WHERE contest_id = :'e'`, { e: eventId })).toHaveLength(0);
  expectStatus(await api.get(`/admin/events/${eventId}`, { token: superAdmin.token }), 404);
});

test(`${id(9)} a classroom whose judge does not answer is not saved`, async ({ api, superAdmin }) => {
  const name = unique('dead');
  const reply = await api.post('/admin/classrooms', {
    token: superAdmin.token, data: { name, domjudgeUrl: 'http://127.0.0.1:1/judge' },
  });
  expectStatus(reply, 400);
  expect(reply.body.message).toMatch(/could not reach/i);
  expect(query(`SELECT 1 FROM classrooms WHERE name = :'n'`, { n: name })).toHaveLength(0);
});
