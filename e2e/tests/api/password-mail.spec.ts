// Mailing issued passwords from the password sheets.
import fs from 'node:fs';
import { expectStatus } from '../../support/api';
import { auditRows } from '../../support/audit';
import { minutesFromNow, strongPassword, unique } from '../../support/data';
import { stackEnv } from '../../support/env';
import { expect, regression, test } from '../../support/fixtures';
import type { Account } from '../../support/factory';
import { mailTo, waitForMail } from '../../support/mailbox';

const id = (group: string, n: number) => `TC-MAIL-${group}-${String(n).padStart(2, '0')}`;

const message = (user: Pick<Account, 'userId' | 'password'>, overrides: Record<string, unknown> = {}) => ({
  userId: user.userId,
  password: user.password,
  subject: 'Your CPIntel account',
  lines: [
    { heading: true, spans: [{ text: 'Welcome', style: 'REGULAR' }] },
    { heading: false, spans: [{ text: '', style: 'REGULAR' }] },
    {
      heading: false,
      spans: [{ text: 'Password: ', style: 'BOLD' }, { text: user.password, style: 'PASSWORD' }],
    },
  ],
  ...overrides,
});

test.describe('Account passwords', () => {
  const send = (api: import('../../support/api').Api, token: string, ...messages: unknown[]) =>
    api.post('/admin/users/password-mail', { token, data: { messages } });

  test(`${id('A', 1)} the console is told that mail is set up, and from whom`, async ({ api, make }) => {
    const admin = await make.signedIn('ADMIN');

    const reply = await api.get('/admin/users/password-mail', { token: admin.token });

    expectStatus(reply, 200);
    expect(reply.body.data).toMatchObject({ configured: true });
    expect(reply.body.data.from).toContain(stackEnv().mailFrom);
  });

  test(`${id('A', 2)} an issued password goes to the account's address, as text and HTML`,
    regression('mail with two bodies (411ce98)'), async ({ api, make, superAdmin }) => {
      const user = await make.user();

      const reply = await send(api, superAdmin.token, message(user));

      expectStatus(reply, 200);
      expect(reply.body.data).toEqual([{ userId: user.userId, sent: true, error: null }]);
      const mail = await waitForMail(user.email);
      expect(mail.to).toEqual([user.email]);
      expect(mail.from).toBe(stackEnv().mailFrom);
      expect(mail.subject).toBe('Your CPIntel account');
      expect(mail.text).toContain(`Password: ${user.password}`);
      expect(mail.html).toMatch(/font-weight:bold">Welcome</);
      expect(mail.html).toContain('<strong>Password: </strong>');
      expect(mail.html).toMatch(new RegExp(`<code[^>]*>${user.password}</code>`));
    });

  test(`${id('A', 3)} markup in the message arrives as text`, async ({ api, make, superAdmin }) => {
    const user = await make.user();
    const markup = '<script>alert("x")</script><a href="http://evil.example">here</a>';

    expectStatus(await send(api, superAdmin.token, message(user, {
      lines: [{ heading: false, spans: [{ text: markup, style: 'REGULAR' }] },
        { heading: false, spans: [{ text: markup, style: 'PASSWORD' }] }],
    })), 200);

    const mail = await waitForMail(user.email);
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).not.toContain('<a href');
    expect(mail.html).toContain('&lt;script&gt;');
    expect(mail.text).toContain(markup);
  });

  test(`${id('A', 4)} text in other scripts survives the mail`, async ({ api, make, superAdmin }) => {
    const user = await make.user();
    const greeting = 'नमस्ते — Grüße ✓';

    expectStatus(await send(api, superAdmin.token, message(user, {
      subject: greeting, lines: [{ heading: false, spans: [{ text: greeting, style: 'REGULAR' }] }],
    })), 200);

    const mail = await waitForMail(user.email);
    expect(mail.subject).toBe(greeting);
    expect(mail.text.trim()).toBe(greeting);
  });

  test(`${id('A', 5)} an address in the request is ignored`, async ({ api, make, superAdmin }) => {
    const user = await make.user();
    const elsewhere = `${unique('elsewhere')}@e2e.test`;

    expectStatus(await send(api, superAdmin.token,
      message(user, { to: elsewhere, email: elsewhere, cc: elsewhere, bcc: elsewhere })), 200);

    await waitForMail(user.email);
    expect(mailTo(elsewhere)).toEqual([]);
  });

  test(`${id('A', 6)} each send is audited, and the password is stored and logged nowhere`,
    async ({ api, make, superAdmin }) => {
      const user = await make.user();

      await send(api, superAdmin.token, message(user));
      await waitForMail(user.email);

      await expect.poll(() => auditRows('ADMIN_PASSWORD_MAILED', String(user.userId)).length).toBe(1);
      const [entry] = auditRows('ADMIN_PASSWORD_MAILED', String(user.userId));
      expect(entry.user_id).toBe(superAdmin.userId);
      expect(entry.row).not.toContain(user.password);
      expect(fs.readFileSync(stackEnv().backendLog, 'utf8')).not.toContain(user.password);
    });

  test(`${id('A', 7)} a password that is not theirs is not sent`, async ({ api, make, superAdmin }) => {
    const user = await make.user();

    const reply = await send(api, superAdmin.token, message({ ...user, password: strongPassword() }));

    expectStatus(reply, 200);
    expect(reply.body.data[0]).toMatchObject({ sent: false, error: 'That is no longer their password.' });
    expect(mailTo(user.email)).toEqual([]);
    expect(auditRows('ADMIN_PASSWORD_MAILED', String(user.userId))).toEqual([]);
  });

  test(`${id('A', 8)} a password the owner chose can never be mailed or tested`,
    async ({ api, make, superAdmin }) => {
      const user = await make.signedIn();
      const own = strongPassword();
      expectStatus(await api.post('/auth/change-password', {
        token: user.token, data: { currentPassword: user.password, newPassword: own },
      }), 200);
      await waitForMail(user.email); // The notice of the change.

      // The right and a wrong guess are answered alike.
      for (const password of [own, 'a-wrong-guess']) {
        const reply = await send(api, superAdmin.token, message({ ...user, password }));
        expect(reply.body.data[0]).toMatchObject({
          sent: false, error: 'They have since set a password of their own.',
        });
      }
      expect(mailTo(user.email)).toHaveLength(1);
    });

  test(`${id('A', 9)} a password an admin sets can be mailed, and the older one cannot`,
    async ({ api, make, superAdmin }) => {
      const user = await make.user();
      const set = await api.post(`/admin/users/${user.userId}/password`, { token: superAdmin.token, data: {} });
      const issued: string = set.body.data.password;
      await waitForMail(user.email); // The notice, which carries no password.
      expect(mailTo(user.email)[0].text).not.toContain(issued);

      const old = await send(api, superAdmin.token, message(user));
      const current = await send(api, superAdmin.token, message({ ...user, password: issued }));

      expect(old.body.data[0].sent).toBe(false);
      expect(current.body.data[0].sent).toBe(true);
      expect((await waitForMail(user.email, 2)).text).toContain(issued);
    });

  test(`${id('A', 10)} a deactivated account is sent nothing`, async ({ api, make, superAdmin }) => {
    const user = await make.user();
    await api.put(`/admin/users/${user.userId}/active`, { token: superAdmin.token, data: { active: false } });

    const reply = await send(api, superAdmin.token, message(user));

    expect(reply.body.data[0]).toMatchObject({ sent: false, error: 'This account is deactivated.' });
    expect(mailTo(user.email)).toEqual([]);
  });

  test(`${id('A', 11)} a mailbox that refuses is reported and the others still sent`,
    async ({ api, make, superAdmin }) => {
      const good = await make.user();
      const username = unique('bounce');
      const bad = { username, email: `${username}@e2e.test`, password: strongPassword() };
      const created = await api.post('/admin/users', { token: superAdmin.token, data: bad });
      const badId: number = created.body.data.userId;

      const reply = await send(api, superAdmin.token,
        message({ userId: badId, password: bad.password }), message(good),
        message({ userId: 999999999, password: 'x' }));

      expectStatus(reply, 200);
      expect(reply.body.data.map((r: any) => [r.userId, r.sent])).toEqual(
        [[badId, false], [good.userId, true], [999999999, false]]);
      expect(reply.body.data[0].error).toBe('The mail server did not accept it.');
      expect(reply.text).not.toContain(bad.email);
      expect(auditRows('ADMIN_PASSWORD_MAILED', String(badId))).toEqual([]);
      await waitForMail(good.email);
    });

  const invalid: Array<[string, (user: Account) => unknown]> = [
    ['no messages', () => ({ messages: [] })],
    ['six messages', user => ({ messages: Array(6).fill(message(user)) })],
    ['a null message', () => ({ messages: [null] })],
    ['a line break in the subject', user => ({ messages: [message(user, { subject: 'Hi\r\nBcc: spy@e2e.test' })] })],
    ['a blank subject', user => ({ messages: [message(user, { subject: '  ' })] })],
    ['a 201 character subject', user => ({ messages: [message(user, { subject: 's'.repeat(201) })] })],
    ['no lines', user => ({ messages: [message(user, { lines: [] })] })],
    ['201 lines', user => ({ messages: [message(user, { lines: Array(201).fill({ heading: false, spans: [] }) })] })],
    ['a null line', user => ({ messages: [message(user, { lines: [null] })] })],
    ['a null span', user => ({ messages: [message(user, { lines: [{ heading: false, spans: [null] }] })] })],
    ['an unknown style', user => ({ messages: [message(user, { lines: [{ heading: false, spans: [{ text: 'x', style: 'HTML' }] }] })] })],
    ['a 2001 character span', user => ({ messages: [message(user, { lines: [{ heading: false, spans: [{ text: 'x'.repeat(2001), style: 'REGULAR' }] }] })] })],
    ['a blank password', user => ({ messages: [message(user, { password: '' })] })],
    ['no account', user => ({ messages: [message(user, { userId: null })] })],
    ['a NUL character in the text', user => ({ messages: [message(user, { subject: 'a\u0000b' })] })],
  ];
  invalid.forEach(([what, data], i) => {
    test(`${id('V', i + 1)} a request with ${what} is refused and sends nothing`,
      async ({ api, make, superAdmin }) => {
        const user = await make.user();

        const reply = await api.post('/admin/users/password-mail', { token: superAdmin.token, data: data(user) });

        expectStatus(reply, 400);
        expect(reply.text).not.toContain(user.password);
        expect(mailTo(user.email)).toEqual([]);
      });
  });

  test(`${id('P', 1)} an admin can mail the accounts they made`, async ({ api, make }) => {
    const admin = await make.signedIn('ADMIN');
    const account = { username: unique('own'), email: `${unique('own')}@e2e.test`, password: strongPassword() };
    const created = await api.post('/admin/users', { token: admin.token, data: account });
    const userId: number = created.body.data.userId;
    const room = await make.classroom(admin);
    await api.post(`/admin/classrooms/${room.classroomId}/members`, { token: admin.token, data: { userId } });

    const reply = await send(api, admin.token, message({ userId, password: account.password }));

    expect(reply.body.data[0].sent).toBe(true);
    await waitForMail(account.email);
  });

  for (const [n, what, role] of [[2, "another admin's", 'ADMIN'], [3, 'an unrelated person’s', 'USER']] as const) {
    test(`${id('P', n)} an admin cannot mail ${what} password`, async ({ api, make }) => {
      const admin = await make.signedIn('ADMIN');
      const target = await make.user(role);

      const reply = await send(api, admin.token, message(target));

      expectStatus(reply, 200);
      expect(reply.body.data[0].sent).toBe(false);
      expect(mailTo(target.email)).toEqual([]);
    });
  }

  // An account made by an admin the caller shares no classroom with.
  async function strangerOf(api: import('../../support/api').Api, make: import('../../support/factory').Factory) {
    const maker = await make.signedIn('ADMIN');
    const username = unique('far');
    const account = { username, email: `${username}@e2e.test`, password: strongPassword() };
    const created = await api.post('/admin/users', { token: maker.token, data: account });
    expectStatus(created, 201);
    return { ...account, userId: created.body.data.userId as number };
  }

  test(`${id('P', 4)} enrolling a stranger does not let an admin test their password`,
    async ({ api, make }) => {
      const admin = await make.signedIn('ADMIN');
      const room = await make.classroom(admin);
      const stranger = await strangerOf(api, make);
      expectStatus(await api.post(`/admin/classrooms/${room.classroomId}/members`, {
        token: admin.token, data: { userId: stranger.userId },
      }), 200);

      const right = await send(api, admin.token, message(stranger));
      const wrong = await send(api, admin.token, message({ ...stranger, password: 'a-wrong-guess' }));

      expect(right.body.data[0].sent).toBe(false);
      expect(right.body.data[0].error).toBe(wrong.body.data[0].error);
      expectStatus(await api.post(`/admin/users/${stranger.userId}/password`,
        { token: admin.token, data: {} }), 403);
      expect(mailTo(stranger.email)).toEqual([]);
    });
});

test.describe('Examination passwords', () => {
  const send = (api: import('../../support/api').Api, token: string, eventId: number, ...messages: unknown[]) =>
    api.post(`/admin/events/${eventId}/passwords/mail`, { token, data: { messages } });
  const upcoming = () => ({ startsAt: minutesFromNow(600), endsAt: minutesFromNow(690) });
  const slip = (userId: number, code: string) => message({ userId, password: code });

  test(`${id('E', 1)} a candidate is mailed their own sign-in password, and it is audited`,
    async ({ api, make, superAdmin }) => {
      const exam = await make.examWithCandidate(upcoming());

      const reply = await send(api, superAdmin.token, exam.eventId, slip(exam.student.userId, exam.passcode));

      expect(reply.body.data[0]).toMatchObject({ sent: true });
      expect((await waitForMail(exam.student.email)).text).toContain(exam.passcode);
      await expect.poll(() => auditRows('ADMIN_EXAM_PASSCODE_MAILED', String(exam.eventId)).length).toBe(1);
      expect(auditRows('ADMIN_EXAM_PASSCODE_MAILED', String(exam.eventId))[0].row).not.toContain(exam.passcode);
    });

  test(`${id('E', 2)} slips can be mailed while the examination is still a draft`,
    async ({ api, make, superAdmin }) => {
      const student = await make.user();
      const room = await make.classroom();
      const { eventId } = await make.event(room.classroomId, { userIds: [student.userId] });
      const codes = await api.post(`/admin/events/${eventId}/passwords/candidates`, { token: superAdmin.token });

      const reply = await send(api, superAdmin.token, eventId, slip(student.userId, codes.body.data[0].code));

      expect(reply.body.data[0].sent).toBe(true);
    });

  test(`${id('E', 3)} a password that has been reissued is no longer sent`,
    async ({ api, make, superAdmin }) => {
      const exam = await make.examWithCandidate(upcoming());
      await api.post(`/admin/events/${exam.eventId}/passwords/candidates/${exam.student.userId}`,
        { token: superAdmin.token });

      const reply = await send(api, superAdmin.token, exam.eventId, slip(exam.student.userId, exam.passcode));

      expect(reply.body.data[0].sent).toBe(false);
      expect(mailTo(exam.student.email)).toEqual([]);
    });

  test(`${id('E', 4)} somebody no longer assigned is sent nothing`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(upcoming(), false);
    expectStatus(await api.delete(
      `/admin/events/${exam.eventId}/assignments/users/${exam.student.userId}`, { token: superAdmin.token }), 200);

    const reply = await send(api, superAdmin.token, exam.eventId, slip(exam.student.userId, exam.passcode));

    expect(reply.body.data[0].sent).toBe(false);
    expect(mailTo(exam.student.email)).toEqual([]);
  });

  test(`${id('E', 5)} one candidate cannot be sent another's password`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(upcoming());
    const other = await make.user();

    const reply = await send(api, superAdmin.token, exam.eventId, slip(other.userId, exam.passcode));

    expect(reply.body.data[0].sent).toBe(false);
    expect(mailTo(other.email)).toEqual([]);
  });

  test(`${id('E', 6)} the room password cannot be mailed`, async ({ api, make, superAdmin }) => {
    const exam = await make.examWithCandidate(upcoming());
    const room = await api.post(`/admin/events/${exam.eventId}/passwords/exam`, { token: superAdmin.token });

    const reply = await send(api, superAdmin.token, exam.eventId,
      slip(exam.student.userId, room.body.data.password));

    expect(reply.body.data[0].sent).toBe(false);
    expect(mailTo(exam.student.email)).toEqual([]);
  });

  test(`${id('E', 7)} a contest has no passwords to mail`, async ({ api, make, superAdmin }) => {
    const student = await make.user();
    const room = await make.classroom();
    const { eventId } = await make.event(room.classroomId, { kind: 'CONTEST', userIds: [student.userId] });

    const reply = await send(api, superAdmin.token, eventId, slip(student.userId, 'ABCD-EFGH'));

    expect(reply.status === 400 || reply.body.data[0].sent === false, reply.text).toBe(true);
    expect(mailTo(student.email)).toEqual([]);
  });

  test(`${id('E', 8)} an examination that does not exist is reported`, async ({ api, superAdmin }) => {
    expectStatus(await send(api, superAdmin.token, 999999999, slip(1, 'ABCD-EFGH')), 404);
  });

  test(`${id('E', 9)} an admin of another classroom cannot mail them`, async ({ api, make }) => {
    const exam = await make.examWithCandidate(upcoming());
    const outsider = await make.signedIn('ADMIN');

    expectStatus(await send(api, outsider.token, exam.eventId, slip(exam.student.userId, exam.passcode)), 403);
    expect(mailTo(exam.student.email)).toEqual([]);
  });
});

test.describe('Account notices', () => {
  for (const [n, what, act] of [
    [1, 'changing a password', 'change'],
    [2, 'resetting a password', 'reset'],
    [3, 'an admin setting a password', 'admin'],
  ] as const) {
    test(`${id('N', n)} ${what} mails a notice with both bodies and no password`,
      regression('mail with two bodies (411ce98)'), async ({ api, make, superAdmin }) => {
        const user = await make.signedIn();
        let next = strongPassword();
        let expected = 1;
        if (act === 'change') {
          await api.post('/auth/change-password', {
            token: user.token, data: { currentPassword: user.password, newPassword: next },
          });
        } else if (act === 'reset') {
          await api.post('/auth/forgot-password', { data: { email: user.email } });
          const link = await waitForMail(user.email);
          const token = decodeURIComponent(/token=([A-Za-z0-9_%-]+)/.exec(link.text)![1]);
          expectStatus(await api.post('/auth/reset-password', { data: { token, newPassword: next } }), 200);
          expected = 2;
        } else {
          next = (await api.post(`/admin/users/${user.userId}/password`,
            { token: superAdmin.token, data: {} })).body.data.password;
        }

        const notice = await waitForMail(user.email, expected);

        expect(notice.text.length).toBeGreaterThan(40);
        expect(notice.html).toContain('<');
        expect(`${notice.subject}${notice.text}${notice.html}`).not.toContain(next);
        expect(`${notice.text}${notice.html}`).not.toContain(user.password);
      });
  }

  test(`${id('N', 4)} the reset link points at the address people open CPIntel at`, async ({ api, make }) => {
    const user = await make.user();

    await api.post('/auth/forgot-password', {
      data: { email: user.email }, headers: { Host: 'evil.example', 'X-Forwarded-Host': 'evil.example' },
    });

    const mail = await waitForMail(user.email);
    expect(mail.text).toContain(`${stackEnv().webUrl}/reset-password?token=`);
    expect(mail.text + mail.html).not.toContain('evil.example');
  });
});
