// Identical requests sent at once.
import { refreshCookie, type Reply } from '../../support/api';
import { strongPassword, unique } from '../../support/data';
import { query } from '../../support/db';
import { regression, expect, test } from '../../support/fixtures';
import { waitForResetToken } from '../../support/mailbox';

const id = (n: number) => `TC-CON-${String(n).padStart(2, '0')}`;
const PARALLEL = 8;
const burst = (send: (i: number) => Promise<Reply>) =>
  Promise.all(Array.from({ length: PARALLEL }, (_, i) => send(i)));
const statuses = (replies: Reply[]) => replies.map(r => r.status).sort();

test(`${id(1)} one username created in ${PARALLEL} spellings at once exists once`,
  regression('BUG-001'), async ({ api, superAdmin }) => {
    const stem = unique('race');
    // Same name, a different letter capitalised in each request.
    const replies = await burst(i => {
      const username = stem.slice(0, i) + stem.charAt(i).toUpperCase() + stem.slice(i + 1);
      return api.post('/admin/users', {
        token: superAdmin.token,
        data: { username, email: `${stem}${i}@e2e.test`, password: strongPassword() },
      });
    });

    expect(query(`SELECT 1 FROM users WHERE lower(username) = :'u'`, { u: stem })).toHaveLength(1);
    expect(replies.filter(r => r.status >= 500)).toEqual([]);
    expect(replies.filter(r => r.status === 201)).toHaveLength(1);
  });

test(`${id(2)} an admin creating one account ${PARALLEL} times at once gets conflicts, not errors`,
  regression('BUG-007'), async ({ api, superAdmin }) => {
    const username = unique('race');
    const account = { username, email: `${username}@e2e.test`, password: strongPassword() };

    const replies = await burst(() => api.post('/admin/users', {
      token: superAdmin.token, data: account,
    }));

    expect(statuses(replies)).toEqual([201, ...Array(PARALLEL - 1).fill(409)]);
  });

test(`${id(3)} a team created 24 times at once exists once`,
  async ({ api, make, superAdmin }) => {
    const room = await make.classroom();
    const name = unique('team');

    await Promise.all(Array.from({ length: 24 }, () => api.post('/admin/groups', {
      token: superAdmin.token, data: { name, classroomId: room.classroomId },
    })));

    expect(query(`SELECT 1 FROM contest_groups WHERE classroom_id = :'c'`, { c: room.classroomId }))
      .toHaveLength(1);
  });

test(`${id(4)} one member added to a team 24 times at once joins once, without errors`,
  regression('BUG-007'), async ({ api, make, superAdmin }) => {
    const student = await make.user();
    const team = await make.team((await make.classroom()).classroomId);

    const replies = await Promise.all(Array.from({ length: 24 }, () =>
      api.post(`/admin/groups/${team.groupId}/members`, {
        token: superAdmin.token, data: { userId: student.userId },
      })));

    expect(query(`SELECT 1 FROM group_members WHERE group_id = :'g'`, { g: team.groupId }))
      .toHaveLength(1);
    expect(statuses(replies).filter(s => s >= 500)).toEqual([]);
  });

test(`${id(5)} one refresh token used ${PARALLEL} times at once yields one new session`,
  regression('BUG-026'), async ({ api, make }) => {
    const user = await make.user();
    const cookie = refreshCookie(await api.login(user.username, user.password));

    const replies = await burst(() => api.post('/auth/refresh', { headers: { Cookie: cookie } }));

    // Inside the grace period a retired token is answered with its one successor, or refused.
    const granted = replies.filter(r => r.status === 200);
    expect(granted.length).toBeGreaterThanOrEqual(1);
    expect(replies.filter(r => r.status !== 200 && r.status !== 401)).toEqual([]);
    expect(new Set(granted.map(refreshCookie)).size).toBe(1);
    expect(query(`SELECT 1 FROM refresh_tokens WHERE user_id = :'u' AND NOT revoked`,
      { u: user.userId })).toHaveLength(1);
  });

test(`${id(6)} one reset link used ${PARALLEL} times at once works once`, async ({ api, make }) => {
  const user = await make.user();
  await api.post('/auth/forgot-password', { data: { email: user.email } });
  const token = await waitForResetToken(user.email);

  const replies = await burst(() => api.post('/auth/reset-password', {
    data: { token, newPassword: strongPassword() },
  }));

  expect(replies.filter(r => r.status === 200)).toHaveLength(1);
});
