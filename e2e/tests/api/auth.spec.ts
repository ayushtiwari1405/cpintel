import { decodeJwt, expectStatus, refreshCookie } from '../../support/api';
import { strongPassword, unique } from '../../support/data';
import { query, userByUsername } from '../../support/db';
import { ACCOUNT_LIMIT } from '../../support/env';
import { regression, expect, test } from '../../support/fixtures';
import { resetTokens, waitForResetToken } from '../../support/mailbox';

// Exceeds the 1 s revocation grace.
const PAST_REVOCATION_GRACE = 2_100;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test.describe('Sign-in and sessions', () => {
  test('TC-AUTH-07 sign-in accepts the username or the address, in any case, padded',
    async ({ api, make }) => {
      const user = await make.user();
      for (const identifier of [user.username, user.email, `  ${user.username.toUpperCase()}  `,
        user.email.toUpperCase()]) {
        const reply = await api.login(identifier, user.password);
        expectStatus(reply, 200);
        expect(reply.body.data.user.userId).toBe(user.userId);
      }
    });

  test('TC-AUTH-08 a wrong password and an unknown account get the same answer',
    async ({ api, make }) => {
      const user = await make.user();

      const wrong = await api.login(user.username, 'not-the-password');
      const unknown = await api.login(unique('ghost'), 'not-the-password');

      expectStatus(wrong, 401);
      expectStatus(unknown, 401);
      expect(wrong.body.message).toBe(unknown.body.message);
    });

  test('TC-AUTH-09 the refresh cookie renews the session and is replaced', async ({ api, make }) => {
    const user = await make.user();
    const first = refreshCookie(await api.login(user.username, user.password));

    const renewed = await api.post('/auth/refresh', { headers: { Cookie: first } });

    expectStatus(renewed, 200);
    expect(refreshCookie(renewed)).not.toBe(first);
    expectStatus(await api.get('/users/me', { token: renewed.body.data.accessToken }), 200);
  });

  test('TC-AUTH-10 renewing without a refresh token is refused', async ({ api }) => {
    // Cookie jar is empty.
    expectStatus(await api.post('/auth/refresh', { data: {} }), 401);
    expectStatus(await api.post('/auth/refresh', { data: { refreshToken: 'made-up' } }), 401);
  });

  test('TC-AUTH-11 signing out ends both the access token and the refresh cookie',
    async ({ api, make }) => {
      const user = await make.user();
      const login = await api.login(user.username, user.password);
      const token = login.body.data.accessToken;
      const cookie = refreshCookie(login);

      expectStatus(await api.post('/auth/logout', { token }), 200);

      expectStatus(await api.get('/users/me', { token }), 401);
      expectStatus(await api.post('/auth/refresh', { headers: { Cookie: cookie } }), 401);
    });

  test('TC-AUTH-12 signing out also ends the access tokens of the other sessions',
    regression('BUG-020'), async ({ api, make }) => {
      const user = await make.user();
      const laptop = await make.token(user);
      const sharedPc = await make.token(user);
      await sleep(PAST_REVOCATION_GRACE);

      // Logout revokes all refresh tokens.
      expectStatus(await api.post('/auth/logout', { token: laptop }), 200);

      expect((await api.get('/users/me', { token: sharedPc })).status).toBe(401);
    });

  test('TC-AUTH-13 reusing a rotated refresh token ends the whole session family',
    async ({ api, make }) => {
      const user = await make.user();
      const stolen = refreshCookie(await api.login(user.username, user.password));
      const owner = refreshCookie(await api.post('/auth/refresh', { headers: { Cookie: stolen } }));
      // Past the 10 s two-tab grace.
      await sleep(11_000);

      expectStatus(await api.post('/auth/refresh', { headers: { Cookie: stolen } }), 401);

      expectStatus(await api.post('/auth/refresh', { headers: { Cookie: owner } }), 401);
    });

  test('TC-AUTH-14 the stored refresh token is a digest, not the cookie value',
    async ({ api, make }) => {
      const user = await make.user();
      const cookie = refreshCookie(await api.login(user.username, user.password));

      const rows = query<{ token: string }>(
        `SELECT token FROM refresh_tokens WHERE user_id = :'id'`, { id: user.userId });

      expect(rows.length).toBeGreaterThan(0);
      expect(rows.map(r => r.token)).not.toContain(cookie.split('=')[1]);
    });

  test('TC-AUTH-15 a deactivated account cannot sign in', async ({ api, make, superAdmin }) => {
    const user = await make.user();
    expectStatus(await api.put(`/admin/users/${user.userId}/active`, {
      token: superAdmin.token, data: { active: false },
    }), 200);

    expectStatus(await api.login(user.username, user.password), 403);
    expect(userByUsername(user.username)!.is_active).toBe(false);
  });

  test('TC-AUTH-16 account state is not revealed to somebody without the password',
    regression('BUG-021'), async ({ api, make, superAdmin }) => {
      const user = await make.user();
      await api.put(`/admin/users/${user.userId}/active`, {
        token: superAdmin.token, data: { active: false },
      });

      const guess = await api.login(user.username, 'definitely-wrong');

      expect(guess.status, guess.text).toBe(401);
    });

  test('TC-AUTH-17 sign-in takes as long for an unknown account as for a wrong password',
    regression('BUG-022'), async ({ api, make }) => {
      const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];
      const time = async (identifier: string) => {
        const started = performance.now();
        expectStatus(await api.login(identifier, 'wrong-password'), 401);
        return performance.now() - started;
      };
      const existing: number[] = [];
      const missing: number[] = [];
      // Stays under the account limit.
      const user = await make.user();
      for (let i = 0; i < 7; i++) {
        existing.push(await time(user.username));
        missing.push(await time(unique('ghost')));
      }
      const [known, unknown] = [median(existing), median(missing)];
      test.info().annotations.push({
        type: 'timing', description: `existing ${known.toFixed(1)} ms, unknown ${unknown.toFixed(1)} ms`,
      });

      expect(known / unknown, 'an account that exists answers measurably slower').toBeLessThan(3);
    });

  test('TC-AUTH-18 repeated failures against one account are throttled', async ({ api, make }) => {
    const user = await make.user();
    for (let i = 0; i < ACCOUNT_LIMIT; i++) {
      expectStatus(await api.login(user.username, 'wrong'), 401);
    }

    const throttled = await api.login(user.username, user.password);

    expectStatus(throttled, 429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);
  });

  test('TC-AUTH-19 a successful sign-in clears the failure count', async ({ api, make }) => {
    const user = await make.user();
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < ACCOUNT_LIMIT - 2; i++) expectStatus(await api.login(user.username, 'wrong'), 401);
      expectStatus(await api.login(user.username, user.password), 200);
    }
  });

  test('TC-AUTH-20 failed and successful sign-ins are written to the audit log',
    async ({ api, make }) => {
      const user = await make.user();
      await api.login(user.username, 'wrong');
      await api.login(user.username, user.password);

      await expect.poll(() => query<{ action: string }>(
        `SELECT action FROM audit_log WHERE user_id = :'id'`, { id: user.userId },
      ).map(r => r.action)).toEqual(expect.arrayContaining(['LOGIN_FAILED', 'LOGIN']));
    });

  test('TC-AUTH-21 the access token carries no secrets', async ({ api, make }) => {
    const user = await make.user();
    const claims = decodeJwt(await make.token(user));

    expect(Object.keys(claims).sort()).toEqual(
      ['email', 'exp', 'iat', 'iat_ms', 'jti', 'role', 'sub']);
    expectStatus(await api.get('/users/me', { token: 'x' }), 401);
  });
});

test.describe('Changing and resetting passwords', () => {
  test('TC-AUTH-22 changing the password replaces it and signs every device out',
    async ({ api, make }) => {
      const user = await make.user();
      const login = await api.login(user.username, user.password);
      const token = login.body.data.accessToken;
      const next = strongPassword();
      await sleep(PAST_REVOCATION_GRACE);

      expectStatus(await api.post('/auth/change-password', {
        token, data: { currentPassword: user.password, newPassword: next },
      }), 200);

      expectStatus(await api.get('/users/me', { token }), 401);
      expectStatus(await api.post('/auth/refresh', {
        headers: { Cookie: refreshCookie(login) },
      }), 401);
      expectStatus(await api.login(user.username, user.password), 401);
      expectStatus(await api.login(user.username, next), 200);
      expect(userByUsername(user.username)!.password_changed_at).not.toBeNull();
    });

  test('TC-AUTH-23 a reset link sets a new password once', async ({ api, make }) => {
    const user = await make.user();
    const next = strongPassword();
    expectStatus(await api.post('/auth/forgot-password', { data: { email: user.email } }), 200);
    const token = await waitForResetToken(user.email);

    expectStatus(await api.post('/auth/reset-password', {
      data: { token, newPassword: next },
    }), 200);

    expectStatus(await api.login(user.username, next), 200);
    expectStatus(await api.login(user.username, user.password), 401);
    const stored = query<{ token: string; used: boolean }>(
      `SELECT token, used FROM verification_tokens WHERE user_id = :'id'`, { id: user.userId });
    expect(stored).toHaveLength(1);
    expect(stored[0].used).toBe(true);
    expect(stored[0].token, 'only a digest is stored').not.toBe(token);
  });

  test('TC-AUTH-24 asking about an unknown address looks the same as a known one',
    async ({ api, make }) => {
      const user = await make.user();
      const stranger = `${unique('nobody')}@e2e.test`;

      const known = await api.post('/auth/forgot-password', { data: { email: user.email } });
      const unknown = await api.post('/auth/forgot-password', { data: { email: stranger } });

      expect(unknown.status).toBe(known.status);
      expect(unknown.body.message).toBe(known.body.message);
      expect(resetTokens(stranger)).toHaveLength(0);
    });

  test('TC-AUTH-25 a second request within a minute sends no second mail', async ({ api, make }) => {
    const user = await make.user();
    await api.post('/auth/forgot-password', { data: { email: user.email } });
    await waitForResetToken(user.email);

    expectStatus(await api.post('/auth/forgot-password', { data: { email: user.email } }), 200);
    await sleep(1_000);

    expect(resetTokens(user.email)).toHaveLength(1);
  });
});
