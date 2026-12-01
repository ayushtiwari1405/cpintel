// Bypass level 3 (control flow): skip, repeat, reorder or force steps.
import { expectStatus, refreshCookie } from '../../support/api';
import { minutesFromNow, strongPassword } from '../../support/data';
import { query, userByUsername } from '../../support/db';
import { regression, expect, test } from '../../support/fixtures';
import { waitForResetToken } from '../../support/mailbox';

const id = (n: number) => `TC-BPC-${String(n).padStart(2, '0')}`;
const running = () => ({ startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60) });
const upcoming = () => ({ startsAt: minutesFromNow(600), endsAt: minutesFromNow(690) });

test.describe('Password reset steps', () => {
  test(`${id(1)} a spent reset link cannot be replayed`, async ({ api, make }) => {
    const user = await make.user();
    await api.post('/auth/forgot-password', { data: { email: user.email } });
    const token = await waitForResetToken(user.email);
    const chosen = strongPassword();
    expectStatus(await api.post('/auth/reset-password', {
      data: { token, newPassword: chosen },
    }), 200);

    expectStatus(await api.post('/auth/reset-password', {
      data: { token, newPassword: strongPassword() },
    }), 400);

    expectStatus(await api.login(user.username, chosen), 200);
  });

  test(`${id(2)} a link asked for before a password change stops working`, async ({ api, make }) => {
    const user = await make.signedIn();
    await api.post('/auth/forgot-password', { data: { email: user.email } });
    const token = await waitForResetToken(user.email);
    expectStatus(await api.post('/auth/change-password', {
      token: user.token, data: { currentPassword: user.password, newPassword: strongPassword() },
    }), 200);

    expectStatus(await api.post('/auth/reset-password', {
      data: { token, newPassword: strongPassword() },
    }), 400);
  });

  test(`${id(3)} a deactivated account cannot be reopened with an earlier link`,
    async ({ api, make, superAdmin }) => {
      const user = await make.user();
      await api.post('/auth/forgot-password', { data: { email: user.email } });
      const token = await waitForResetToken(user.email);
      await api.put(`/admin/users/${user.userId}/active`, {
        token: superAdmin.token, data: { active: false },
      });

      expectStatus(await api.post('/auth/reset-password', {
        data: { token, newPassword: strongPassword() },
      }), 400, 403);
    });
});

test.describe('Buttons the console disables', () => {
  const self: Array<[string, 'PUT' | 'POST' | 'DELETE', string, unknown?]> = [
    ['deactivate their own account', 'PUT', '/active', { active: false }],
    ['change their own role', 'PUT', '/role', { role: 'USER' }],
    ['delete their own account', 'DELETE', ''],
    ['set their own password without knowing it', 'POST', '/password', { password: 'Zz9!another-one' }],
  ];
  self.forEach(([what, method, suffix, data], i) => {
    test(`${id(10 + i)} a super admin cannot ${what}`, async ({ api, superAdmin }) => {
      expectStatus(await api.call(method, `/admin/users/${superAdmin.userId}${suffix}`, {
        token: superAdmin.token, data,
      }), 400);
      expect(userByUsername(superAdmin.username)).toMatchObject({ role: 'SUPER_ADMIN', is_active: true });
    });
  });

  test(`${id(14)} an admin cannot deactivate the super admin`, async ({ api, make, superAdmin }) => {
    const admin = await make.signedIn('ADMIN');
    const reply = await api.put(`/admin/users/${superAdmin.userId}/active`, {
      token: admin.token, data: { active: false },
    });
    expect([400, 403, 404]).toContain(reply.status);
    expect(userByUsername(superAdmin.username)!.is_active).toBe(true);
  });

  test(`${id(15)} somebody who has sat an examination cannot be deleted`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(running());
    const sitting = await api.login(exam.student.username, exam.passcode);
    expectStatus(sitting, 200);
    expectStatus(await api.post(`/exams/${exam.eventId}/enter`, {
      token: sitting.body.data.accessToken,
    }), 200);

    expectStatus(await api.delete(`/admin/users/${exam.student.userId}`, {
      token: superAdmin.token,
    }), 400);
    expect(userByUsername(exam.student.username)).toBeDefined();
  });
});

test.describe('Examination life cycle', () => {
  test(`${id(20)} an examination cannot be forced straight to ACTIVE`, async ({ make }) => {
    const room = await make.classroom();
    const { eventId } = await make.event(room.classroomId);
    expectStatus(await make.lifecycle(eventId, 'ACTIVE'), 400);
  });

  test(`${id(21)} an examination without a window cannot be published`, async ({ make }) => {
    const room = await make.classroom();
    const { eventId } = await make.event(room.classroomId, { startsAt: null, endsAt: null });
    expectStatus(await make.lifecycle(eventId, 'SCHEDULED'), 400);
  });

  test(`${id(22)} "end" cannot be applied to a draft`, regression('BUG-002'), async ({ make }) => {
    const room = await make.classroom();
    const { eventId } = await make.event(room.classroomId);

    const reply = await make.lifecycle(eventId, 'ENDED');

    expect(reply.status, reply.text).toBe(400);
  });

  test(`${id(23)} ending a draft does not show its questions to the candidates`,
    regression('BUG-002'), async ({ api, make }) => {
      const student = await make.signedIn();
      const room = await make.classroom();
      // Unpublished draft past its start time.
      const { eventId } = await make.event(room.classroomId, {
        ...running(), userIds: [student.userId],
        problems: [{ label: 'A', title: 'Secret problem title' }],
      });
      expectStatus(await api.get(`/exams/${eventId}`, { token: student.token }), 404);

      await make.lifecycle(eventId, 'ENDED');

      const seen = await api.get(`/exams/${eventId}`, { token: student.token });
      expect(seen.text).not.toContain('Secret problem title');
    });

  test(`${id(24)} archiving a draft does not show its questions to the candidates`,
    regression('BUG-003'), async ({ api, make }) => {
      const student = await make.signedIn();
      const room = await make.classroom();
      const { eventId } = await make.event(room.classroomId, {
        userIds: [student.userId], problems: [{ label: 'A', title: 'Secret problem title' }],
      });
      expectStatus(await make.lifecycle(eventId, 'ARCHIVED'), 200, 400);

      const seen = await api.get(`/exams/${eventId}`, { token: student.token });

      expect(seen.text).not.toContain('Secret problem title');
    });

  test(`${id(25)} a running examination cannot be deleted, archived or made a draft`,
    async ({ api, make, superAdmin }) => {
      const room = await make.classroom();
      const { eventId } = await make.event(room.classroomId, running());
      expectStatus(await make.lifecycle(eventId, 'SCHEDULED'), 200);

      expectStatus(await api.delete(`/admin/events/${eventId}`, { token: superAdmin.token }), 400);
      expectStatus(await make.lifecycle(eventId, 'ARCHIVED'), 400);
      expectStatus(await make.lifecycle(eventId, 'DRAFT'), 400);
    });

  test(`${id(26)} a finished examination cannot be turned back into a draft`, async ({ make }) => {
    const room = await make.classroom();
    const { eventId } = await make.event(room.classroomId, running());
    expectStatus(await make.lifecycle(eventId, 'SCHEDULED'), 200);
    expectStatus(await make.lifecycle(eventId, 'ENDED'), 200);

    expectStatus(await make.lifecycle(eventId, 'DRAFT'), 400);
  });

  test(`${id(27)} problems and candidates are fixed once it has started`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(running(), false);

    expectStatus(await api.put(`/admin/events/${exam.eventId}/problems`, {
      token: superAdmin.token, data: { problems: [{ label: 'Z' }] },
    }), 400);
    expectStatus(await api.delete(
      `/admin/events/${exam.eventId}/assignments/users/${exam.student.userId}`,
      { token: superAdmin.token }), 400);
  });

  test(`${id(28)} the questions stay hidden before the start, even by direct request`,
    async ({ api, make }) => {
      const exam = await make.examWithCandidate(upcoming());
      const token = await make.token(exam.student);

      const seen = await api.get(`/exams/${exam.eventId}`, { token });

      expectStatus(seen, 200);
      expect(seen.text).not.toContain('Secret problem title');
      expect(seen.text).not.toContain(exam.passcode);
    });
});

test.describe('Sitting an examination out of order', () => {
  test(`${id(30)} an ordinary session cannot enter, unlock or report on a paper`, async ({ api, make }) => {
    const exam = await make.examWithCandidate(upcoming());
    const token = await make.token(exam.student);

    for (const [path, data] of [['enter', {}], ['unlock', { passcode: exam.passcode }],
      ['monitor/heartbeat', {}], ['events', { events: [] }]] as const) {
      expectStatus(await api.post(`/exams/${exam.eventId}/${path}`, { token, data }), 403);
    }
  });

  test(`${id(31)} an examination password is useless more than an hour early`, async ({ api, make }) => {
    const exam = await make.examWithCandidate(upcoming());
    expectStatus(await api.login(exam.student.username, exam.passcode), 401);
  });

  test(`${id(32)} one candidate's examination password does not sign in another`, async ({ api, make }) => {
    const exam = await make.examWithCandidate(running());
    const other = await make.user();
    expectStatus(await api.login(other.username, exam.passcode), 401);
  });

  test(`${id(33)} an examination session reaches its paper and nothing else`, async ({ api, make }) => {
    const exam = await make.examWithCandidate(running());
    const login = await api.login(exam.student.username, exam.passcode);
    expectStatus(login, 200);
    expect(login.body.data).toMatchObject({ mode: 'EXAM', examId: exam.eventId });
    const token = login.body.data.accessToken;

    expectStatus(await api.get(`/exams/${exam.eventId}`, { token }), 200);
    for (const path of ['/users/dashboard', '/files', '/roadmaps/current', '/practice/problems',
      '/analytics/overview', '/admin/users', `/exams/${exam.eventId + 1}`]) {
      const reply = await api.get(path, { token });
      expect(reply.status, path).toBe(403);
    }
    expectStatus(await api.put('/users/me', { token, data: { fullName: 'x' } }), 403);
    expectStatus(await api.post('/auth/change-password', {
      token, data: { currentPassword: exam.student.password, newPassword: strongPassword() },
    }), 403);
  });

  test(`${id(34)} a token issued before the paper is useless once it starts`, async ({ api, make }) => {
    const student = await make.signedIn();
    expectStatus(await api.get('/files', { token: student.token }), 200);
    const room = await make.classroom();
    const { eventId } = await make.event(room.classroomId, {
      ...running(), userIds: [student.userId],
    });
    expectStatus(await make.lifecycle(eventId, 'SCHEDULED'), 200);

    // Running exams are re-read every 30 s.
    await expect.poll(async () => (await api.get('/files', { token: student.token })).status, {
      timeout: 45_000, intervals: [3_000],
    }).toBe(401);
    const login = await api.login(student.username, student.password);
    expectStatus(login, 401);
    expect(login.body.code).toBe('EXAM_IN_PROGRESS');
  });

  test(`${id(35)} regenerating a leaked password ends the session it opened`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(running());
    const first = await api.login(exam.student.username, exam.passcode);
    expectStatus(first, 200);

    expectStatus(await api.post(
      `/admin/events/${exam.eventId}/passwords/candidates/${exam.student.userId}`,
      { token: superAdmin.token }), 200);

    expectStatus(await api.login(exam.student.username, exam.passcode), 401);
    expectStatus(await api.post('/auth/refresh', {
      headers: { Cookie: refreshCookie(first) },
    }), 401);
  });

  test(`${id(36)} a team member cannot be removed from the team while sitting its paper`,
    async ({ api, make, superAdmin }) => {
      const exam = await make.examWithCandidate(running());

      expectStatus(await api.delete(
        `/admin/groups/${exam.team!.groupId}/members/${exam.student.userId}`,
        { token: superAdmin.token }), 409);
    });

  test(`${id(37)} a student cannot be removed from the classroom while sitting its paper`,
    regression('BUG-004'), async ({ api, make, superAdmin }) => {
      const exam = await make.examWithCandidate(running());

      const reply = await api.delete(
        `/admin/classrooms/${exam.room.classroomId}/members/${exam.student.userId}`,
        { token: superAdmin.token });

      expect(reply.status, reply.text).toBe(409);
    });

  test(`${id(38)} removing a student from the classroom does not lock them out of a running paper`,
    regression('BUG-004'), async ({ api, make, superAdmin }) => {
      const exam = await make.examWithCandidate(running());
      const login = await api.login(exam.student.username, exam.passcode);
      const token = login.body.data.accessToken;
      expectStatus(await api.get(`/exams/${exam.eventId}`, { token }), 200);

      await api.delete(`/admin/classrooms/${exam.room.classroomId}/members/${exam.student.userId}`,
        { token: superAdmin.token });

      expectStatus(await api.get(`/exams/${exam.eventId}`, { token }), 200);
    });
});

test.describe('Controls the interface does not have', () => {
  test(`${id(40)} a locked roadmap skill cannot be marked completed by hand`,
    regression('BUG-023'), async ({ api, make }) => {
      const user = await make.signedIn();
      expectStatus(await api.get('/roadmaps/current', { token: user.token }), 200);
      const [locked] = query<{ node_id: number }>(
        `SELECT node_id FROM roadmap_nodes WHERE user_id = :'id' AND status = 'LOCKED' LIMIT 1`,
        { id: user.userId });
      expect(locked, 'a new roadmap has locked skills').toBeDefined();

      const reply = await api.patch(`/roadmaps/nodes/${locked.node_id}`, {
        token: user.token, params: { status: 'COMPLETED' },
      });

      expect(reply.status, reply.text.slice(0, 200)).toBeGreaterThanOrEqual(400);
    });
});
