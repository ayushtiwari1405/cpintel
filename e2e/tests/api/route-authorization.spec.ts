// Every declared route, tried by each kind of caller who must be refused.
import { expectStatus } from '../../support/api';
import { minutesFromNow } from '../../support/data';
import { expect, test } from '../../support/fixtures';
import { address, declaredMappings, key, PUBLIC, routes, type Route } from '../../support/routes';

const protectedRoutes = routes.filter(r => !PUBLIC.has(key(r)));
const adminRoutes = protectedRoutes.filter(r => r.path.startsWith('/api/v1/admin/'));
const body = (route: Route) => route.method === 'GET' || route.method === 'DELETE' ? undefined : {};

test('TC-RTE-00 the route list is read completely from the controllers', () => {
  expect(routes.length).toBe(declaredMappings);
  expect(routes.length).toBeGreaterThan(150);
  expect(adminRoutes.length).toBeGreaterThan(80);
  // Each public route still exists, so the list above cannot silently go stale.
  expect(routes.map(key)).toEqual(expect.arrayContaining([...PUBLIC]));
});

test.describe('Signed out', () => {
  for (const route of protectedRoutes) {
    test(`TC-RTE-ANON ${key(route)} is 401`, async ({ api }) => {
      const reply = await api.call(route.method, address(route), { data: body(route) });

      expectStatus(reply, 401);
      expect(reply.body.code).toBe('UNAUTHORIZED');
    });
  }

  for (const [what, headers] of [
    ['an empty bearer token', { Authorization: 'Bearer ' }],
    ['a basic-auth header', { Authorization: `Basic ${Buffer.from('a:b').toString('base64')}` }],
    ['a token in the query string only', {}],
  ] as const) {
    test(`TC-RTE-ANON ${what} does not sign anybody in`, async ({ api, superAdmin }) => {
      expectStatus(await api.get('/users/me', {
        headers: { ...headers }, params: { access_token: superAdmin.token },
      }), 401);
    });
  }
});

test.describe('An ordinary user', () => {
  let token: string;
  test.beforeEach(async ({ make }) => { token = (await make.signedIn()).token; });

  for (const route of adminRoutes) {
    test(`TC-RTE-USER ${key(route)} is 403`, async ({ api }) => {
      expectStatus(await api.call(route.method, address(route), { token, data: body(route) }), 403);
    });
  }
});

test.describe('An admin and the super admin’s routes', () => {
  // Valid bodies, so the refusal is about rank rather than the request.
  const BODIES: Record<string, unknown> = {
    'POST /api/v1/admin/classrooms': { name: 'x', domjudgeUrl: 'http://127.0.0.1:1/x' },
    'POST /api/v1/admin/classrooms/{classroomId}/archive': {},
    'POST /api/v1/admin/classrooms/{classroomId}/restore': {},
    'POST /api/v1/admin/classrooms/{classroomId}/staff': { userId: 1 },
    'DELETE /api/v1/admin/classrooms/{classroomId}/staff/{userId}': undefined,
    'PUT /api/v1/admin/contest-files/default': { enabled: true },
    'DELETE /api/v1/admin/contest-files/default': undefined,
    'PUT /api/v1/admin/users/{userId}/role': { role: 'ADMIN' },
    'DELETE /api/v1/admin/users/{userId}': undefined,
  };
  const superRoutes = routes.filter(r => r.superOnly);

  test('TC-RTE-SUPER-00 the super admin routes are the expected ones', () => {
    expect(superRoutes.map(key).sort()).toEqual(Object.keys(BODIES).sort());
  });

  for (const route of superRoutes) {
    test(`TC-RTE-SUPER ${key(route)} as ADMIN is 403`, async ({ api, make }) => {
      const admin = await make.signedIn('ADMIN');
      const room = await make.classroom(admin);
      const other = await make.user();
      // Enrolled, so that the account is visible and the refusal is about rank.
      expectStatus(await api.post(`/admin/classrooms/${room.classroomId}/members`, {
        token: admin.token, data: { userId: other.userId },
      }), 200);

      expectStatus(await api.call(route.method,
        address(route, { classroomId: room.classroomId, userId: other.userId }),
        { token: admin.token, data: BODIES[key(route)] }), 403);
    });
  }
});

test.describe('An admin of another classroom', () => {
  // Routes naming a classroom, a team or an event that is not theirs.
  const scoped = adminRoutes.filter(r => !r.superOnly
    && /\{(classroomId|groupId|eventId)\}/.test(r.path));

  test('TC-RTE-OTHER-00 there are scoped routes to check', () => {
    expect(scoped.length).toBeGreaterThan(50);
  });

  test('TC-RTE-OTHER every classroom, team and event route refuses them', async ({ api, make }) => {
    const room = await make.classroom();
    const student = await make.user();
    const team = await make.team(room.classroomId, [student]);
    const { eventId } = await make.event(room.classroomId, { teamIds: [team.groupId] });
    const outsider = await make.signedIn('ADMIN');
    const values = {
      classroomId: room.classroomId, groupId: team.groupId, eventId, userId: student.userId,
      teamId: team.groupId,
    };

    for (const route of scoped) {
      const reply = await api.call(route.method, address(route, values),
        { token: outsider.token, data: body(route) });
      // 400 where the body is validated before ownership is looked at; never success.
      expect.soft([400, 403, 404, 415], `${key(route)} answered ${reply.status}: ${reply.text.slice(0, 200)}`)
        .toContain(reply.status);
    }
  });
});

test.describe('A candidate during their examination', () => {
  // What ExamModeFilter lets an examination session reach.
  const allowed = (route: Route) => /^\/api\/v1\/(auth\/(logout|refresh)$|exams(\/\{examId\}.*)?$|run(\/.*)?$|compete\/)/.test(route.path)
    || route.method === 'GET' && /^\/api\/v1\/(users\/me$|submissions\/|groups\/contests\/active$|practice\/cf-session$)/.test(route.path);

  test('TC-RTE-EXAM an examination session reaches nothing outside its paper', async ({ api, make }) => {
    const exam = await make.examWithCandidate({ startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60) });
    const token = await make.sitting(exam);

    for (const route of protectedRoutes.filter(r => !allowed(r))) {
      const reply = await api.call(route.method, address(route), { token, data: body(route) });
      expect.soft(reply.status, `${key(route)}: ${reply.text.slice(0, 200)}`).toBe(403);
    }
    for (const route of protectedRoutes.filter(r => r.path.includes('/exams/{examId}'))) {
      const reply = await api.call(route.method, address(route, { examId: exam.eventId + 1 }),
        { token, data: body(route) });
      expect.soft(reply.status, `another paper, ${key(route)}`).toBe(403);
    }
    expectStatus(await api.get(`/exams/${exam.eventId}`, { token }), 200);
  });

  test('TC-RTE-LOCK an ordinary session is shut out while the paper runs', async ({ api, make }) => {
    // The token is issued first; the paper then starts around it.
    const student = await make.signedIn();
    const room = await make.classroom();
    const { eventId } = await make.event(room.classroomId, {
      startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60), userIds: [student.userId],
    });
    expectStatus(await make.lifecycle(eventId, 'SCHEDULED'), 200);
    const { token } = student;
    await expect.poll(async () => (await api.get('/users/me', { token })).status,
      { timeout: 45_000, intervals: [3_000] }).toBe(401);

    for (const route of protectedRoutes.filter(r => r.path !== '/api/v1/auth/logout'
      && !r.path.startsWith('/api/v1/admin/'))) {
      const reply = await api.call(route.method, address(route, { examId: eventId }),
        { token, data: body(route) });
      expect.soft(reply.status, key(route)).toBe(401);
      expect.soft(reply.body?.code, key(route)).toBe('EXAM_IN_PROGRESS');
    }
  });
});
