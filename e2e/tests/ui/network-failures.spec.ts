// Injected network failures and server errors.
import type { Page, Route } from '@playwright/test';
import { strongPassword, unique } from '../../support/data';
import { userByUsername } from '../../support/db';
import { stackEnv } from '../../support/env';
import { regression, expect, test } from '../../support/fixtures';
import { AdminUsersPage } from '../../pages/AdminUsersPage';
import { LoginPage } from '../../pages/LoginPage';
import { ForgotPasswordPage } from '../../pages/PasswordPages';
import { ProfilePage } from '../../pages/ProfilePage';

const superAccount = () => ({ username: stackEnv().adminEmail, password: stackEnv().adminPassword });
const offline = (route: Route) => route.abort('internetdisconnected');
const answer = (status: number, body: object) => (route: Route) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const serverError = answer(500, { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' });
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test.describe('Signing in', () => {
  for (const [n, what, handler, message] of [
    ['01', 'no network', offline, 'Login failed'],
    ['02', 'a server error', serverError, 'An unexpected error occurred'],
    ['03', 'a gateway error with an HTML body',
      (r: Route) => r.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }), 'Login failed'],
    ['04', 'a restart in progress', answer(503, { code: 'SERVER_RESTARTING', message: 'The server is restarting' }), 'restarting'],
    ['05', 'rate limiting', answer(429, { code: 'TOO_MANY_REQUESTS', message: 'Too many attempts. Try again in 60 seconds.' }), 'Too many attempts'],
  ] as const) {
    test(`TC-UI-NET-${n} ${what} is reported and the form stays usable`, async ({ page }) => {
      await page.route('**/api/v1/auth/login', handler);
      const login = new LoginPage(page);
      await login.goto();

      await login.signIn('somebody', 'something');

      await expect(page.getByRole('alert')).toContainText(message);
      await expect(login.submit).toBeEnabled();
      await expect(login.identifier).toHaveValue('somebody');
    });
  }

  test('TC-UI-NET-06 the same form succeeds once the network is back', async ({ page, make }) => {
    const user = await make.user();
    await page.route('**/api/v1/auth/login', offline);
    const login = new LoginPage(page);
    await login.goto();
    await login.signIn(user.username, user.password);
    await expect(page.getByRole('alert')).toBeVisible();

    await page.unroute('**/api/v1/auth/login');
    await login.submit.click();

    await expect(page).toHaveURL(/\/dashboard/);
  });

  test('TC-UI-NET-07 a slow answer disables the button, so it is sent once', async ({ page, make }) => {
    const user = await make.user();
    let sent = 0;
    await page.route('**/api/v1/auth/login', async route => {
      sent++;
      await delay(2_000);
      await route.continue();
    });
    const login = new LoginPage(page);
    await login.goto();

    await login.signIn(user.username, user.password);
    await expect(login.submit).toBeDisabled();
    await expect(login.submit).toHaveText('Signing in…');
    await login.password.press('Enter');

    await expect(page).toHaveURL(/\/dashboard/);
    expect(sent).toBe(1);
  });
});

test.describe('Asking for a reset link', () => {
  for (const [n, what, handler] of [
    ['10', 'there is no network', offline],
    ['11', 'the server fails', serverError],
    ['12', 'the request is rate limited', answer(429, { code: 'TOO_MANY_REQUESTS', message: 'Too many attempts.' })],
  ] as const) {
    test(`TC-UI-NET-${n} success is not claimed when ${what}`, regression('BUG-012'), async ({ page }) => {
      await page.route('**/api/v1/auth/forgot-password', handler);
      const forgot = new ForgotPasswordPage(page);

      await forgot.request(`${unique('x')}@e2e.test`);

      // Must not claim a link was sent.
      await expect(page.getByRole('alert')).toBeVisible();
      await expect(forgot.submit()).toBeEnabled();
      await expect(page.getByText('a reset link is on its way')).toHaveCount(0, { timeout: 3_000 });
    });
  }
});

test.describe('Saving changes', () => {
  test('TC-UI-NET-20 a failed profile save keeps what was typed and can be retried', async ({ page, make, signIn }) => {
    const user = await make.user();
    await signIn(user);
    const profile = new ProfilePage(page);
    await profile.goto();
    await page.route('**/api/v1/users/me', r => r.request().method() === 'PUT' ? offline(r) : r.continue());

    await profile.fullName().fill('Kept Name');
    await profile.save().click();
    await expect(page.getByRole('alert')).toContainText('Update failed');
    await expect(profile.fullName()).toHaveValue('Kept Name');
    expect(userByUsername(user.username)!.full_name).toBeNull();

    await page.unroute('**/api/v1/users/me');
    await profile.save().click();
    await expect(page.getByRole('status')).toContainText('Profile updated');
    expect(userByUsername(user.username)!.full_name).toBe('Kept Name');
  });

  test('TC-UI-NET-21 a failed password change keeps the session and the old password', async ({ page, make, signIn, api }) => {
    const user = await make.user();
    await signIn(user);
    const profile = new ProfilePage(page);
    await profile.goto();
    await page.route('**/api/v1/auth/change-password', offline);

    await profile.fillPasswords(user.password, strongPassword());
    await profile.changePassword().click();

    await expect(page.getByRole('alert')).toContainText('Could not change your password');
    await expect(page).toHaveURL(/\/profile/);
    expect((await api.login(user.username, user.password)).status).toBe(200);
  });

  test('TC-UI-NET-22 a failed account creation keeps the form, and retrying creates one', async ({ page, signIn }) => {
    await signIn(superAccount());
    const users = new AdminUsersPage(page);
    const username = unique('net');
    await users.goto();
    await page.route('**/api/v1/admin/users', r => r.request().method() === 'POST' ? offline(r) : r.continue());
    await users.openCreate();
    await users.fillCreate({ username, email: `${username}@e2e.test`, password: strongPassword() });

    await users.create().click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(users.username()).toHaveValue(username);
    expect(userByUsername(username)).toBeUndefined();

    await page.unroute('**/api/v1/admin/users');
    await users.create().click();
    await expect(users.dialog()).toBeHidden();
    expect(userByUsername(username)).toBeDefined();
  });
});

test.describe('Keeping the session', () => {
  // Fail only the first matching request.
  async function failOnce(page: Page, pattern: string, status: number) {
    let failed = false;
    await page.route(pattern, route => {
      if (failed) return route.continue();
      failed = true;
      return answer(status, { code: status === 401 ? 'UNAUTHORIZED' : 'BAD_GATEWAY', message: 'injected' })(route);
    });
  }

  test('TC-UI-NET-30 an unreachable renewal after a reload does not sign anybody out', async ({ page, make, signIn }) => {
    const user = await make.user();
    await signIn(user);
    const profile = new ProfilePage(page);
    await profile.goto();
    await page.route('**/api/v1/auth/refresh', offline);

    await page.reload();
    await delay(3_000);
    await expect(page).toHaveURL(/\/profile/);

    await page.unroute('**/api/v1/auth/refresh');
    await page.reload();
    await expect(page.getByText(user.email).first()).toBeVisible();
  });

  test('TC-UI-NET-34 a renewal whose answer is lost does not sign anybody out', regression('BUG-026'), async ({ page, make, signIn, api }) => {
    await signIn(await make.user());
    const profile = new ProfilePage(page);
    await profile.goto();
    const cookie = (await page.context().cookies()).find(c => c.name === 'cpintel_refresh')!;
    // The server rotates the token but the browser never receives the new one.
    const userAgent = await page.evaluate(() => navigator.userAgent);
    expect((await api.post('/auth/refresh', {
      headers: { Cookie: `${cookie.name}=${cookie.value}`, 'User-Agent': userAgent },
    })).status).toBe(200);

    await page.reload();
    await delay(3_000);

    await expect(page).toHaveURL(/\/profile/);
  });

  test('TC-UI-NET-31 a refused renewal signs out', async ({ page, make, signIn }) => {
    await signIn(await make.user());
    await page.route('**/api/v1/auth/refresh', answer(401, { code: 'UNAUTHORIZED', message: 'Not signed in' }));

    await page.reload();

    await expect(page).toHaveURL(/\/login/);
  });

  test('TC-UI-NET-32 an expired access token is renewed without the user noticing', async ({ page, make, signIn }) => {
    await signIn(await make.user());
    const profile = new ProfilePage(page);
    await profile.goto();
    await failOnce(page, '**/api/v1/users/me', 401);

    await profile.fullName().fill('After Renewal');
    await profile.save().click();

    await expect(page.getByRole('status')).toContainText('Profile updated');
    await expect(page).toHaveURL(/\/profile/);
  });

  test('TC-UI-NET-33 a read that meets a restarting server is retried', async ({ page, make, signIn }) => {
    await signIn(await make.user());
    await failOnce(page, '**/api/v1/users/dashboard', 502);

    await page.reload();

    await expect(page.getByText('Could not load your dashboard')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /dashboard|welcome/i }).first()).toBeVisible();
  });
});

test.describe('Pages that cannot load their data', () => {
  test('TC-UI-NET-40 the dashboard says so and offers a retry', async ({ page, make, signIn }) => {
    await page.route('**/api/v1/users/dashboard', serverError);
    await signIn(await make.user());
    await expect(page.getByText('Could not load your dashboard')).toBeVisible();

    await page.unroute('**/api/v1/users/dashboard');
    await page.getByRole('button', { name: /retry|try again/i }).click();

    await expect(page.getByText('Could not load your dashboard')).toHaveCount(0);
  });

  for (const [n, name, path, api] of [
    ['41', 'user list', '/admin/users', '**/api/v1/admin/users?*'],
    ['42', 'classroom list', '/admin/classrooms', '**/api/v1/admin/classrooms'],
    ['43', 'team list', '/admin/teams', '**/api/v1/admin/groups'],
  ] as const) {
    test(`TC-UI-NET-${n} the ${name} reports a failed load`, regression('BUG-025'), async ({ page, signIn }) => {
      await signIn(superAccount());
      await page.route(api, serverError);
      const failed = page.waitForResponse(r => r.status() === 500);

      await page.goto(path);
      await failed;

      await expect(page.getByText(/could not|couldn't|failed|error|try again/i).first())
        .toBeVisible({ timeout: 6_000 });
    });
  }
});
