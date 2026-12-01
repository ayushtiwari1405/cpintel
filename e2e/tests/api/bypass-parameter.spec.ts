// Bypass level 2 (parameter): legal values in combinations the UI cannot produce.
import { expectStatus } from '../../support/api';
import { minutesFromNow, strongPassword, unique } from '../../support/data';
import { execSql, query, userByUsername } from '../../support/db';
import { regression, expect, test } from '../../support/fixtures';

const id = (n: number) => `TC-BPP-${String(n).padStart(2, '0')}`;

test.describe('Fields that depend on each other', () => {
  test(`${id(1)} a service account without a password is refused`, async ({ api, make, superAdmin }) => {
    const reply = await api.post('/admin/classrooms', {
      token: superAdmin.token,
      data: { name: unique('room'), domjudgeUrl: make.judgeUrl(), serviceUsername: 'admin' },
    });
    expectStatus(reply, 400);
  });

  test(`${id(2)} a password without a service account is not stored`, async ({ api, make, superAdmin }) => {
    const reply = await api.post('/admin/classrooms', {
      token: superAdmin.token,
      data: { name: unique('room'), domjudgeUrl: make.judgeUrl(), servicePassword: 'orphan' },
    });
    expectStatus(reply, 200);
    expect(reply.body.data.hasServiceAccount).toBe(false);
  });

  test(`${id(3)} a stored judge password is not sent to a new address`, async ({ api, make, superAdmin }) => {
    const url = make.judgeUrl();
    const created = await api.post('/admin/classrooms', {
      token: superAdmin.token,
      data: { name: unique('room'), domjudgeUrl: url, serviceUsername: 'svc', servicePassword: 'pw' },
    });
    expectStatus(created, 200);

    const reply = await api.put(`/admin/classrooms/${created.body.data.classroomId}`, {
      token: superAdmin.token,
      data: { name: 'renamed', domjudgeUrl: make.judgeUrl(), serviceUsername: 'svc' },
    });

    expectStatus(reply, 400);
    expect(created.text).not.toContain('"servicePassword"');
  });

  test(`${id(4)} a classroom with students cannot be pointed at another judge`,
    async ({ api, make, superAdmin }) => {
      const room = await make.classroom();
      await make.team(room.classroomId, [await make.user()]);

      expectStatus(await api.put(`/admin/classrooms/${room.classroomId}`, {
        token: superAdmin.token, data: { name: room.name, domjudgeUrl: make.judgeUrl() },
      }), 400);
    });

  test(`${id(5)} two classrooms cannot share a judge, however the address is written`,
    async ({ api, make, superAdmin }) => {
      const room = await make.classroom();
      for (const variant of [`${room.domjudgeUrl}/`, `${room.domjudgeUrl}/api/v4`,
        room.domjudgeUrl.toUpperCase().replace('HTTP:', 'http:')]) {
        expectStatus(await api.post('/admin/classrooms', {
          token: superAdmin.token, data: { name: unique('room'), domjudgeUrl: variant },
        }), 409);
      }
    });

  test(`${id(6)} an examination cannot be made public`, async ({ api, make, superAdmin }) => {
    const room = await make.classroom();
    const { eventId } = await make.event(room.classroomId, { visibility: 'PUBLIC' });
    const detail = await api.get(`/admin/events/${eventId}`, { token: superAdmin.token });
    expect(detail.body.data.event.visibility).toBe('TEAMS');
  });

  test(`${id(7)} a contest cannot be made monitored`, async ({ make }) => {
    const room = await make.classroom();
    const { eventId } = await make.event(room.classroomId, { kind: 'CONTEST', lockdownRequired: true });
    expect(query<{ lockdown_required: boolean }>(
      `SELECT lockdown_required FROM group_contests WHERE contest_id = :'e'`, { e: eventId },
    )[0].lockdown_required).toBe(false);
  });

  test(`${id(8)} a team of another classroom cannot be assigned to an examination`,
    async ({ api, make, superAdmin }) => {
      const room = await make.classroom();
      const other = await make.classroom();
      const foreign = await make.team(other.classroomId);
      const { eventId } = await make.event(room.classroomId);

      expectStatus(await api.post(`/admin/events/${eventId}/assignments`, {
        token: superAdmin.token, data: { teamIds: [foreign.groupId] },
      }), 400);
    });

  test(`${id(9)} an examination cannot be moved to another classroom`, async ({ api, make, superAdmin }) => {
    const room = await make.classroom();
    const other = await make.classroom();
    const { eventId, request } = await make.event(room.classroomId);

    expectStatus(await api.put(`/admin/events/${eventId}`, {
      token: superAdmin.token, data: { ...request, classroomId: other.classroomId },
    }), 400);
  });

  test(`${id(10)} a member cannot be moved to a team in another classroom`,
    async ({ api, make, superAdmin }) => {
      const student = await make.user();
      const from = await make.team((await make.classroom()).classroomId, [student]);
      const to = await make.team((await make.classroom()).classroomId);

      expectStatus(await api.post(`/admin/groups/${from.groupId}/members/${student.userId}/move`, {
        token: superAdmin.token, data: { targetGroupId: to.groupId },
      }), 400);
    });

  test(`${id(11)} a member cannot be moved to the team they are already on`,
    async ({ api, make, superAdmin }) => {
      const student = await make.user();
      const team = await make.team((await make.classroom()).classroomId, [student]);

      expectStatus(await api.post(`/admin/groups/${team.groupId}/members/${student.userId}/move`, {
        token: superAdmin.token, data: { targetGroupId: team.groupId },
      }), 400);
    });

  test(`${id(12)} nobody is added to a team twice`, async ({ api, make, superAdmin }) => {
    const student = await make.user();
    const team = await make.team((await make.classroom()).classroomId, [student]);

    expectStatus(await api.post(`/admin/groups/${team.groupId}/members`, {
      token: superAdmin.token, data: { userId: student.userId },
    }), 409);
  });

  test(`${id(13)} an ordinary user cannot be made staff of a classroom`, async ({ api, make, superAdmin }) => {
    const room = await make.classroom();
    const student = await make.user();

    expectStatus(await api.post(`/admin/classrooms/${room.classroomId}/staff`, {
      token: superAdmin.token, data: { userId: student.userId },
    }), 400);
  });

  test(`${id(14)} a team cannot be renamed to the name of another team in the classroom`,
    regression('BUG-008'), async ({ api, make, superAdmin }) => {
      const room = await make.classroom();
      const first = await make.team(room.classroomId);
      const second = await make.team(room.classroomId);

      const reply = await api.put(`/admin/groups/${second.groupId}`, {
        token: superAdmin.token, data: { name: first.name },
      });

      expect(reply.status, reply.text).toBe(409);
    });

  test(`${id(15)} creating a team with a name already in use is refused`, async ({ api, make, superAdmin }) => {
    const room = await make.classroom();
    const team = await make.team(room.classroomId);

    expectStatus(await api.post('/admin/groups', {
      token: superAdmin.token,
      data: { name: team.name.toUpperCase(), classroomId: room.classroomId },
    }), 409);
  });

  test(`${id(16)} an admin cannot set another account's address to a case variant of a taken one`,
    regression('BUG-001'), async ({ api, make, superAdmin }) => {
      // Older accounts may be stored with capitals; the API no longer creates them.
      const owner = await make.user();
      execSql(`UPDATE users SET email = :'e' WHERE user_id = :'id'`,
        { e: owner.email.toUpperCase(), id: owner.userId });
      const other = await make.user();

      const reply = await api.put(`/admin/users/${other.userId}`, {
        token: superAdmin.token, data: { email: owner.email },
      });

      expect(reply.status, reply.text).toBe(409);
    });
});

test.describe('Extra parameters the forms never send', () => {
  test(`${id(20)} a profile update cannot change role, address or account state`, async ({ api, make }) => {
    const user = await make.signedIn();

    expectStatus(await api.put('/users/me', {
      token: user.token,
      data: {
        fullName: 'Changed', role: 'SUPER_ADMIN', email: 'hijack@e2e.test', isActive: false,
        username: 'hijack', userId: 1, isVerified: true, passwordHash: 'x',
      },
    }), 200);

    const row = userByUsername(user.username)!;
    expect(row).toMatchObject({
      full_name: 'Changed', role: 'USER', email: user.email, is_active: true,
    });
  });

  test(`${id(21)} an admin's edit of details cannot change the role or password`,
    async ({ api, make, superAdmin }) => {
      const user = await make.user();
      const before = userByUsername(user.username)!;

      expectStatus(await api.put(`/admin/users/${user.userId}`, {
        token: superAdmin.token,
        data: { fullName: 'Edited', role: 'ADMIN', password: 'Zz9!replaced-me', active: false },
      }), 200);

      const row = userByUsername(user.username)!;
      expect(row.role).toBe('USER');
      expect(row.is_active).toBe(true);
      expect(row.password_hash).toBe(before.password_hash);
    });

  test(`${id(22)} a roster import creates only ordinary users, whatever its columns say`,
    async ({ api, make, superAdmin }) => {
      const team = await make.team((await make.classroom()).classroomId);
      const username = unique('imp');

      expectStatus(await api.post(`/admin/groups/${team.groupId}/members/import`, {
        token: superAdmin.token,
        data: { text: `username,email,role\n${username},${username}@e2e.test,SUPER_ADMIN`, dryRun: false },
      }), 200);

      expect(userByUsername(username)!.role).toBe('USER');
    });

  test(`${id(23)} an examination started with the form's extra fields keeps them fixed`,
    async ({ api, make, superAdmin }) => {
      const room = await make.classroom();
      const { eventId, request } = await make.event(room.classroomId, {
        startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60), rules: 'No phones',
      });
      expectStatus(await make.lifecycle(eventId, 'SCHEDULED'), 200);

      const reply = await api.put(`/admin/events/${eventId}`, {
        token: superAdmin.token,
        data: { ...request, rules: 'Phones allowed', lockdownRequired: false },
      });

      expectStatus(reply, 400);
      expect(reply.body.message).toContain('rules');
    });
});
