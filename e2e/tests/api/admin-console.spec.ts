// The rest of the console: overview, audit, classrooms, judge logins, labs, questions, files.
import { expectStatus, type Api } from '../../support/api';
import { auditRows } from '../../support/audit';
import { minutesFromNow, strongPassword, unique } from '../../support/data';
import { query, userByUsername } from '../../support/db';
import { expect, finding, test } from '../../support/fixtures';
import type { Factory } from '../../support/factory';

const id = (group: string, n: number) => `TC-CNS-${group}-${String(n).padStart(2, '0')}`;
const ZIP = 'PK';

// An admin who runs one classroom with one student.
async function staffed(make: Factory) {
  const admin = await make.signedIn('ADMIN');
  const room = await make.classroom(admin);
  const student = await make.user();
  const team = await make.team(room.classroomId, [student]);
  return { admin, room, student, team, base: `/admin/classrooms/${room.classroomId}` };
}

test.describe('Overview and audit trail', () => {
  test(`${id('O', 1)} the overview counts accounts and lists recent activity`, async ({ api, superAdmin }) => {
    const reply = await api.get('/admin/overview', { token: superAdmin.token });

    expectStatus(reply, 200);
    expect(reply.body.data).toHaveProperty('users');
    expect(reply.body.data.recentActivity.length).toBeGreaterThan(0);
    expect(reply.text).not.toMatch(/argon2|passwordHash/i);
  });

  test(`${id('O', 2)} the audit trail filters by person and action`, async ({ api, make, superAdmin }) => {
    const user = await make.user();
    await api.login(user.username, 'wrong-password');
    await api.login(user.username, user.password);

    await expect.poll(async () => (await api.get('/admin/audit', {
      token: superAdmin.token, params: { userId: user.userId, action: 'LOGIN_FAILED' },
    })).body.data.total).toBe(1);
  });

  test(`${id('O', 3)} the audit page size is clamped`, async ({ api, superAdmin }) => {
    const reply = await api.get('/admin/audit', { token: superAdmin.token, params: { page: -1, size: 100_000 } });

    expectStatus(reply, 200);
    expect(reply.body.data.page).toBe(0);
    expect(reply.body.data.size).toBeLessThanOrEqual(200);
  });

  test(`${id('O', 4)} an admin does not see another classroom's activity`, async ({ api, make }) => {
    const mine = await staffed(make);
    const other = await staffed(make);

    const reply = await api.get('/admin/audit', { token: mine.admin.token, params: { size: 200 } });

    expectStatus(reply, 200);
    expect(reply.body.data.entries.filter((e: any) =>
      String(e.entityId).startsWith(`${other.room.classroomId}:`) && String(e.action).includes('CLASSROOM'))).toEqual([]);
  });

  test(`${id('O', 5)} a NUL character in a filter is refused`, async ({ api, superAdmin }) => {
    expectStatus(await api.get('/admin/audit?action=a%00b', { token: superAdmin.token }), 400);
  });

  test(`${id('O', 6)} a filter date that is not one is refused`, async ({ api, superAdmin }) => {
    expectStatus(await api.get(`/admin/events/1/logs`, {
      token: superAdmin.token, params: { from: 'yesterday' },
    }), 400);
  });

  test(`${id('O', 7)} the audit trail cannot be written or erased through the API`, async ({ api, superAdmin }) => {
    for (const method of ['POST', 'PUT', 'DELETE'] as const) {
      const reply = await api.call(method, '/admin/audit', { token: superAdmin.token, data: {} });
      expect([404, 405]).toContain(reply.status);
    }
  });
});

test.describe('Classroom pages', () => {
  test(`${id('C', 1)} its admin sees members, dashboard and each student`, async ({ api, make }) => {
    const { admin, student, base } = await staffed(make);
    const token = admin.token;

    const members = await api.get(`${base}/members`, { token });
    const dashboard = await api.get(`${base}/dashboard`, { token });
    const one = await api.get(`${base}/students/${student.userId}/dashboard`, { token });

    expect(members.body.data.map((m: any) => m.userId)).toContain(student.userId);
    expect(dashboard.body.data.roster.map((r: any) => r.userId)).toContain(student.userId);
    expect(one.body.data).toMatchObject({ userId: student.userId, username: student.username });
    for (const reply of [members, dashboard, one]) expect(reply.text).not.toMatch(/argon2|passwordHash/i);
  });

  test(`${id('C', 2)} a student of another classroom has no page here`, async ({ api, make }) => {
    const { admin, base } = await staffed(make);
    const other = await staffed(make);

    expectStatus(await api.get(`${base}/students/${other.student.userId}/dashboard`, { token: admin.token }), 404);
  });

  test(`${id('C', 3)} the reports download as spreadsheets`, async ({ api, make }) => {
    const { admin, room, team, base } = await staffed(make);
    const { eventId } = await make.event(room.classroomId, { teamIds: [team.groupId] });

    for (const path of [`${base}/report.xlsx`, `${base}/events/${eventId}/report.xlsx`]) {
      const reply = await api.get(path, { token: admin.token });
      expectStatus(reply, 200);
      expect(reply.headers['content-type']).toContain('spreadsheetml');
      expect(reply.headers['content-disposition']).toContain('attachment');
      expect(reply.text.startsWith(ZIP)).toBe(true);
    }
  });

  test(`${id('C', 4)} another classroom's event cannot be reported through this one`, async ({ api, make }) => {
    const { admin, base } = await staffed(make);
    const other = await staffed(make);
    const { eventId } = await make.event(other.room.classroomId);

    const reply = await api.get(`${base}/events/${eventId}/report.xlsx`, { token: admin.token });

    expect([403, 404]).toContain(reply.status);
  });

  test(`${id('C', 5)} the judge check reports the version`, async ({ api, make }) => {
    const { admin, base } = await staffed(make);

    const reply = await api.post(`${base}/check`, { token: admin.token });

    expect(reply.body.data).toMatchObject({ reachable: true, version: '8.2.0-e2e' });
  });

  test(`${id('C', 6)} a student sees their classrooms without staff details`, async ({ api, make }) => {
    const { room, student } = await staffed(make);

    const reply = await api.get('/classrooms/mine', { token: await make.token(student) });

    expect(reply.body.data.map((c: any) => c.classroomId)).toEqual([room.classroomId]);
    expect(reply.text).not.toContain('serviceUsername');
  });

  test(`${id('C', 7)} staff can be added and removed by the super admin`, async ({ api, make, superAdmin }) => {
    const { admin, base } = await staffed(make);

    expectStatus(await api.delete(`${base}/staff/${admin.userId}`, { token: superAdmin.token }), 200);

    expectStatus(await api.get(base, { token: admin.token }), 403);
  });

  test(`${id('C', 8)} archiving and restoring keeps the classroom's records`, async ({ api, make, superAdmin }) => {
    const { student, base } = await staffed(make);

    expectStatus(await api.post(`${base}/archive`, { token: superAdmin.token }), 200);
    expect((await api.get(base, { token: superAdmin.token })).body.data.active).toBe(false);
    expectStatus(await api.post(`${base}/restore`, { token: superAdmin.token }), 200);

    expect((await api.get(base, { token: superAdmin.token })).body.data.active).toBe(true);
    expect((await api.get(`${base}/members`, { token: superAdmin.token })).body.data.map((m: any) => m.userId))
      .toContain(student.userId);
  });

  test(`${id('C', 9)} the Codeforces key is never sent back`, async ({ api, make }) => {
    const { admin, base } = await staffed(make);
    const key = unique('key').padEnd(40, 'k');
    const secret = unique('secret').padEnd(40, 's');

    const saved = await api.put(`${base}/codeforces-key`, { token: admin.token, data: { key, secret } });
    const read = await api.get(base, { token: admin.token });

    if (saved.status === 200) expect(read.body.data.codeforcesKeySet).toBe(true);
    else expectStatus(saved, 400);
    for (const reply of [saved, read]) {
      expect(reply.text).not.toContain(secret);
      expect(reply.text).not.toContain(key);
    }
  });
});

test.describe('Teams', () => {
  test(`${id('T', 1)} details, analytics and a new handle`, async ({ api, make }) => {
    const { admin, student, team } = await staffed(make);
    const url = `/admin/groups/${team.groupId}`;

    expectStatus(await api.put(`${url}/members/${student.userId}`, {
      token: admin.token, data: { userId: student.userId, externalHandle: 'judge-handle' },
    }), 200);
    const detail = await api.get(url, { token: admin.token });
    const analytics = await api.get(`${url}/analytics`, { token: admin.token });

    expect(detail.body.data.members[0]).toMatchObject({ externalHandle: 'judge-handle' });
    expect(analytics.body.data).toMatchObject({ teamId: team.groupId, memberCount: 1 });
  });

  test(`${id('T', 2)} a student sees only their own teams`, async ({ api, make }) => {
    const mine = await staffed(make);
    const other = await staffed(make);

    const reply = await api.get('/groups', { token: await make.token(mine.student) });

    expectStatus(reply, 200);
    expect(reply.text).toContain(mine.team.name);
    expect(reply.text).not.toContain(other.team.name);
  });

  test(`${id('T', 3)} a team cannot be retired while it sits an examination`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate({ startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60) });

    expectStatus(await api.delete(`/admin/groups/${exam.team!.groupId}`, { token: superAdmin.token }), 409);
  });
});

test.describe('Judge logins', () => {
  test(`${id('J', 1)} attach, read, change and remove a team login`, async ({ api, make }) => {
    const { admin, student, base } = await staffed(make);
    const url = `${base}/domjudge/credentials`;
    const password = `pw-${unique('judge')}`;

    const attached = await api.post(url, {
      token: admin.token, data: { userId: student.userId, username: 'team-2', password },
    });
    expectStatus(attached, 200);
    expect(attached.body.data).toMatchObject({ linked: true, username: 'team-2', teamId: '2' });
    const read = await api.get(`${url}/${student.userId}`, { token: admin.token });
    expect(read.text + attached.text).not.toContain(password);

    expectStatus(await api.put(`${url}/${student.userId}/password`, {
      token: admin.token, data: { password: 'another-password' },
    }), 200);
    expectStatus(await api.delete(`${url}/${student.userId}`, { token: admin.token }), 200);
    expect((await api.get(`${url}/${student.userId}`, { token: admin.token })).body.data.linked).toBe(false);
  });

  test(`${id('J', 2)} the judge password is stored encrypted`, async ({ api, make }) => {
    const { admin, student, room, base } = await staffed(make);
    const password = `pw-${unique('judge')}`;
    expectStatus(await api.post(`${base}/domjudge/credentials`, {
      token: admin.token, data: { userId: student.userId, username: 'team-1', password },
    }), 200);

    const [{ row }] = query<{ row: string }>(
      `SELECT row_to_json(m)::text AS row FROM classroom_members m
        WHERE classroom_id = :'c' AND user_id = :'u'`, { c: room.classroomId, u: student.userId });

    expect(row).not.toContain(password);
  });

  for (const [n, what, change] of [
    [3, 'a wrong password', { password: 'wrong' }],
    [4, 'an account with no team', { username: 'jury' }],
    [5, 'no username', { username: '' }],
    [6, 'a 201 character password', { password: 'p'.repeat(201) }],
  ] as const) {
    test(`${id('J', n)} ${what} is refused`, async ({ api, make }) => {
      const { admin, student, base } = await staffed(make);

      const reply = await api.post(`${base}/domjudge/credentials`, {
        token: admin.token,
        data: Object.assign({ userId: student.userId, username: 'team-1', password: 'secret' }, change),
      });

      expectStatus(reply, 400);
      expect((await api.get(`${base}/domjudge/credentials/${student.userId}`, { token: admin.token }))
        .body.data.linked).toBe(false);
    });
  }

  test(`${id('J', 7)} the judge's teams are listed for the picker`, async ({ api, make }) => {
    const { admin, base } = await staffed(make);

    const reply = await api.get(`${base}/domjudge/teams`, { token: admin.token });

    expectStatus(reply, 200);
  });
});

test.describe('Teaching assistants', () => {
  // OPEN FINDING. ClassroomTaService.add() looks the person up by address, then by username, so
  // an explicit username matching an existing account links that account although the address
  // given belongs to somebody else. Its "taken by an account with a different email" refusal is
  // only reachable when the username was derived from the address.
  test(`${id('A', 1)} a taken username with another address is refused`,
    finding('adding a TA links an unrelated account when the username is taken and the address differs'),
    async ({ api, make }) => {
      test.fail();
      const { admin, base } = await staffed(make);
      const taken = await make.user();

      expectStatus(await api.post(`${base}/tas`, {
        token: admin.token, data: { email: `${unique('new')}@e2e.test`, username: taken.username },
      }), 409);
    });

  test(`${id('A', 8)} a username derived from a new address that is taken is refused`, async ({ api, make }) => {
    const { admin, base } = await staffed(make);
    const taken = await make.user();

    expectStatus(await api.post(`${base}/tas`, {
      token: admin.token, data: { email: `${taken.username}@other.e2e.test` },
    }), 409);
    expect(query(`SELECT 1 FROM users WHERE email = :'e'`,
      { e: `${taken.username}@other.e2e.test` })).toEqual([]);
  });

  test(`${id('A', 2)} an administrator cannot be made a TA`, async ({ api, make }) => {
    const { admin, base } = await staffed(make);
    const peer = await make.user('ADMIN');

    expectStatus(await api.post(`${base}/tas`, { token: admin.token, data: { username: peer.username } }), 400);
  });

  for (const [n, what, data] of [
    [3, 'nobody named', {}],
    [4, 'an unusable address', { email: 'not-an-address' }],
    [5, 'an unknown username and no address', { username: 'nobody_here_at_all' }],
    [6, 'a username with spaces', { username: 'a b', email: 'spaced@e2e.test' }],
  ] as const) {
    test(`${id('A', n)} adding a TA with ${what} is refused`, async ({ api, make }) => {
      const { admin, base } = await staffed(make);

      expectStatus(await api.post(`${base}/tas`, { token: admin.token, data }), 400);
    });
  }

  test(`${id('A', 7)} adding the same TA twice lists them once`, async ({ api, make }) => {
    const { admin, base } = await staffed(make);
    const ta = await make.user();
    for (let i = 0; i < 2; i++) {
      expectStatus(await api.post(`${base}/tas`, { token: admin.token, data: { username: ta.username } }), 200);
    }

    const list = await api.get(`${base}/tas`, { token: admin.token });

    expect(list.body.data.filter((t: any) => t.userId === ta.userId)).toHaveLength(1);
    // Linking an existing account issues no password.
    expect(userByUsername(ta.username)!.password_changed_at).toBeNull();
    expectStatus(await api.login(ta.username, ta.password), 200);
  });
});

test.describe('Question bank', () => {
  const question = (overrides: Record<string, unknown> = {}) => ({
    title: unique('Question'), statement: 'Add two numbers.', timeLimitMs: 1000, memoryLimitMb: 256,
    checker: 'EXACT', ...overrides,
  });

  async function bank(api: Api, make: Factory) {
    const base = await staffed(make);
    const url = `/question-bank/classrooms/${base.room.classroomId}/questions`;
    return { ...base, url };
  }

  async function created(api: Api, make: Factory) {
    const b = await bank(api, make);
    const reply = await api.post(b.url, { token: b.admin.token, data: question() });
    expectStatus(reply, 201);
    return { ...b, question: reply.body.data, one: `/question-bank/questions/${reply.body.data.questionId}` };
  }

  test(`${id('Q', 1)} create, edit, archive and restore`, async ({ api, make }) => {
    const q = await created(api, make);
    const token = q.admin.token;

    const edited = await api.put(q.one, {
      token, data: question({ title: 'Renamed', version: q.question.version }),
    });
    expectStatus(edited, 200);
    expectStatus(await api.post(`${q.one}/archive`, { token }), 200);
    expect((await api.get(q.url, { token })).body.data).toEqual([]);
    expectStatus(await api.post(`${q.one}/restore`, { token }), 200);
    expect((await api.get(q.url, { token })).body.data.map((x: any) => x.title)).toEqual(['Renamed']);
  });

  test(`${id('Q', 2)} saving over somebody else's change is refused`, async ({ api, make }) => {
    const q = await created(api, make);
    const token = q.admin.token;
    const first = question({ version: q.question.version });
    expectStatus(await api.put(q.one, { token, data: first }), 200);

    expectStatus(await api.put(q.one, { token, data: question({ version: q.question.version }) }), 409);
  });

  for (const [n, what, change] of [
    [3, 'a blank title', { title: ' ' }],
    [4, 'a time limit under 100 ms', { timeLimitMs: 99 }],
    [5, 'a time limit over 20 s', { timeLimitMs: 20_001 }],
    [6, 'a memory limit under 16 MB', { memoryLimitMb: 15 }],
    [7, 'a memory limit over 2 GB', { memoryLimitMb: 2049 }],
    [8, 'a checker that does not exist', { checker: 'CUSTOM' }],
    [9, 'a negative float tolerance', { floatTolerance: -1 }],
    [10, 'a model language that is not offered', { modelLanguage: 'java' }],
    [11, 'a NUL character in the statement', { statement: 'a\u0000b' }],
  ] as const) {
    test(`${id('Q', n)} a question with ${what} is refused`, async ({ api, make }) => {
      const b = await bank(api, make);

      expectStatus(await api.post(b.url, { token: b.admin.token, data: question(change) }), 400);
      // The same request without the change is accepted, so the change is what was refused.
      expectStatus(await api.post(b.url, { token: b.admin.token, data: question() }), 201);
    });
  }

  test(`${id('Q', 12)} test files are uploaded in pairs and downloaded unchanged`, async ({ api, make }) => {
    const q = await created(api, make);
    const token = q.admin.token;

    // Playwright sends one file per field name, so the pair goes up in a hand-built body.
    const boundary = unique('b');
    const part = (name: string, content: string) => `--${boundary}\r\nContent-Disposition: form-data; `
      + `name="files"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n`;
    const reply = await api.post(`${q.one}/tests?sample=true&version=${q.question.version}`, {
      token, data: Buffer.from(`${part('1.in', '1 2\n')}${part('1.ans', '3\n')}--${boundary}--\r\n`),
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    });

    expectStatus(reply, 200);
    expect(reply.body.data.tests).toHaveLength(1);
    const testId = reply.body.data.tests[0].testId;
    expect((await api.get(`${q.one}/tests/${testId}/input`, { token })).text).toBe('1 2\n');
    expect((await api.get(`${q.one}/tests/${testId}/answer`, { token })).text).toBe('3\n');
  });

  test(`${id('Q', 13)} a file that is neither input nor answer is refused`, async ({ api, make }) => {
    const q = await created(api, make);

    const reply = await api.post(`${q.one}/tests`, {
      token: q.admin.token, params: { version: q.question.version },
      multipart: { files: { name: 'notes.exe', mimeType: 'text/plain', buffer: Buffer.from('x') } },
    });

    expectStatus(reply, 400);
  });

  test(`${id('Q', 14)} the statement, template and package download`, async ({ api, make }) => {
    const q = await created(api, make);
    const token = q.admin.token;

    const pdf = await api.get(`${q.one}/statement.pdf`, { token });
    expectStatus(pdf, 200);
    expect(pdf.text.startsWith('%PDF')).toBe(true);
    for (const path of ['/question-bank/package-template.zip', `${q.one}/package.zip`]) {
      const zip = await api.get(path, { token });
      expectStatus(zip, 200);
      expect(zip.text.startsWith(ZIP)).toBe(true);
    }
  });

  test(`${id('Q', 15)} a statement upload that is not a PDF is refused`, async ({ api, make }) => {
    const q = await created(api, make);

    const reply = await api.call('PUT', `${q.one}/statement-pdf`, {
      token: q.admin.token, params: { version: q.question.version },
      multipart: { file: { name: 's.pdf', mimeType: 'application/pdf', buffer: Buffer.from('<html>') } },
    });

    expectStatus(reply, 400);
  });

  test(`${id('Q', 16)} a package that is not a zip is refused`, async ({ api, make }) => {
    const b = await bank(api, make);

    const reply = await api.post(`${b.url}/import`, {
      token: b.admin.token, data: Buffer.from('not a zip'), headers: { 'Content-Type': 'application/zip' },
    });

    expectStatus(reply, 400);
  });

  test(`${id('Q', 17)} students and other admins cannot reach a question`, async ({ api, make }) => {
    const q = await created(api, make);
    const outsider = await make.signedIn('ADMIN');
    for (const token of [await make.token(q.student), outsider.token]) {
      for (const path of [q.url, q.one, `${q.one}/package.zip`, `${q.one}/statement.pdf`]) {
        const reply = await api.get(path, { token });
        expect([403, 404], path).toContain(reply.status);
      }
    }
  });

  test(`${id('Q', 18)} a TA writes questions only once allowed`, async ({ api, make }) => {
    const b = await bank(api, make);
    const ta = await make.signedIn();
    await api.post(`${b.base}/tas`, { token: b.admin.token, data: { username: ta.username } });

    const before = await api.post(b.url, { token: ta.token, data: question() });
    expectStatus(await api.put(`${b.base}/ta-questions`, { token: b.admin.token, data: { allowed: true } }), 200);
    const after = await api.post(b.url, { token: ta.token, data: question() });

    expectStatus(before, 403);
    expectStatus(after, 201);
  });
});

test.describe('Lab assignments', () => {
  const lab = (overrides: Record<string, unknown> = {}) => ({
    title: unique('Lab'), opensAt: minutesFromNow(-10), dueAt: minutesFromNow(600), countEarlierSolves: false,
    problems: [{ link: 'https://codeforces.com/problemset/problem/1700/A', marks: 10 }], ...overrides,
  });

  test(`${id('L', 1)} create, show to the student, and delete`, async ({ api, make }) => {
    const { admin, student, base } = await staffed(make);
    const token = admin.token;
    const request = lab();

    const made = await api.post(`${base}/labs`, { token, data: request });
    expectStatus(made, 200, 201);
    const labId = made.body.data.labId;
    const mine = await api.get('/labs/mine', { token: await make.token(student) });
    expect(mine.body.data.labs.map((l: any) => l.title)).toEqual([request.title]);
    expectStatus(await api.get(`${base}/labs/${labId}/progress`, { token }), 200);
    const marks = await api.get(`${base}/labs/${labId}/marks.xlsx`, { token });
    expect(marks.text.startsWith(ZIP)).toBe(true);

    expectStatus(await api.delete(`${base}/labs/${labId}`, { token }), 200);
    expectStatus(await api.get(`${base}/labs/${labId}`, { token }), 404);
  });

  test(`${id('L', 2)} another classroom's student does not see it`, async ({ api, make }) => {
    const mine = await staffed(make);
    const other = await staffed(make);
    await api.post(`${mine.base}/labs`, { token: mine.admin.token, data: lab() });

    const reply = await api.get('/labs/mine', { token: await make.token(other.student) });

    expect(reply.body.data.labs).toEqual([]);
  });

  test(`${id('L', 3)} a lab is not reachable through another classroom`, async ({ api, make }) => {
    const mine = await staffed(make);
    const other = await staffed(make);
    const made = await api.post(`${mine.base}/labs`, { token: mine.admin.token, data: lab() });

    expectStatus(await api.get(`${other.base}/labs/${made.body.data.labId}`, { token: other.admin.token }), 404);
  });

  for (const [n, what, change] of [
    [4, 'no title', { title: ' ' }],
    [5, 'no problems', { problems: [] }],
    [6, 'a deadline before it opens', { opensAt: minutesFromNow(100), dueAt: minutesFromNow(50) }],
    [7, 'negative marks', { problems: [{ link: '1700A', marks: -1 }] }],
    [8, 'more than 1000 marks', { problems: [{ link: '1700A', marks: 1001 }] }],
    [9, 'a link to another site', { problems: [{ link: 'https://evil.example/problem/1', marks: 1 }] }],
    [10, 'a javascript: link', { problems: [{ link: 'javascript:alert(1)', marks: 1 }] }],
    [12, 'a problem Codeforces does not have', { problems: [{ link: '9999Z', marks: 1 }] }],
  ] as const) {
    test(`${id('L', n)} a lab with ${what} is refused`, async ({ api, make }) => {
      const { admin, base } = await staffed(make);

      const reply = await api.post(`${base}/labs`, { token: admin.token, data: lab(change) });

      expect(reply.status, reply.text).toBeGreaterThanOrEqual(400);
      expect(reply.status, reply.text).toBeLessThan(500);
      expect((await api.get(`${base}/labs`, { token: admin.token })).body.data).toEqual([]);
    });
  }
});

test.describe('Lab lists', () => {
  // OPEN FINDING. LabRequest declares List<@Valid ProblemInput> without @NotNull, the same fault
  // BUG-024 fixed for examinations.
  test(`${id('L', 11)} a null problem is refused, not a crash`,
    finding('a null entry in a lab\'s problem list causes a 500'), async ({ api, make }) => {
      test.fail();
      const { admin, base } = await staffed(make);

      const reply = await api.post(`${base}/labs`, {
        token: admin.token,
        data: {
          title: unique('Lab'), opensAt: minutesFromNow(-10), dueAt: minutesFromNow(600),
          countEarlierSolves: false, problems: [null],
        },
      });

      expectStatus(reply, 400);
    });
});

test.describe('Contest file rules', () => {
  async function upcoming(make: Factory) {
    const base = await staffed(make);
    const { eventId } = await make.event(base.room.classroomId);
    const [{ external_id }] = query<{ external_id: string }>(
      `SELECT external_id FROM group_contests WHERE contest_id = :'e'`, { e: eventId });
    return { ...base, eventId, rule: `/admin/contest-files/DOMJUDGE/${external_id}` };
  }

  test(`${id('F', 1)} an admin sets and clears the rule for their contest`, async ({ api, make }) => {
    const { admin, rule } = await upcoming(make);

    const set = await api.put(rule, { token: admin.token, data: { enabled: false, note: 'closed book' } });
    expectStatus(set, 200);
    expect(set.body.data).toMatchObject({ enabled: false, note: 'closed book' });
    expectStatus(await api.delete(rule, { token: admin.token }), 200);
  });

  test(`${id('F', 2)} another admin cannot`, async ({ api, make }) => {
    const { rule } = await upcoming(make);
    const outsider = await make.signedIn('ADMIN');

    const reply = await api.put(rule, { token: outsider.token, data: { enabled: true } });

    expect([400, 403, 404]).toContain(reply.status);
  });

  test(`${id('F', 3)} the rule is fixed once the contest has started`, async ({ api, make }) => {
    const { admin, room, request } = await (async () => {
      const base = await staffed(make);
      const made = await make.event(base.room.classroomId,
        { startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60) });
      expectStatus(await make.lifecycle(made.eventId, 'SCHEDULED'), 200);
      return { ...base, request: made.request };
    })();

    const reply = await api.put(`/admin/contest-files/DOMJUDGE/${room.classroomId}~${request.externalId}`,
      { token: admin.token, data: { enabled: true } });

    expectStatus(reply, 400);
    expect(reply.body.message).toContain('started');
  });

  test(`${id('F', 4)} an ordinary admin cannot move the deployment default`, async ({ api, make }) => {
    const admin = await make.signedIn('ADMIN');

    expectStatus(await api.put('/admin/contest-files/default',
      { token: admin.token, data: { enabled: false } }), 403);
  });
});

test.describe('New accounts stay inside their rank', () => {
  for (const [n, role] of [[1, 'SUPER_ADMIN'], [2, 'super_admin'], [3, ' Super_Admin ']] as const) {
    test(`${id('K', n)} not even the super admin can create "${role}"`, async ({ api, superAdmin }) => {
      const username = unique('top');

      expectStatus(await api.post('/admin/users', {
        token: superAdmin.token,
        data: { username, email: `${username}@e2e.test`, password: strongPassword(), role },
      }), 400);
      expect(userByUsername(username)).toBeUndefined();
    });
  }

  test(`${id('K', 4)} creating an account is audited without its password`, async ({ api, superAdmin }) => {
    const username = unique('aud');
    const password = strongPassword();
    const reply = await api.post('/admin/users', {
      token: superAdmin.token, data: { username, email: `${username}@e2e.test`, password },
    });

    await expect.poll(() => auditRows('ADMIN_USER_CREATED', String(reply.body.data.userId)).length).toBe(1);
    expect(auditRows('ADMIN_USER_CREATED', String(reply.body.data.userId))[0].row).not.toContain(password);
  });
});
