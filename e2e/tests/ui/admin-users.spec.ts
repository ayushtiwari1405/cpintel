import { strongPassword, unique } from '../../support/data';
import { userByUsername } from '../../support/db';
import { stackEnv } from '../../support/env';
import { expect, test } from '../../support/fixtures';
import { AdminUsersPage } from '../../pages/AdminUsersPage';
import { LoginPage } from '../../pages/LoginPage';

const superAccount = () => ({ username: stackEnv().adminEmail, password: stackEnv().adminPassword });
const newAccount = () => {
  const username = unique('ui');
  return { username, email: `${username}@e2e.test`, password: strongPassword(), fullName: 'Made In Console' };
};

test('TC-UI-ADM-01 an admin creates an account which can then sign in', async ({ page, make, signIn, anotherPage }) => {
  await signIn(await make.user('ADMIN'));
  const users = new AdminUsersPage(page);
  const account = newAccount();
  await users.goto();

  await users.openCreate();
  await users.fillCreate(account);
  await users.create().click();

  await expect(page.getByRole('status')).toContainText(`Created ${account.username}`);
  await expect(users.dialog()).toBeHidden();
  expect(userByUsername(account.username)).toMatchObject({ email: account.email, role: 'USER' });
  const theirs = await anotherPage();
  const login = new LoginPage(theirs);
  await login.goto();
  await login.signIn(account.username, account.password);
  await expect(theirs).toHaveURL(/\/dashboard/);
});

for (const [n, what, change] of [
  ['02', 'a two letter username', { username: 'ab' }],
  ['03', 'an address without a domain', { email: 'someone@localhost' }],
  ['04', 'a seven character password', { password: 'Abc1!de' }],
] as const) {
  test(`TC-UI-ADM-${n} "Create account" stays disabled for ${what}`, async ({ page, signIn }) => {
    await signIn(superAccount());
    const users = new AdminUsersPage(page);
    await users.goto();
    await users.openCreate();

    await users.fillCreate({ ...newAccount(), ...change });

    await expect(users.create()).toBeDisabled();
  });
}

test('TC-UI-ADM-05 a taken username is reported and the form kept', async ({ page, make, signIn }) => {
  const taken = await make.user();
  await signIn(superAccount());
  const users = new AdminUsersPage(page);
  await users.goto();
  await users.openCreate();

  await users.fillCreate({ ...newAccount(), username: taken.username });
  await users.create().click();

  await expect(page.getByRole('alert')).toContainText('Username already taken');
  await expect(users.username()).toHaveValue(taken.username);
});

test('TC-UI-ADM-06 search narrows the table, and says when nothing matches', async ({ page, make, signIn }) => {
  const user = await make.user();
  await signIn(superAccount());
  const users = new AdminUsersPage(page);
  await users.goto();

  await users.find(user.username);
  await expect(page.locator('tbody tr')).toHaveCount(1);

  await users.search().fill(unique('absent'));
  await expect(page.getByText('No account matches those filters.')).toBeVisible();
});

test('TC-UI-ADM-07 deactivating and reactivating from the table', async ({ page, make, signIn, api }) => {
  const user = await make.user();
  await signIn(superAccount());
  const users = new AdminUsersPage(page);
  await users.goto();
  const row = await users.find(user.username);
  page.on('dialog', d => d.accept());

  await row.getByRole('button', { name: 'Deactivate and sign out everywhere' }).click();
  await expect(row).toContainText('Deactivated');
  expect(userByUsername(user.username)!.is_active).toBe(false);
  expect((await api.login(user.username, user.password)).status).toBe(403);

  await row.getByRole('button', { name: 'Reactivate this account' }).click();
  await expect(row).not.toContainText('Deactivated');
  expect(userByUsername(user.username)!.is_active).toBe(true);
});

test('TC-UI-ADM-08 cancelling the confirmation changes nothing', async ({ page, make, signIn }) => {
  const user = await make.user();
  await signIn(superAccount());
  const users = new AdminUsersPage(page);
  await users.goto();
  const row = await users.find(user.username);
  let asked = '';
  page.on('dialog', d => { asked = d.message(); return d.dismiss(); });

  await row.getByRole('button', { name: 'Deactivate and sign out everywhere' }).click();

  expect(asked).toContain(user.username);
  await expect(row).toContainText('Active');
  expect(userByUsername(user.username)!.is_active).toBe(true);
});

test('TC-UI-ADM-09 a generated password is shown once and works', async ({ page, make, signIn, api }) => {
  const user = await make.user();
  await signIn(superAccount());
  const users = new AdminUsersPage(page);
  await users.goto();
  const row = await users.find(user.username);

  await row.getByRole('button', { name: 'Set a new password and sign them out everywhere' }).click();
  await page.getByRole('button', { name: 'Set it' }).click();

  const shown = page.locator('code');
  await expect(shown).toHaveText(/^\w{4}-\w{4}-\w{4}-\w{4}$/);
  const issued = (await shown.textContent())!;
  expect((await api.login(user.username, issued)).status).toBe(200);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText(issued)).toHaveCount(0);
});

test('TC-UI-ADM-10 an ordinary admin is offered no admin-level controls', async ({ page, make, signIn }) => {
  const peer = await make.user('ADMIN');
  const me = await make.user('ADMIN');
  const room = await make.classroom(me, peer);
  expect(room.classroomId).toBeGreaterThan(0);
  await signIn(me);
  const users = new AdminUsersPage(page);
  await users.goto();

  await expect(page.getByRole('button', { name: /Delete this account|Promote to admin/ })).toHaveCount(0);
  await users.openCreate();
  await expect(users.role().locator('option')).toHaveCount(1);
});

test('TC-UI-ADM-11 a super admin promotes a user', async ({ page, make, signIn }) => {
  const user = await make.user();
  await signIn(superAccount());
  const users = new AdminUsersPage(page);
  await users.goto();
  const row = await users.find(user.username);

  await row.getByRole('button', { name: 'Promote to admin' }).click();

  await expect(row.getByRole('button', { name: 'Demote to a regular user' })).toBeVisible();
  expect(userByUsername(user.username)!.role).toBe('ADMIN');
});

test('TC-UI-ADM-12 deleting needs the username typed exactly', async ({ page, make, signIn }) => {
  const user = await make.user();
  await signIn(superAccount());
  const users = new AdminUsersPage(page);
  await users.goto();
  const row = await users.find(user.username);
  const remove = row.getByRole('button', { name: 'Delete this account and everything it owns' });

  page.once('dialog', d => d.accept('wrong name'));
  await remove.click();
  expect(userByUsername(user.username)).toBeDefined();

  page.once('dialog', d => d.accept(user.username));
  await remove.click();
  await expect(row).toBeHidden();
  expect(userByUsername(user.username)).toBeUndefined();
});

test('TC-UI-ADM-13 markup in a name is shown as text, never run', async ({ page, api, superAdmin, signIn }) => {
  const account = { ...newAccount(), fullName: '<img src=x onerror="window.__xss=1">' };
  await api.post('/admin/users', { token: superAdmin.token, data: account });
  await signIn(superAccount());
  const users = new AdminUsersPage(page);
  await users.goto();
  const row = await users.find(account.username);

  await row.getByRole('button', { name: new RegExp(account.username) }).first().click();

  await expect(page.getByText(account.fullName)).toBeVisible();
  expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
});
