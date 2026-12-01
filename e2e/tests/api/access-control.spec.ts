import { decodeJwt, expectStatus, forgeJwt, type Method } from '../../support/api';
import { minutesFromNow, strongPassword, unique } from '../../support/data';
import { query, userByUsername } from '../../support/db';
import { expect, finding, regression, test } from '../../support/fixtures';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const id = (n: number) => `TC-ACL-${String(n).padStart(2, '0')}`;

const SIGNED_IN_ONLY: Array<[Method, string]> = [
  ['GET', '/users/me'],
  ['PUT', '/users/me'],
  ['GET', '/users/dashboard'],
  ['GET', '/files'],
  ['GET', '/exams'],
  ['GET', '/groups'],
  ['GET', '/analytics/overview'],
  ['GET', '/roadmaps/current'],
  ['GET', '/submissions/recent'],
  ['GET', '/question-bank/classrooms'],
  ['POST', '/auth/change-password'],
  ['GET', '/admin/users'],
  ['GET', '/admin/audit'],
  ['POST', '/admin/classrooms'],
];

const CONSOLE_ONLY: Array<[Method, string]> = [
  ['GET', '/admin/overview'],
  ['GET', '/admin/users'],
  ['GET', '/admin/users/1'],
  ['POST', '/admin/users'],
  ['PUT', '/admin/users/1/active'],
  ['POST', '/admin/users/1/password'],
  ['GET', '/admin/audit'],
  ['GET', '/admin/classrooms'],
  ['GET', '/admin/groups'],
  ['GET', '/admin/events'],
  ['GET', '/admin/contest-files'],
];

const SUPER_ONLY: Array<[Method, string, unknown?]> = [
  ['PUT', '/admin/users/{victim}/role', { role: 'ADMIN' }],
  ['DELETE', '/admin/users/{victim}'],
  ['POST', '/admin/classrooms', { name: 'x', domjudgeUrl: 'http://127.0.0.1:1/x' }],
  ['POST', '/admin/classrooms/{room}/archive'],
  ['POST', '/admin/classrooms/{room}/staff', { userId: 1 }],
  ['DELETE', '/admin/classrooms/{room}/staff/1'],
];

test.describe('Unauthenticated access', () => {
  SIGNED_IN_ONLY.forEach(([method, path], i) => {
    test(`${id(i + 1)} ${method} ${path} without a token is 401`, async ({ api }) => {
      const reply = await api.call(method, path, { data: method === 'GET' ? undefined : {} });
      expectStatus(reply, 401);
      expect(reply.body.code).toBe('UNAUTHORIZED');
    });
  });
});

test.describe('An ordinary user on the admin API', () => {
  CONSOLE_ONLY.forEach(([method, path], i) => {
    test(`${id(i + 20)} ${method} ${path} as USER is 403`, async ({ api, make }) => {
      const user = await make.signedIn();
      expectStatus(await api.call(method, path, {
        token: user.token, data: method === 'GET' ? undefined : {},
      }), 403);
    });
  });

  test(`${id(31)} a percent-encoded admin path does not get round the check`, async ({ api, make }) => {
    const user = await make.signedIn();
    const reply = await api.get('/api/v1/%61dmin/users', { token: user.token });
    expect([400, 403, 404]).toContain(reply.status);
  });
});

test.describe('An ordinary admin and super-admin actions', () => {
  SUPER_ONLY.forEach(([method, path, data], i) => {
    test(`${id(i + 40)} ${method} ${path} as ADMIN is 403`, async ({ api, make }) => {
      const admin = await make.signedIn('ADMIN');
      const room = await make.classroom(admin);
      const victim = await make.user();
      // Enrolled, so the refusal is about rank.
      expectStatus(await api.post(`/admin/classrooms/${room.classroomId}/members`, {
        token: admin.token, data: { userId: victim.userId },
      }), 200);
      const url = path.replace('{victim}', String(victim.userId))
        .replace('{room}', String(room.classroomId));

      expectStatus(await api.call(method, url, { token: admin.token, data }), 403);
      expect(userByUsername(victim.username)!.role).toBe('USER');
    });
  });

  test(`${id(46)} an admin can create a user but not another admin`, async ({ api, make }) => {
    const admin = await make.signedIn('ADMIN');
    const account = (role: string) => {
      const username = unique('by');
      return { username, email: `${username}@e2e.test`, password: strongPassword(), role };
    };
    const user = account('USER');
    const peer = account('ADMIN');

    expectStatus(await api.post('/admin/users', { token: admin.token, data: user }), 201);
    expectStatus(await api.post('/admin/users', { token: admin.token, data: peer }), 403);

    expect(userByUsername(user.username)).toBeDefined();
    expect(userByUsername(peer.username)).toBeUndefined();
  });

  test(`${id(47)} an admin cannot rename, deactivate or re-password a peer`, async ({ api, make }) => {
    const admin = await make.signedIn('ADMIN');
    const peer = await make.user('ADMIN');
    const room = await make.classroom(admin, peer);
    await api.post(`/admin/classrooms/${room.classroomId}/members`, {
      token: admin.token, data: { userId: peer.userId },
    });
    const before = userByUsername(peer.username)!;

    for (const [method, path, data] of [
      ['PUT', `/admin/users/${peer.userId}`, { email: `${unique('taken')}@e2e.test` }],
      ['PUT', `/admin/users/${peer.userId}/active`, { active: false }],
      ['POST', `/admin/users/${peer.userId}/password`, { password: strongPassword() }],
      ['POST', `/admin/users/${peer.userId}/revoke-sessions`, {}],
    ] as Array<[Method, string, unknown]>) {
      expectStatus(await api.call(method, path, { token: admin.token, data }), 403);
    }

    expect(userByUsername(peer.username)).toEqual(before);
  });
});

test.describe('One admin and another admin’s classroom', () => {
  const attempts: Array<[string, Method, (c: Fixture) => string, ((c: Fixture) => unknown)?]> = [
    ['read the classroom', 'GET', c => `/admin/classrooms/${c.room}`],
    ['list its students', 'GET', c => `/admin/classrooms/${c.room}/members`],
    ['download its report', 'GET', c => `/admin/classrooms/${c.room}/report.xlsx`],
    ['enrol somebody', 'POST', c => `/admin/classrooms/${c.room}/members`, c => ({ userId: c.student })],
    ['read its team', 'GET', c => `/admin/groups/${c.team}`],
    ['rename its team', 'PUT', c => `/admin/groups/${c.team}`, () => ({ name: 'taken over' })],
    ['read its examination', 'GET', c => `/admin/events/${c.event}`],
    ['delete its examination', 'DELETE', c => `/admin/events/${c.event}`],
    ['publish its examination', 'PUT', c => `/admin/events/${c.event}/lifecycle`,
      () => ({ lifecycle: 'SCHEDULED' })],
    ['read its candidates’ passwords', 'GET', c => `/admin/events/${c.event}/passwords/candidates`],
    ['create a team in it', 'POST', () => '/admin/groups',
      c => ({ name: unique('intruder'), classroomId: c.room })],
  ];
  interface Fixture { room: number; team: number; event: number; student: number }

  attempts.forEach(([what, method, path, data], i) => {
    test(`${id(i + 50)} another admin cannot ${what}`, async ({ api, make }) => {
      const room = await make.classroom();
      const student = await make.user();
      const team = await make.team(room.classroomId, [student]);
      const { eventId } = await make.event(room.classroomId, { teamIds: [team.groupId] });
      const outsider = await make.signedIn('ADMIN');
      const ids = { room: room.classroomId, team: team.groupId, event: eventId, student: student.userId };

      const reply = await api.call(method, path(ids), { token: outsider.token, data: data?.(ids) });

      expectStatus(reply, 403);
    });
  });

  test(`${id(62)} an unrelated account is reported as missing, not forbidden`, async ({ api, make }) => {
    const outsider = await make.signedIn('ADMIN');
    const stranger = await make.user();

    expectStatus(await api.get(`/admin/users/${stranger.userId}`, { token: outsider.token }), 404);
  });

  test(`${id(63)} enrolling a stranger does not give an admin their password`, async ({ api, make }) => {
    const admin = await make.signedIn('ADMIN');
    const ownRoom = await make.classroom(admin);
    const otherRoom = await make.classroom();
    const student = await make.user();
    await make.team(otherRoom.classroomId, [student]);
    expectStatus(await api.post(`/admin/classrooms/${ownRoom.classroomId}/members`, {
      token: admin.token, data: { userId: student.userId },
    }), 200);

    expectStatus(await api.post(`/admin/users/${student.userId}/password`, {
      token: admin.token, data: { password: strongPassword() },
    }), 403);
    expectStatus(await api.login(student.username, student.password), 200);
  });
});

test.describe('Accounts a super admin made', () => {
  // OPEN FINDING. Only a super admin creates classrooms, and so owns them, which makes the super
  // admin "staff they work with" for every admin. An admin can then enrol an account the super
  // admin made, and take it over. test.fail() reports this once the application refuses it.
  test(`${id(64)} enrolling one does not let an admin re-password it`,
    finding('a classroom admin can take over an unenrolled account made by the super admin'),
    async ({ api, make }) => {
      test.fail();
      const admin = await make.signedIn('ADMIN');
      const room = await make.classroom(admin);
      // Made by the super admin, and in nobody's classroom yet.
      const stranger = await make.user();
      expectStatus(await api.post(`/admin/classrooms/${room.classroomId}/members`, {
        token: admin.token, data: { userId: stranger.userId },
      }), 200);

      const reply = await api.post(`/admin/users/${stranger.userId}/password`, {
        token: admin.token, data: { password: strongPassword() },
      });

      expectStatus(reply, 403);
    });
});

test.describe('Forged and revoked tokens', () => {
  const claimsFor = (token: string) => decodeJwt(token);

  test(`${id(70)} an unsigned token (alg none) is refused`, async ({ api, make }) => {
    const user = await make.signedIn();
    const forged = forgeJwt({ ...claimsFor(user.token), role: 'SUPER_ADMIN' }, { alg: 'none' });
    expectStatus(await api.get('/admin/users', { token: forged }), 401);
  });

  test(`${id(71)} a token signed with another key is refused`, async ({ api, make }) => {
    const user = await make.signedIn();
    const forged = forgeJwt({ ...claimsFor(user.token), role: 'SUPER_ADMIN' },
      { secret: 'guessed-secret-guessed-secret-guessed-secret' });
    expectStatus(await api.get('/admin/users', { token: forged }), 401);
  });

  test(`${id(72)} editing the role inside a real token breaks it`, async ({ api, make }) => {
    const user = await make.signedIn();
    const [head, , signature] = user.token.split('.');
    const payload = Buffer.from(JSON.stringify({ ...claimsFor(user.token), role: 'SUPER_ADMIN' }))
      .toString('base64url');
    expectStatus(await api.get('/admin/users', { token: `${head}.${payload}.${signature}` }), 401);
  });

  test(`${id(73)} an expired token is refused even when correctly signed`, async ({ api, make }) => {
    const user = await make.signedIn();
    const past = Math.floor(Date.now() / 1000) - 3600;
    const expired = forgeJwt({ ...claimsFor(user.token), iat: past - 60, exp: past });
    expectStatus(await api.get('/users/me', { token: expired }), 401);
  });

  test(`${id(74)} deactivating an account ends its live session`, async ({ api, make, superAdmin }) => {
    const user = await make.signedIn();
    await sleep(2_100);
    await api.put(`/admin/users/${user.userId}/active`, {
      token: superAdmin.token, data: { active: false },
    });
    expectStatus(await api.get('/users/me', { token: user.token }), 401);
  });

  test(`${id(75)} demoting an admin ends their console access at once`, async ({ api, make, superAdmin }) => {
    const admin = await make.signedIn('ADMIN');
    expectStatus(await api.get('/admin/users', { token: admin.token }), 200);
    await sleep(2_100);

    await api.put(`/admin/users/${admin.userId}/role`, {
      token: superAdmin.token, data: { role: 'USER' },
    });

    expectStatus(await api.get('/admin/users', { token: admin.token }), 401);
    expectStatus(await api.get('/admin/users', { token: await make.token(admin) }), 403);
  });
});

test.describe('Other people’s records', () => {
  test(`${id(80)} one user cannot read, download, rename or delete another's file`, async ({ api, make }) => {
    const owner = await make.signedIn();
    const other = await make.signedIn();
    const upload = await api.post('/files', {
      token: owner.token,
      multipart: { file: { name: 'secret.cpp', mimeType: 'text/plain', buffer: Buffer.from('int x;') } },
    });
    expectStatus(upload, 200);
    const fileId = upload.body.data.id;

    expectStatus(await api.get(`/files/${fileId}`, { token: other.token }), 404);
    expectStatus(await api.get(`/files/${fileId}/download`, { token: other.token }), 404);
    expectStatus(await api.patch(`/files/${fileId}`, {
      token: other.token, data: { name: 'mine.cpp' },
    }), 404);
    expectStatus(await api.delete(`/files/${fileId}`, { token: other.token }), 404);
    expectStatus(await api.get(`/files/${fileId}`, { token: owner.token }), 200);
  });

  test(`${id(81)} an examination is invisible to somebody not assigned to it`, async ({ api, make }) => {
    const exam = await make.examWithCandidate({
      startsAt: minutesFromNow(600), endsAt: minutesFromNow(690),
    });
    const outsider = await make.signedIn();

    for (const path of ['', '/submissions', '/leaderboard']) {
      expectStatus(await api.get(`/exams/${exam.eventId}${path}`, { token: outsider.token }), 404);
    }
  });

  test(`${id(82)} a draft examination is invisible to its own candidates`, async ({ api, make }) => {
    const student = await make.signedIn();
    const room = await make.classroom();
    const { eventId } = await make.event(room.classroomId, { userIds: [student.userId] });

    expectStatus(await api.get(`/exams/${eventId}`, { token: student.token }), 404);
    const mine = await api.get('/exams', { token: student.token });
    expect(mine.body.data.map((e: any) => e.eventId)).not.toContain(eventId);
  });

  test(`${id(83)} nobody can change a roadmap skill, their own or another's`,
    regression('BUG-023'), async ({ api, make }) => {
      const owner = await make.signedIn();
      const other = await make.signedIn();
      expectStatus(await api.get('/roadmaps/current', { token: owner.token }), 200);
      const [node] = query<{ node_id: number; status: string }>(
        `SELECT node_id, status FROM roadmap_nodes WHERE user_id = :'id' ORDER BY node_id LIMIT 1`,
        { id: owner.userId });

      for (const token of [owner.token, other.token]) {
        const reply = await api.patch(`/roadmaps/nodes/${node.node_id}`, {
          token, params: { status: 'COMPLETED' },
        });
        // The route no longer exists.
        expect([404, 405]).toContain(reply.status);
      }

      expect(query<{ status: string }>(`SELECT status FROM roadmap_nodes WHERE node_id = :'n'`,
        { n: node.node_id })[0].status).toBe(node.status);
    });
});

test.describe('Browser-facing protections', () => {
  test(`${id(90)} another origin is not allowed to call the API`, async ({ api }) => {
    const reply = await api.post('/auth/login', {
      headers: { Origin: 'https://evil.example' },
      data: { identifier: 'x', password: 'y' },
    });
    expectStatus(reply, 403);
    expect(reply.headers['access-control-allow-origin']).toBeUndefined();
  });

  test(`${id(91)} responses forbid sniffing and framing`, async ({ api, make }) => {
    const user = await make.signedIn();
    const { headers } = await api.get('/users/me', { token: user.token });
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['cache-control']).toContain('no-store');
  });

  test(`${id(92)} deployment metrics are not open to ordinary users`, async ({ api, make }) => {
    const user = await make.signedIn();
    expectStatus(await api.get('/actuator/metrics', { token: user.token }), 403);
  });

  test(`${id(93)} errors do not disclose internals`, async ({ api, make }) => {
    const user = await make.signedIn();
    for (const reply of [
      await api.get('/no/such/route', { token: user.token }),
      await api.post('/auth/login', { data: '{broken', headers: { 'Content-Type': 'application/json' } }),
    ]) {
      expect([400, 404]).toContain(reply.status);
      expect(reply.text).not.toMatch(/at com\.|Exception|org\.springframework|SQL/);
    }
  });
});
