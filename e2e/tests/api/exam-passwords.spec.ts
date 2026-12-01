// Examination passwords: the candidates' own, and the one given to the room.
import { expectStatus, refreshCookie } from '../../support/api';
import { auditRows } from '../../support/audit';
import { minutesFromNow } from '../../support/data';
import { query } from '../../support/db';
import { expect, finding, regression, test } from '../../support/fixtures';
import type { Factory } from '../../support/factory';

const id = (n: number) => `TC-PASS-${String(n).padStart(2, '0')}`;
const upcoming = () => ({ startsAt: minutesFromNow(600), endsAt: minutesFromNow(690) });
const running = () => ({ startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60) });
const CODE = /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/;

async function draft(make: Factory, candidates = 1, overrides: Record<string, unknown> = {}) {
  const students = [];
  for (let i = 0; i < candidates; i++) students.push(await make.user());
  const room = await make.classroom();
  const { eventId } = await make.event(room.classroomId,
    { userIds: students.map(s => s.userId), ...overrides });
  return { eventId, students, room };
}

const codesFor = (eventId: number) => `/admin/events/${eventId}/passwords/candidates`;

test.describe('Candidates’ passwords', () => {
  test(`${id(1)} each candidate gets a different code that avoids look-alike characters`,
    async ({ api, make, superAdmin }) => {
      const { eventId, students } = await draft(make, 4);

      const reply = await api.post(codesFor(eventId), { token: superAdmin.token });

      expectStatus(reply, 200);
      const codes: string[] = reply.body.data.map((c: any) => c.code);
      expect(codes).toHaveLength(4);
      expect(new Set(codes).size).toBe(4);
      for (const code of codes) expect(code).toMatch(CODE);
      expect(reply.body.data.map((c: any) => c.email).sort()).toEqual(students.map(s => s.email).sort());
    });

  test(`${id(2)} codes are stored encrypted`, async ({ api, make, superAdmin }) => {
    const { eventId } = await draft(make);
    const reply = await api.post(codesFor(eventId), { token: superAdmin.token });
    const code: string = reply.body.data[0].code;

    const [{ row }] = query<{ row: string }>(
      `SELECT row_to_json(p)::text AS row FROM exam_passcodes p WHERE contest_id = :'e'`, { e: eventId });

    expect(row).not.toContain(code);
    expect(row).not.toContain(code.replace('-', ''));
  });

  test(`${id(3)} nobody assigned means nothing to issue`, async ({ api, make, superAdmin }) => {
    const { eventId } = await draft(make, 0);
    expectStatus(await api.post(codesFor(eventId), { token: superAdmin.token }), 400);
  });

  test(`${id(4)} issuing again keeps old codes and adds only the newcomer's`,
    async ({ api, make, superAdmin }) => {
      const { eventId } = await draft(make);
      const first = (await api.post(codesFor(eventId), { token: superAdmin.token })).body.data;
      const late = await make.user();
      expectStatus(await api.post(`/admin/events/${eventId}/assignments`, {
        token: superAdmin.token, data: { userIds: [late.userId] },
      }), 200);

      const second = (await api.post(codesFor(eventId), { token: superAdmin.token })).body.data;

      expect(second).toHaveLength(2);
      expect(second.find((c: any) => c.userId === first[0].userId).code).toBe(first[0].code);
    });

  test(`${id(5)} regenerating replaces every code`, async ({ api, make, superAdmin }) => {
    const { eventId } = await draft(make, 3);
    const first = (await api.post(codesFor(eventId), { token: superAdmin.token })).body.data;

    const second = (await api.post(codesFor(eventId),
      { token: superAdmin.token, params: { regenerate: true } })).body.data;

    const old = new Set(first.map((c: any) => c.code));
    expect(second.filter((c: any) => old.has(c.code))).toEqual([]);
  });

  test(`${id(6)} one candidate's code can be reissued while the examination is a draft`,
    regression('reissue in a draft (516c97f)'), async ({ api, make, superAdmin }) => {
      const { eventId, students } = await draft(make, 2);
      const first = (await api.post(codesFor(eventId), { token: superAdmin.token })).body.data;
      const [target, other] = students;

      const reply = await api.post(`${codesFor(eventId)}/${target.userId}`, { token: superAdmin.token });

      expectStatus(reply, 200);
      expect(reply.body.data.code).toMatch(CODE);
      const now = (await api.get(codesFor(eventId), { token: superAdmin.token })).body.data;
      const codeOf = (list: any[], userId: number) => list.find(c => c.userId === userId).code;
      expect(codeOf(now, target.userId)).toBe(reply.body.data.code);
      expect(codeOf(now, target.userId)).not.toBe(codeOf(first, target.userId));
      expect(codeOf(now, other.userId)).toBe(codeOf(first, other.userId));
    });

  test(`${id(7)} a code cannot be reissued to somebody not assigned`, async ({ api, make, superAdmin }) => {
    const { eventId } = await draft(make);
    const stranger = await make.user();

    expectStatus(await api.post(`${codesFor(eventId)}/${stranger.userId}`, { token: superAdmin.token }), 400);
    expect(query(`SELECT 1 FROM exam_passcodes WHERE user_id = :'u'`, { u: stranger.userId })).toEqual([]);
  });

  test(`${id(8)} reading the codes is audited every time`, async ({ api, make, superAdmin }) => {
    const { eventId } = await draft(make);
    await api.post(codesFor(eventId), { token: superAdmin.token });

    await api.get(codesFor(eventId), { token: superAdmin.token });
    await api.get(codesFor(eventId), { token: superAdmin.token });

    await expect.poll(() => auditRows('ADMIN_EXAM_PASSCODES_READ', String(eventId)).length).toBe(2);
  });

  test(`${id(9)} the status route says how many exist without revealing them`,
    async ({ api, make, superAdmin }) => {
      const { eventId } = await draft(make, 2);
      const codes = (await api.post(codesFor(eventId), { token: superAdmin.token })).body.data;

      const status = await api.get(`/admin/events/${eventId}/passwords`, { token: superAdmin.token });

      expect(status.body.data).toMatchObject({
        keyConfigured: true, examPasswordSet: false, passcodesIssued: 2, participantCount: 2,
      });
      for (const c of codes) expect(status.text).not.toContain(c.code);
    });

  test(`${id(10)} withdrawn codes stop opening the paper`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(running());

    expectStatus(await api.delete(codesFor(exam.eventId), { token: superAdmin.token }), 200);

    expectStatus(await api.login(exam.student.username, exam.passcode), 401);
  });

  test(`${id(11)} a contest has no passwords`, async ({ api, make, superAdmin }) => {
    const { eventId } = await draft(make, 1, { kind: 'CONTEST' });

    expectStatus(await api.post(codesFor(eventId), { token: superAdmin.token }), 400);
    expectStatus(await api.post(`/admin/events/${eventId}/passwords/exam`, { token: superAdmin.token }), 400);
  });

  for (const [n, how, type] of [
    [12, 'in lower case', (c: string) => c.toLowerCase()],
    [13, 'without the hyphen', (c: string) => c.replace('-', '')],
    [14, 'with spaces', (c: string) => ` ${c.replace('-', ' ')} `],
  ] as const) {
    test(`${id(n)} a code typed ${how} still signs in`, async ({ api, make }) => {
      const exam = await make.examWithCandidate(running());

      const reply = await api.login(exam.student.username, type(exam.passcode));

      expectStatus(reply, 200);
      expect(reply.body.data.mode).toBe('EXAM');
    });
  }

  test(`${id(15)} a code works from an hour before the start`, async ({ api, make }) => {
    const exam = await make.examWithCandidate({ startsAt: minutesFromNow(50), endsAt: minutesFromNow(120) });

    expectStatus(await api.login(exam.student.username, exam.passcode), 200);
  });

  test(`${id(16)} a draft's code does not sign in`, async ({ api, make, superAdmin }) => {
    const { eventId, students } = await draft(make, 1, running());
    const codes = (await api.post(codesFor(eventId), { token: superAdmin.token })).body.data;

    expectStatus(await api.login(students[0].username, codes[0].code), 401);
  });

  test(`${id(17)} a code stops working once the paper is long over`, async ({ api, make }) => {
    const exam = await make.examWithCandidate(running());
    expectStatus(await make.lifecycle(exam.eventId, 'ENDED'), 200);

    expectStatus(await api.login(exam.student.username, exam.passcode), 401);
  });

  test(`${id(18)} a deactivated candidate is refused with their code`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(running());
    await api.put(`/admin/users/${exam.student.userId}/active`, {
      token: superAdmin.token, data: { active: false },
    });

    expectStatus(await api.login(exam.student.username, exam.passcode), 403);
  });
});

test.describe('The room password', () => {
  const roomFor = (eventId: number) => `/admin/events/${eventId}/passwords/exam`;

  test(`${id(20)} set, read back, rotate and remove`, async ({ api, make, superAdmin }) => {
    const { eventId } = await draft(make);
    const token = superAdmin.token;
    const status = async () => (await api.get(`/admin/events/${eventId}/passwords`, { token })).body.data;

    const first: string = (await api.post(roomFor(eventId), { token })).body.data.password;
    expect(first).toMatch(CODE);
    expect((await api.get(roomFor(eventId), { token })).body.data.password).toBe(first);
    expect(await status()).toMatchObject({ examPasswordSet: true, generation: 1 });

    const second: string = (await api.post(roomFor(eventId), { token })).body.data.password;
    expect(second).not.toBe(first);
    expect((await status()).generation).toBe(2);

    expectStatus(await api.delete(roomFor(eventId), { token }), 200);
    expect((await api.get(roomFor(eventId), { token })).body.data).toEqual({});
    expect((await status()).examPasswordSet).toBe(false);
    const [{ row }] = query<{ row: string }>(
      `SELECT row_to_json(c)::text AS row FROM group_contests c WHERE contest_id = :'e'`, { e: eventId });
    expect(row).not.toContain(second);
  });

  // A running paper that asks for the room password, with the candidate signed in.
  async function locked(make: Factory, api: import('../../support/api').Api) {
    const exam = await make.examWithCandidate(running());
    const room: string = (await api.post(roomFor(exam.eventId), { token: make.superToken })).body.data.password;
    const login = await api.login(exam.student.username, exam.passcode);
    expectStatus(login, 200);
    const token: string = login.body.data.accessToken;
    const unlock = (examPassword: string) => api.post(`/exams/${exam.eventId}/unlock`, {
      token, data: { examPassword },
    });
    return { exam, room, token, login, unlock };
  }

  test(`${id(21)} the questions stay shut until the room password is entered`, async ({ api, make }) => {
    const { exam, room, token, unlock } = await locked(make, api);

    const before = await api.get(`/exams/${exam.eventId}`, { token });
    expect(before.body.data).toMatchObject({ requiresPassword: true, unlocked: false });
    expect(before.text).not.toContain('Secret problem title');

    expectStatus(await unlock('AAAA-AAAA'), 403);
    expect((await api.get(`/exams/${exam.eventId}`, { token })).text).not.toContain('Secret problem title');

    expectStatus(await unlock(room.toLowerCase()), 200);
    expect((await api.get(`/exams/${exam.eventId}`, { token })).text).toContain('Secret problem title');
  });

  test(`${id(22)} rotating it shuts the paper again`, async ({ api, make, superAdmin }) => {
    const { exam, room, token, unlock } = await locked(make, api);
    expectStatus(await unlock(room), 200);

    await api.post(roomFor(exam.eventId), { token: superAdmin.token });

    expect((await api.get(`/exams/${exam.eventId}`, { token })).text).not.toContain('Secret problem title');
    expectStatus(await unlock(room), 403);
  });

  test(`${id(23)} guessing it is rate limited`, async ({ make, api }) => {
    const { room, unlock } = await locked(make, api);
    // Limit: 10 per candidate per 5 minutes.
    for (let i = 0; i < 10; i++) expectStatus(await unlock('AAAA-AAAA'), 403);

    const throttled = await unlock(room);

    expectStatus(throttled, 429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);
  });

  test(`${id(24)} refusals are audited`, async ({ api, make }) => {
    const { exam, unlock } = await locked(make, api);

    await unlock('AAAA-AAAA');

    await expect.poll(() => auditRows('EXAM_UNLOCK_REFUSED', String(exam.eventId)).length).toBe(1);
  });

  // OPEN FINDING. ExamAccessService.unlock() records a SUSPICIOUS_ACTIVITY event and then throws
  // inside EventService.unlock()'s transaction, which rolls the event back.
  test(`${id(26)} refusals reach the invigilator's flags`,
    finding('a wrong room password is never shown to the invigilator: the event is rolled back'),
    async ({ api, make, superAdmin }) => {
      test.fail();
      const { exam, unlock } = await locked(make, api);
      expectStatus(await unlock('AAAA-AAAA'), 403);

      const flags = await api.get(`/admin/events/${exam.eventId}/flags`, { token: superAdmin.token });

      expectStatus(flags, 200);
      expect(flags.body.data.flags).toEqual(expect.arrayContaining([
        expect.objectContaining({ userId: exam.student.userId, kind: 'FLAGGED' }),
      ]));
    });

  test(`${id(25)} revoking one candidate's access ends their session`, async ({ api, make, superAdmin }) => {
    const { exam, room, token, login, unlock } = await locked(make, api);
    expectStatus(await unlock(room), 200);
    await new Promise(resolve => setTimeout(resolve, 1_100));

    expectStatus(await api.post(`/admin/events/${exam.eventId}/access/${exam.student.userId}/revoke`,
      { token: superAdmin.token }), 200);

    expectStatus(await api.get(`/exams/${exam.eventId}`, { token }), 401);
    expectStatus(await api.post('/auth/refresh', { headers: { Cookie: refreshCookie(login) } }), 401);
    // The same slip opens a new session, which has to unlock again.
    const again = await api.login(exam.student.username, exam.passcode);
    const next = await api.get(`/exams/${exam.eventId}`, { token: again.body.data.accessToken });
    expect(next.body.data.unlocked).toBe(false);
  });
});

test.describe('Requiring the desktop app', () => {
  const desktop = { 'X-CPIntel-Desktop': '1.4.0' };

  test(`${id(30)} a browser is refused and the app admitted`, async ({ api, make }) => {
    const exam = await make.examWithCandidate(running());
    const token = make.superToken;
    expectStatus(await api.put(`/admin/events/${exam.eventId}/desktop-app`, { token, data: { required: true } }), 200);
    const credentials = { identifier: exam.student.username, password: exam.passcode };

    const browser = await api.post('/auth/login', { data: credentials });
    const app = await api.post('/auth/login', { data: credentials, headers: desktop });

    expectStatus(browser, 403);
    expect(browser.body.code).toBe('DESKTOP_APP_REQUIRED');
    expectStatus(app, 200);
    // A session carried into a browser ends at its next renewal.
    expectStatus(await api.post('/auth/refresh', { headers: { Cookie: refreshCookie(app) } }), 403);
    await expect.poll(() => auditRows('EXAM_SIGN_IN_NOT_DESKTOP', String(exam.eventId)).length).toBe(2);
  });

  test(`${id(31)} the requirement can be lifted while the paper runs`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(running());
    const url = `/admin/events/${exam.eventId}/desktop-app`;
    await api.put(url, { token: superAdmin.token, data: { required: true } });

    expectStatus(await api.put(url, { token: superAdmin.token, data: { required: false } }), 200);

    expectStatus(await api.login(exam.student.username, exam.passcode), 200);
  });

  test(`${id(32)} the wrong password is not told about the requirement`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(running());
    await api.put(`/admin/events/${exam.eventId}/desktop-app`, { token: superAdmin.token, data: { required: true } });

    const reply = await api.login(exam.student.username, 'AAAA-AAAA');

    expectStatus(reply, 401);
    expect(reply.text).not.toContain('desktop');
  });

  test(`${id(33)} a contest cannot require it`, async ({ api, make, superAdmin }) => {
    const { eventId } = await draft(make, 0, { kind: 'CONTEST' });

    expectStatus(await api.put(`/admin/events/${eventId}/desktop-app`,
      { token: superAdmin.token, data: { required: true } }), 400);
  });
});
