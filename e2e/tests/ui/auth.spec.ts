import { stackEnv } from '../../support/env';
import { expect, regression, test } from '../../support/fixtures';
import { LoginPage } from '../../pages/LoginPage';
import { ProfilePage } from '../../pages/ProfilePage';

const signOut = 'Sign out';

test('TC-UI-AUTH-01 sign in with the username lands on the dashboard', async ({ page, make, signIn }) => {
  const user = await make.user();

  await signIn(user);

  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole('button', { name: signOut })).toBeVisible();
});

test('TC-UI-AUTH-02 sign in with the email address in capitals', async ({ page, make }) => {
  const user = await make.user();
  const login = new LoginPage(page);
  await login.goto();

  await login.signIn(`  ${user.email.toUpperCase()}  `, user.password);

  await expect(page).toHaveURL(/\/dashboard/);
});

test('TC-UI-AUTH-03 an administrator lands on the console', async ({ page, make, signIn }) => {
  await signIn(await make.user('ADMIN'));

  await expect(page).toHaveURL(/\/admin$/);
});

test('TC-UI-AUTH-04 a wrong password shows an error and stays on the page', async ({ page, make }) => {
  const user = await make.user();
  const login = new LoginPage(page);
  await login.goto();

  await login.signIn(user.username, 'wrong-password');

  await expect(page.getByRole('alert')).toContainText('Invalid credentials');
  await expect(page).toHaveURL(/\/login/);
  await expect(login.identifier).toHaveValue(user.username);
});

test('TC-UI-AUTH-05 empty fields are stopped by the browser and nothing is sent', async ({ page }) => {
  let sent = 0;
  page.on('request', r => { if (r.url().includes('/auth/login')) sent++; });
  const login = new LoginPage(page);
  await login.goto();

  await login.submit.click();

  expect(await login.identifier.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
  expect(sent).toBe(0);
});

test('TC-UI-AUTH-06 a deactivated account is told it is deactivated', async ({ page, make, api, superAdmin }) => {
  const user = await make.user();
  await api.put(`/admin/users/${user.userId}/active`, { token: superAdmin.token, data: { active: false } });
  const login = new LoginPage(page);
  await login.goto();

  await login.signIn(user.username, user.password);

  await expect(page.getByRole('alert')).toContainText('deactivated');
});

test('TC-UI-AUTH-07 the password can be shown and hidden', async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();
  await login.password.fill('visible-text');
  await expect(login.password).toHaveAttribute('type', 'password');

  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(login.password).toHaveAttribute('type', 'text');

  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(login.password).toHaveAttribute('type', 'password');
});

test('TC-UI-AUTH-08 signing out closes protected pages, also through Back', async ({ page, make, signIn }) => {
  await signIn(await make.user());

  await page.getByRole('button', { name: signOut }).click();
  await expect(page).toHaveURL(/\/login/);

  await page.goBack();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/profile');
  await expect(page).toHaveURL(/\/login/);
});

// Signing out changes the auth store at once, while the router moves to /login in a transition.
// Back pressed before /login is drawn dropped that move, and the guard's redirect, already fired
// once, never fired again: a blank /dashboard. Back is pressed here the moment /login is pushed.
test('TC-UI-AUTH-14 Back pressed during sign-out still ends on sign-in',
  regression('sign-out and Back race'), async ({ page, make, signIn }) => {
    await signIn(await make.user());
    await page.evaluate(() => {
      const push = history.pushState.bind(history);
      history.pushState = (state: unknown, title: string, url?: string | URL | null) => {
        push(state, title, url);
        if (String(url).endsWith('/login')) history.back();
      };
    });

    await page.getByRole('button', { name: signOut }).click();

    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel('Email or username')).toBeVisible();
  });

test('TC-UI-AUTH-09 the session survives a reload', async ({ page, make, signIn }) => {
  const user = await make.user();
  await signIn(user);
  await new ProfilePage(page).goto();

  await page.reload();

  await expect(page).toHaveURL(/\/profile/);
  await expect(page.getByText(user.email).first()).toBeVisible();
});

test('TC-UI-AUTH-10 page scripts can read neither token', async ({ page, make, signIn }) => {
  await signIn(await make.user());

  const readable = await page.evaluate(() =>
    JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie);

  // JWTs start "eyJ".
  expect(readable).not.toMatch(/eyJ[\w-]+\./);
  expect(readable).not.toContain('cpintel_refresh');
  const cookie = (await page.context().cookies()).find(c => c.name === 'cpintel_refresh');
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict' });
});

test('TC-UI-AUTH-11 somebody signed in who opens the sign-in page is sent home', async ({ page, make, signIn }) => {
  await signIn(await make.user());

  await page.goto('/login');

  await expect(page).toHaveURL(/\/dashboard/);
});

test('TC-UI-AUTH-12 signing out in one tab signs out the other on reload', async ({ page, make, signIn }) => {
  await signIn(await make.user());
  const second = await page.context().newPage();
  await second.goto('/profile');
  await expect(second).toHaveURL(/\/profile/);

  await page.getByRole('button', { name: signOut }).click();
  await expect(page).toHaveURL(/\/login/);
  await second.reload();

  await expect(second).toHaveURL(/\/login/);
});

test('TC-UI-AUTH-13 the super admin from the deployment settings can sign in', async ({ page, signIn }) => {
  const env = stackEnv();

  await signIn({ username: env.adminEmail, password: env.adminPassword });

  await expect(page).toHaveURL(/\/admin$/);
});
