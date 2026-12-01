// No self-registration anywhere in the interface.
import { strongPassword, unique } from '../../support/data';
import { userByUsername } from '../../support/db';
import { expect, test } from '../../support/fixtures';
import { LoginPage } from '../../pages/LoginPage';

const SIGN_UP = /sign ?up|register|create (an |your )?account|new account|join now/i;

test('TC-UI-REG-01 the sign-in page offers no way to sign up', async ({ page }) => {
  await new LoginPage(page).goto();
  await expect(page.getByLabel('Email or username')).toBeVisible();

  await expect(page.getByRole('link', { name: SIGN_UP })).toHaveCount(0);
  await expect(page.getByRole('button', { name: SIGN_UP })).toHaveCount(0);
});

['/register', '/signup', '/sign-up', '/auth/register', '/join', '/create-account'].forEach((path, i) => {
  test(`TC-UI-REG-${String(i + 2).padStart(2, '0')} ${path} leads to sign-in, not to a sign-up form`, async ({ page }) => {
    await page.goto(path);

    await expect(page).toHaveURL(/\/login/);
    await expect(page.locator('input[type="password"]')).toHaveCount(1);
    await expect(page.locator('input[autocomplete="new-password"]')).toHaveCount(0);
  });
});

test('TC-UI-REG-10 the password recovery page offers no sign-up either', async ({ page }) => {
  await page.goto('/forgot-password');
  await expect(page.getByLabel('Email')).toBeVisible();

  await expect(page.getByRole('link', { name: SIGN_UP })).toHaveCount(0);
});

test('TC-UI-REG-11 a sign-up sent from the page itself is refused', async ({ page }) => {
  await new LoginPage(page).goto();
  const username = unique('page');
  const data = { username, email: `${username}@e2e.test`, password: strongPassword() };

  const status = await page.evaluate(async body => (await fetch('/api/v1/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).status, data);

  expect(status).toBe(403);
  expect(userByUsername(username)).toBeUndefined();
  expect((await page.context().cookies()).map(c => c.name)).not.toContain('cpintel_refresh');
});

test('TC-UI-REG-12 somebody signed in who opens /register is sent home', async ({ page, make, signIn }) => {
  await signIn(await make.user());

  await page.goto('/register');

  await expect(page).toHaveURL(/\/dashboard/);
});

test('TC-UI-REG-13 signing in with details nobody created fails', async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();

  await login.signIn(unique('walkin'), strongPassword());

  await expect(page.getByRole('alert')).toContainText('Invalid credentials');
});
