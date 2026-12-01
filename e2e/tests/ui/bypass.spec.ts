// UI bypass: remove field rules or rewrite requests in flight.
import type { Page } from '@playwright/test';
import { strongPassword, unique } from '../../support/data';
import { query, userByUsername } from '../../support/db';
import { stackEnv } from '../../support/env';
import { regression, expect, test } from '../../support/fixtures';
import { waitForResetToken } from '../../support/mailbox';
import { AdminUsersPage } from '../../pages/AdminUsersPage';
import { LoginPage } from '../../pages/LoginPage';
import { ResetPasswordPage } from '../../pages/PasswordPages';
import { ProfilePage } from '../../pages/ProfilePage';

const superAccount = () => ({ username: stackEnv().adminEmail, password: stackEnv().adminPassword });

// Rewrite a request body.
const tamper = (page: Page, pattern: string, method: string, change: object) =>
  page.route(pattern, route => route.request().method() === method
    ? route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), ...change }) })
    : route.continue());

// Remove browser-side validation.
const removeRules = async (page: Page) => {
  await page.locator('input').first().waitFor();
  await page.evaluate(() => {
    for (const field of document.querySelectorAll('input, button')) {
      for (const rule of ['required', 'maxlength', 'minlength', 'pattern', 'disabled']) field.removeAttribute(rule);
    }
  });
};

async function createDialog(page: Page) {
  const users = new AdminUsersPage(page);
  const username = unique('tam');
  await users.goto();
  await users.openCreate();
  await users.fillCreate({ username, email: `${username}@e2e.test`, password: strongPassword() });
  return { users, username };
}

test('TC-UI-BP-01 empty values swapped into a sign-in are refused by the server', async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();
  await tamper(page, '**/api/v1/auth/login', 'POST', { identifier: '', password: '' });
  const response = page.waitForResponse('**/api/v1/auth/login');

  await login.signIn('somebody', 'something');

  expect((await response).status()).toBe(400);
  await expect(page.getByRole('alert')).toContainText(/required/i);
  await expect(page).toHaveURL(/\/login/);
});

test('TC-UI-BP-02 the refusal says which field is wrong', regression('BUG-009'), async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();
  await login.signIn('   ', '   ');

  await expect(page.getByRole('alert')).toContainText(/password|username|email/i, { timeout: 4_000 });
});

test('TC-UI-BP-03 a role rewritten to SUPER_ADMIN is refused', async ({ page, signIn }) => {
  await signIn(superAccount());
  const { users, username } = await createDialog(page);
  await tamper(page, '**/api/v1/admin/users', 'POST', { role: 'SUPER_ADMIN' });

  await users.create().click();

  await expect(page.getByRole('alert')).toContainText('Role must be USER or ADMIN');
  expect(userByUsername(username)).toBeUndefined();
});

test('TC-UI-BP-04 an ordinary admin cannot add the missing "Admin" option back', async ({ page, make, signIn }) => {
  await signIn(await make.user('ADMIN'));
  const { users, username } = await createDialog(page);
  await users.role().evaluate((select: HTMLSelectElement) => {
    select.add(new Option('Admin', 'ADMIN'));
  });
  await users.role().selectOption('ADMIN');

  await users.create().click();

  await expect(page.getByRole('alert')).toContainText('Only a super admin');
  expect(userByUsername(username)).toBeUndefined();
});

test('TC-UI-BP-05 extra fields injected into a profile save are ignored', async ({ page, make, signIn }) => {
  const user = await make.user();
  await signIn(user);
  const profile = new ProfilePage(page);
  await profile.goto();
  await tamper(page, '**/api/v1/users/me', 'PUT', { role: 'SUPER_ADMIN', email: 'moved@e2e.test' });

  await profile.fullName().fill('Honest Change');
  await profile.save().click();

  await expect(page.getByRole('status')).toContainText('Profile updated');
  expect(userByUsername(user.username)).toMatchObject({ role: 'USER', email: user.email });
});

test('TC-UI-BP-06 a weak password swapped into a reset is refused', async ({ page, make, api }) => {
  const user = await make.user();
  await api.post('/auth/forgot-password', { data: { email: user.email } });
  const reset = new ResetPasswordPage(page);
  await reset.goto(await waitForResetToken(user.email));
  await tamper(page, '**/api/v1/auth/reset-password', 'POST', { newPassword: 'aaaaaaaaaa' });

  await reset.setPassword(strongPassword());
  await reset.submit().click();

  await expect(page.getByRole('alert')).toContainText('stronger password');
  expect((await api.login(user.username, user.password)).status).toBe(200);
});

test('TC-UI-BP-07 a weak password swapped into a change is refused', async ({ page, make, signIn, api }) => {
  const user = await make.user();
  await signIn(user);
  const profile = new ProfilePage(page);
  await profile.goto();
  await tamper(page, '**/api/v1/auth/change-password', 'POST', { newPassword: 'password123' });

  await profile.fillPasswords(user.password, strongPassword());
  await profile.changePassword().click();

  await expect(page.getByRole('alert')).toContainText('stronger password');
  expect((await api.login(user.username, user.password)).status).toBe(200);
});

test('TC-UI-BP-08 a deactivation redirected at your own account is refused', async ({ page, make, signIn }) => {
  const victim = await make.user();
  const me = await make.user('ADMIN');
  const room = await make.classroom(me);
  await make.team(room.classroomId, [victim]);
  await signIn(me);
  const users = new AdminUsersPage(page);
  await users.goto();
  await page.route(`**/api/v1/admin/users/${victim.userId}/active`, route => route.continue({
    url: route.request().url().replace(`/${victim.userId}/`, `/${me.userId}/`),
  }));
  page.on('dialog', d => d.accept());

  const row = await users.find(victim.username);
  await row.getByRole('button', { name: 'Deactivate and sign out everywhere' }).click();

  await expect(page.getByRole('alert')).toContainText('your own account');
  expect(userByUsername(me.username)!.is_active).toBe(true);
});

test('TC-UI-BP-09 a classroom name beyond maxlength is refused by the server', async ({ page, make, signIn }) => {
  await signIn(superAccount());
  await page.goto('/admin/classrooms');
  await page.getByRole('button', { name: 'New classroom' }).click();
  const form = page.locator('#new-classroom');
  await removeRules(page);
  const name = unique('long').padEnd(121, 'x');
  await form.getByLabel('Name', { exact: true }).fill(name);
  await form.getByLabel('DOMjudge URL').fill(make.judgeUrl());

  await form.getByRole('button', { name: 'Create' }).click();

  await expect(page.getByRole('alert')).toBeVisible();
  expect(query(`SELECT 1 FROM classrooms WHERE name = :'n'`, { n: name })).toHaveLength(0);
});

test('TC-UI-BP-10 forcing a disabled "Create account" button sends nothing', async ({ page, signIn }) => {
  await signIn(superAccount());
  const users = new AdminUsersPage(page);
  await users.goto();
  await users.openCreate();
  let sent = 0;
  page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/admin/users')) sent++; });
  await users.fillCreate({ username: 'ab', email: 'bad', password: 'short' });
  await removeRules(page);

  await users.dialog().evaluate((form: HTMLFormElement) => form.requestSubmit());
  await page.waitForTimeout(1_000);

  expect(sent).toBe(0);
});
