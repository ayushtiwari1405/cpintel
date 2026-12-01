// A whole sitting against the fake judge: submissions, monitoring, results and marking.
import { expectStatus } from '../../support/api';
import { minutesFromNow, unique } from '../../support/data';
import { query } from '../../support/db';
import { sitExam, submit, verdicts } from '../../support/exam';
import { expect, test } from '../../support/fixtures';

const id = (group: string, n: number) => `TC-SIT-${group}-${String(n).padStart(2, '0')}`;
const ZIP = 'PK';

test.describe('Submitting', () => {
  test(`${id('S', 1)} a solution goes to the judge and its verdict comes back`, async ({ api, make }) => {
    const exam = await sitExam(api, make);
    const [candidate] = exam.candidates;

    expectStatus(await submit(api, exam, candidate, 'A'), 200);
    expectStatus(await submit(api, exam, candidate, 'B', '// WRONG'), 200);

    await expect.poll(async () => (await verdicts(api, exam, candidate))
      .map(s => `${s.index}:${s.verdict}`).sort()).toEqual(['A:OK', 'B:WRONG_ANSWER']);
  });

  test(`${id('S', 2)} a paper's code is read back only afterwards, and only your own`, async ({ api, make }) => {
    const exam = await sitExam(api, make, 2);
    const [first, second] = exam.candidates;
    await submit(api, exam, first, 'A', 'int secret_of_the_first;');
    const list = `/exams/${exam.eventId}/submissions`;
    expectStatus(await api.get(list, { token: first.token }), 400, 403);

    expectStatus(await make.lifecycle(exam.eventId, 'ENDED'), 200);

    const own = await api.get(list, { token: first.token });
    expectStatus(own, 200);
    expect(own.body.data).toHaveLength(1);
    const peek = await api.get(`${list}/${own.body.data[0].id}`, { token: second.token });
    expectStatus(peek, 404);
    expect(peek.text).not.toContain('secret_of_the_first');
    expect((await api.get(list, { token: second.token })).body.data).toEqual([]);
  });

  for (const [n, what, data] of [
    [3, 'a problem that is not on the paper', { index: 'Z', languageId: 'cpp', source: 'x' }],
    [4, 'a language the judge does not accept', { index: 'A', languageId: 'cobol', source: 'x' }],
    [5, 'no code', { index: 'A', languageId: 'cpp', source: '   ' }],
    [6, 'more than 64 KiB of code', { index: 'A', languageId: 'cpp', source: 'x'.repeat(65_537) }],
    [7, 'no problem named', { languageId: 'cpp', source: 'x' }],
  ] as const) {
    test(`${id('S', n)} a submission with ${what} is refused`, async ({ api, make }) => {
      const exam = await sitExam(api, make);
      const [candidate] = exam.candidates;
      await api.post(`/exams/${exam.eventId}/monitor/heartbeat`, { token: candidate.token });

      const reply = await api.post(`${exam.contest}/submit`, { token: candidate.token, data });

      expect(reply.status, reply.text).toBeGreaterThanOrEqual(400);
      expect(reply.status, reply.text).toBeLessThan(500);
    });
  }

  test(`${id('S', 8)} an examination session cannot reach another contest on the same judge`,
    async ({ api, make }) => {
      const exam = await sitExam(api, make);

      expectStatus(await api.get(`/compete/DOMJUDGE/${exam.classroomId}~another`,
        { token: exam.candidates[0].token }), 403);
    });

  test(`${id('S', 9)} nothing can be sent after the examination is ended`, async ({ api, make }) => {
    const exam = await sitExam(api, make);
    const [candidate] = exam.candidates;
    expectStatus(await make.lifecycle(exam.eventId, 'ENDED'), 200);

    const reply = await submit(api, exam, candidate, 'A');

    expect(reply.status, reply.text).toBeGreaterThanOrEqual(400);
    expect(reply.status, reply.text).toBeLessThan(500);
    expect((await api.get(`/exams/${exam.eventId}/submissions`, { token: candidate.token })).body.data ?? [])
      .toEqual([]);
  });
});

test.describe('Invigilating', () => {
  const report = (type: string, extra: Record<string, unknown> = {}) =>
    ({ eventId: unique('ev'), type, ...extra });

  test(`${id('I', 1)} the monitor shows who is present`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make, 2);
    await api.post(`/exams/${exam.eventId}/monitor/heartbeat`, { token: exam.candidates[0].token });

    const reply = await api.get(`/admin/events/${exam.eventId}/monitor`, { token: superAdmin.token });

    expectStatus(reply, 200);
    expect(reply.body.data.expected).toBe(2);
    expect(reply.body.data.rows).toHaveLength(2);
    expect(reply.body.data.rows.find((r: any) => r.userId === exam.candidates[0].userId).monitorAlive).toBe(true);
  });

  test(`${id('I', 2)} long absences are flagged and logged`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make);
    const [candidate] = exam.candidates;
    expectStatus(await api.post(`/exams/${exam.eventId}/events`, {
      token: candidate.token,
      data: { events: [report('FOCUS_LOST'), report('FOCUS_REGAINED', { durationMs: 400_000 })] },
    }), 200);

    const flags = await api.get(`/admin/events/${exam.eventId}/flags`, { token: superAdmin.token });
    const logs = await api.get(`/admin/events/${exam.eventId}/logs`, {
      token: superAdmin.token, params: { userId: candidate.userId, type: 'FOCUS_REGAINED' },
    });

    expect(flags.body.data.flags).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: candidate.userId, kind: 'LONG_AWAY', severity: 'HIGH' }),
    ]));
    expect(logs.body.data.total).toBe(1);
    expect(logs.body.data.entries[0]).toMatchObject({ type: 'FOCUS_REGAINED', durationMs: 400_000 });
  });

  test(`${id('I', 3)} a candidate cannot forge what only the server records`, async ({ api, make }) => {
    const exam = await sitExam(api, make);

    const reply = await api.post(`/exams/${exam.eventId}/events`, {
      token: exam.candidates[0].token,
      data: { events: ['SESSION_TERMINATED', 'SUBMISSION_RESULT', 'MONITOR_SOURCE', 'NOT_A_TYPE']
        .map(type => report(type)) },
    });

    expectStatus(reply, 200);
    expect(reply.body.data.stored).toBe(0);
  });

  test(`${id('I', 4)} a report of more than the limit is refused`, async ({ api, make }) => {
    const exam = await sitExam(api, make);

    const reply = await api.post(`/exams/${exam.eventId}/events`, {
      token: exam.candidates[0].token,
      data: { events: Array.from({ length: 501 }, () => report('FOCUS_LOST')) },
    });

    expectStatus(reply, 400);
  });

  test(`${id('I', 5)} times outside the paper are pulled back inside it`, async ({ api, make }) => {
    const exam = await sitExam(api, make);

    await api.post(`/exams/${exam.eventId}/events`, {
      token: exam.candidates[0].token,
      data: { events: [report('FOCUS_LOST', { occurredAt: '2001-01-01T00:00:00Z' })] },
    });

    expect(query(`SELECT 1 FROM exam_events WHERE contest_id = :'e' AND occurred_at < '2020-01-01'`,
      { e: exam.eventId })).toEqual([]);
  });

  test(`${id('I', 6)} the log pages and clamps its size`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make);

    const reply = await api.get(`/admin/events/${exam.eventId}/logs`, {
      token: superAdmin.token, params: { page: -3, size: 1_000_000 },
    });

    expectStatus(reply, 200);
    expect(reply.body.data.page).toBe(0);
    expect(reply.body.data.size).toBeLessThanOrEqual(500);
  });

  test(`${id('I', 7)} an announcement reaches the candidates`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make);

    expectStatus(await api.post(`/admin/events/${exam.eventId}/announcements`, {
      token: superAdmin.token, data: { message: 'Problem A: n is at most 10' },
    }), 200);

    const seen = await api.get(`/exams/${exam.eventId}`, { token: exam.candidates[0].token });
    expect(seen.body.data.announcements.map((a: any) => a.message)).toEqual(['Problem A: n is at most 10']);
  });

  for (const [n, what, message] of [[8, 'blank', '  '], [9, '1001 characters long', 'x'.repeat(1001)]] as const) {
    test(`${id('I', n)} an announcement that is ${what} is refused`, async ({ api, make, superAdmin }) => {
      const exam = await sitExam(api, make);

      expectStatus(await api.post(`/admin/events/${exam.eventId}/announcements`,
        { token: superAdmin.token, data: { message } }), 400);
    });
  }
});

test.describe('Results', () => {
  test(`${id('R', 1)} the leaderboard ranks by marks`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make, 2);
    const [low, high] = exam.candidates;
    await submit(api, exam, low, 'A');
    await submit(api, exam, high, 'B');
    for (const c of exam.candidates) await verdicts(api, exam, c);

    const board = await api.post(`/admin/events/${exam.eventId}/leaderboard/refresh`, { token: superAdmin.token });

    expectStatus(board, 200);
    expect(board.body.data.standings.rows.map((r: any) => [r.userId, r.rank, r.score])).toEqual(
      [[high.userId, 1, 60], [low.userId, 2, 40]]);
  });

  test(`${id('R', 2)} a disabled leaderboard shows candidates nothing`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make);
    expectStatus(await api.put(`/admin/events/${exam.eventId}/leaderboard/settings`, {
      token: superAdmin.token,
      data: { enabled: false, refreshMinutes: 5, penaltyMinutes: 20, finalPublic: false },
    }), 200);

    const seen = await api.get(`/exams/${exam.eventId}/leaderboard`, { token: exam.candidates[0].token });

    expect(seen.body.data.state).toBe('DISABLED');
    expect(seen.body.data.standings).toBeNull();
  });

  for (const [n, what, change] of [
    [3, 'a refresh every 0 minutes', { refreshMinutes: 0 }],
    [4, 'a refresh over a day apart', { refreshMinutes: 1441 }],
    [5, 'a negative penalty', { penaltyMinutes: -1 }],
    [6, 'no choice about showing it', { enabled: null }],
  ] as const) {
    test(`${id('R', n)} leaderboard settings with ${what} are refused`, async ({ api, make, superAdmin }) => {
      const room = await make.classroom();
      const { eventId } = await make.event(room.classroomId);

      const settings: Record<string, unknown> = {
        enabled: true, refreshMinutes: 5, penaltyMinutes: 20, finalPublic: false,
      };

      expectStatus(await api.put(`/admin/events/${eventId}/leaderboard/settings`, {
        token: superAdmin.token, data: Object.assign(settings, change),
      }), 400);
    });
  }

  test(`${id('R', 7)} a running examination cannot be marked done or exported`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make);

    expectStatus(await api.post(`/admin/events/${exam.eventId}/complete`, { token: superAdmin.token }), 400);
    expectStatus(await api.get(`/admin/events/${exam.eventId}/export.zip`, { token: superAdmin.token }), 400, 404);
  });

  test(`${id('R', 8)} mark done, download the export, then reopen`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make);
    const token = superAdmin.token;
    const [candidate] = exam.candidates;
    await submit(api, exam, candidate, 'A');
    await verdicts(api, exam, candidate);
    expectStatus(await make.lifecycle(exam.eventId, 'ENDED'), 200);

    expectStatus(await api.post(`/admin/events/${exam.eventId}/complete`, { token }), 200);
    const status = async () => (await api.get(`/admin/events/${exam.eventId}`, { token })).body.data.event;
    await expect.poll(async () => (await status()).exportStatus, { timeout: 30_000 }).toBe('READY');

    const zip = await api.get(`/admin/events/${exam.eventId}/export.zip`, { token });
    expectStatus(zip, 200);
    expect(zip.headers['content-disposition']).toContain('attachment');
    expect(zip.headers['cache-control']).toContain('no-store');
    expect(zip.text.startsWith(ZIP)).toBe(true);
    // File names inside the archive are stored uncompressed.
    expect(zip.text).toContain(candidate.username);
    expectStatus(await api.post(`/admin/events/${exam.eventId}/complete`, { token }), 400);

    expectStatus(await api.post(`/admin/events/${exam.eventId}/reopen`, { token }), 200);
    expect((await status()).completedAt).toBeNull();
    expectStatus(await api.get(`/admin/events/${exam.eventId}/export.zip`, { token }), 400, 404);
  });

  test(`${id('R', 9)} the leaderboard downloads as a spreadsheet`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make);

    const reply = await api.get(`/admin/events/${exam.eventId}/leaderboard.xlsx`, { token: superAdmin.token });

    expectStatus(reply, 200);
    expect(reply.headers['content-type']).toContain('spreadsheetml');
    expect(reply.text.startsWith(ZIP)).toBe(true);
  });

  test(`${id('R', 10)} a problem is rejudged by sending its code again`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make);
    const [candidate] = exam.candidates;
    await submit(api, exam, candidate, 'A');
    await verdicts(api, exam, candidate);
    const url = `/admin/events/${exam.eventId}/rejudge`;

    expectStatus(await api.post(url, { token: superAdmin.token, data: { label: 'A' } }), 200);

    await expect.poll(async () => (await api.get(`/admin/events/${exam.eventId}`, { token: superAdmin.token }))
      .body.data.event.rejudgeStatus, { timeout: 40_000 }).toBe('DONE');
  });

  test(`${id('R', 11)} rejudging a problem nobody tried is refused`, async ({ api, make, superAdmin }) => {
    const exam = await sitExam(api, make);

    expectStatus(await api.post(`/admin/events/${exam.eventId}/rejudge`,
      { token: superAdmin.token, data: { label: 'B' } }), 400);
  });
});

test.describe('Marking by teaching assistants', () => {
  // An ended paper with one solved problem and a teaching assistant to mark it.
  async function marking(api: import('../../support/api').Api, make: import('../../support/factory').Factory) {
    const exam = await sitExam(api, make);
    const [candidate] = exam.candidates;
    await submit(api, exam, candidate, 'A', 'int the_answer = 42;');
    await verdicts(api, exam, candidate);
    const ta = await make.signedIn();
    expectStatus(await api.post(`/admin/classrooms/${exam.classroomId}/tas`,
      { token: make.superToken, data: { username: ta.username } }), 200);
    const admin = `/admin/events/${exam.eventId}/evaluation`;
    const paper = `/evaluation/exams/${exam.eventId}`;
    const assign = (data: Record<string, unknown> = {}) => api.post(`${admin}/assignments`,
      { token: make.superToken, data: { taUserId: ta.userId, ...data } });
    const mark = (marks: number | null, label = 'A', token = ta.token) => api.put(`${paper}/marks`,
      { token, data: { userId: candidate.userId, label, marks, remark: 'ok' } });
    const end = async () => expectStatus(await make.lifecycle(exam.eventId, 'ENDED'), 200);
    return { exam, candidate, ta, admin, paper, assign, mark, end };
  }

  test(`${id('M', 1)} a TA sees nothing until assigned`, async ({ api, make }) => {
    const { ta, paper } = await marking(api, make);

    expect((await api.get('/evaluation/exams', { token: ta.token })).body.data).toEqual([]);
    expectStatus(await api.get(paper, { token: ta.token }), 404);
  });

  test(`${id('M', 2)} no code is shown or marked while the paper runs`, async ({ api, make }) => {
    const { candidate, ta, paper, assign, mark } = await marking(api, make);
    expectStatus(await assign(), 200);

    const sheet = await api.get(paper, { token: ta.token });
    expect(sheet.body.data.cells).toEqual([]);
    expectStatus(await api.get(`${paper}/submissions/${candidate.userId}/A`, { token: ta.token }), 400);
    expectStatus(await mark(10), 400);
  });

  test(`${id('M', 3)} marks are saved within the problem's worth`, async ({ api, make }) => {
    const { exam, candidate, ta, paper, assign, mark, end } = await marking(api, make);
    await assign();
    await end();

    const code = await api.get(`${paper}/submissions/${candidate.userId}/A`, { token: ta.token });
    expect(code.body.data.source).toContain('the_answer');

    expectStatus(await mark(41), 400);
    expectStatus(await mark(-1), 400);
    const saved = await mark(35.5);
    expectStatus(saved, 200);
    expect(saved.body.data).toMatchObject({ marks: 35.5, markedBy: ta.username });
    expectStatus(await mark(null), 200);
    expect(query(`SELECT 1 FROM exam_marks WHERE contest_id = :'e'`, { e: exam.eventId })).toEqual([]);
  });

  test(`${id('M', 4)} a TA keeps to the problems they were given`, async ({ api, make }) => {
    const { ta, paper, assign, mark, end } = await marking(api, make);
    expectStatus(await assign({ problemLabel: 'B' }), 200);
    await end();

    const sheet = await api.get(paper, { token: ta.token });
    expect([...new Set(sheet.body.data.cells.map((c: any) => c.label))]).toEqual(['B']);
    expectStatus(await mark(10, 'A'), 404);
  });

  test(`${id('M', 5)} frozen marking is locked until an admin reopens it`, async ({ api, make, superAdmin }) => {
    const { candidate, ta, admin, paper, assign, mark, end } = await marking(api, make);
    await assign();
    await end();
    await mark(20);

    expectStatus(await api.post(`${paper}/freeze`, { token: ta.token }), 200);
    expectStatus(await mark(30), 400);

    expectStatus(await api.put(`${admin}/reopen`, {
      token: superAdmin.token, data: { userId: candidate.userId, label: 'A', reopen: true },
    }), 200);
    expectStatus(await mark(30), 200);
  });

  test(`${id('M', 6)} an assignment must name a real problem, range and TA`, async ({ api, make }) => {
    const { exam, assign } = await marking(api, make);

    expectStatus(await assign({ problemLabel: 'Z' }), 400);
    expectStatus(await assign({ rangeFrom: 'z', rangeTo: 'a' }), 400);
    expectStatus(await assign({ taUserId: exam.candidates[0].userId }), 400);
  });

  test(`${id('M', 7)} students and outsiders cannot mark`, async ({ api, make }) => {
    const { candidate, assign, mark, end } = await marking(api, make);
    await assign();
    await end();

    const outsider = await make.signedIn();
    expectStatus(await mark(40, 'A', outsider.token), 404);
    expectStatus(await mark(40, 'A', await make.token(candidate)), 403, 404);
  });

  test(`${id('M', 8)} removing a TA takes the paper away`, async ({ api, make, superAdmin }) => {
    const { exam, ta, paper, assign, end } = await marking(api, make);
    await assign();
    await end();

    expectStatus(await api.delete(`/admin/classrooms/${exam.classroomId}/tas/${ta.userId}`,
      { token: superAdmin.token }), 200);

    expectStatus(await api.get(paper, { token: ta.token }), 404);
  });
});
