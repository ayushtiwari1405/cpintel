// Access without permission.
import type { Page } from '@playwright/test';
import { expect, test } from '../../support/fixtures';
import { ProfilePage } from '../../pages/ProfilePage';

const STUDENT_PAGES = ['/dashboard', '/analytics', '/recommendations', '/roadmap', '/practice',
  '/compete', '/exams', '/labs', '/platforms', '/teams', '/evaluate'];
const ADMIN_PAGES = ['/admin', '/admin/users', '/admin/audit', '/admin/classrooms', '/admin/teams',
  '/admin/exams', '/admin/contest-files'];
const ALL_PAGES = [...STUDENT_PAGES, ...ADMIN_PAGES, '/profile', '/questions', '/visualise', '/exam'];

// Edit the stored session, as DevTools allows.
const forgeStoredSession = (page: Page, state: object) => page.evaluate(next => {
  const stored = JSON.parse(localStorage.getItem('cpintel-auth') ?? '{"version":3,"state":{}}');
  localStorage.setItem('cpintel-auth', JSON.stringify({ ...stored, state: { ...stored.state, ...next } }));
}, state);

ALL_PAGES.forEach((path, i) => {
  test(`TC-UI-ACL-${String(i + 1).padStart(2, '0')} ${path} signed out goes to sign-in`, async ({ page }) => {
    await page.goto(path);

    await expect(page).toHaveURL(/\/login/);
  });
});

ADMIN_PAGES.forEach((path, i) => {
  test(`TC-UI-ACL-${i + 30} a student opening ${path} is sent to the dashboard`, async ({ page, make, signIn }) => {
    await signIn(await make.user());

    await page.goto(path);

    await expect(page).toHaveURL(/\/dashboard/);
  });
});

test('TC-UI-ACL-40 an admin opening a student page is sent to the console', async ({ page, make, signIn }) => {
  await signIn(await make.user('ADMIN'));

  for (const path of ['/dashboard', '/practice', '/teams']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/admin$/);
  }
});

test('TC-UI-ACL-41 a hand-written session without a cookie is thrown out', async ({ page }) => {
  await page.goto('/login');
  await forgeStoredSession(page, {
    isAuthenticated: true,
    user: { userId: 1, username: 'forged', email: 'f@e2e.test', role: 'SUPER_ADMIN' },
  });

  await page.goto('/admin/users');

  await expect(page).toHaveURL(/\/login/);
});

test('TC-UI-ACL-42 editing the stored role gains no data and is corrected', async ({ page, make, signIn }) => {
  const other = await make.user();
  const user = await make.user();
  await signIn(user);
  await forgeStoredSession(page, { user: { ...user, role: 'SUPER_ADMIN' } });
  const bodies: number[] = [];
  page.on('response', r => { if (r.url().includes('/api/v1/admin/')) bodies.push(r.status()); });

  await page.goto('/admin/users');

  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByText(other.email)).toHaveCount(0);
  expect(bodies.filter(status => status < 400)).toEqual([]);
});

test('TC-UI-ACL-43 losing the refresh cookie ends the session on reload', async ({ page, make, signIn }) => {
  await signIn(await make.user());
  await page.context().clearCookies();

  await page.reload();

  await expect(page).toHaveURL(/\/login/);
});

test('TC-UI-ACL-44 a deactivated user is signed out at the next action', async ({ page, make, signIn, api, superAdmin }) => {
  const user = await make.user();
  await signIn(user);
  const profile = new ProfilePage(page);
  await profile.goto();
  // Past the 1 s revocation grace.
  await page.waitForTimeout(2_100);
  await api.put(`/admin/users/${user.userId}/active`, { token: superAdmin.token, data: { active: false } });

  await profile.fullName().fill('Too Late');
  await profile.save().click();

  await expect(page).toHaveURL(/\/login/);
});

test('TC-UI-ACL-45 a demoted admin loses the console on reload', async ({ page, make, signIn, api, superAdmin }) => {
  const admin = await make.user('ADMIN');
  await signIn(admin);
  await page.goto('/admin/users');
  await page.waitForTimeout(2_100);
  await api.put(`/admin/users/${admin.userId}/role`, { token: superAdmin.token, data: { role: 'USER' } });

  await page.reload();

  await expect(page).toHaveURL(/\/dashboard/);
});

test('TC-UI-ACL-46 an unknown address leads to sign-in when signed out', async ({ page }) => {
  await page.goto('/no/such/page');

  await expect(page).toHaveURL(/\/login/);
});

test('TC-UI-ACL-47 the password pages are closed to somebody signed in', async ({ page, make, signIn }) => {
  await signIn(await make.user());

  for (const path of ['/forgot-password', '/reset-password?token=x']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/dashboard/);
  }
});
