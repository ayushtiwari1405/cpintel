import { strongPassword, unique } from '../../support/data';
import { userByUsername } from '../../support/db';
import { regression, expect, test } from '../../support/fixtures';
import { waitForResetToken } from '../../support/mailbox';
import { LoginPage } from '../../pages/LoginPage';
import { ForgotPasswordPage, ResetPasswordPage } from '../../pages/PasswordPages';
import { ProfilePage } from '../../pages/ProfilePage';

test.describe('Forgotten password', () => {
  test('TC-UI-PW-01 from "Forgot password?" to signing in with the new one', async ({ page, make }) => {
    const user = await make.user();
    const next = strongPassword();
    const login = new LoginPage(page);
    await login.goto();
    await page.getByRole('link', { name: 'Forgot password?' }).click();

    const forgot = new ForgotPasswordPage(page);
    await forgot.email().fill(user.email);
    await forgot.submit().click();
    await expect(forgot.confirmation()).toBeVisible();

    const reset = new ResetPasswordPage(page);
    await reset.goto(await waitForResetToken(user.email));
    await reset.setPassword(next);
    await reset.submit().click();
    await expect(page).toHaveURL(/\/login/);

    await login.signIn(user.username, next);
    await expect(page).toHaveURL(/\/dashboard/);
    expect(userByUsername(user.username)!.password_changed_at).not.toBeNull();
  });

  test('TC-UI-PW-02 an unknown address gets the same confirmation', async ({ page }) => {
    const forgot = new ForgotPasswordPage(page);

    await forgot.request(`${unique('nobody')}@e2e.test`);

    await expect(forgot.confirmation()).toBeVisible();
  });

  test('TC-UI-PW-03 a used link is reported as used', async ({ page, make, api }) => {
    const user = await make.user();
    await api.post('/auth/forgot-password', { data: { email: user.email } });
    const token = await waitForResetToken(user.email);
    await api.post('/auth/reset-password', { data: { token, newPassword: strongPassword() } });
    const reset = new ResetPasswordPage(page);
    await reset.goto(token);

    await reset.setPassword(strongPassword());
    await reset.submit().click();

    await expect(page.getByRole('alert')).toContainText('already been used');
    await expect(page).toHaveURL(/\/reset-password/);
  });

  test('TC-UI-PW-04 a link without its token explains itself', async ({ page }) => {
    await page.goto('/reset-password');

    await expect(page.getByText('This link is incomplete')).toBeVisible();
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
  });

  test('TC-UI-PW-05 two different passwords cannot be submitted', async ({ page }) => {
    const reset = new ResetPasswordPage(page);
    await reset.goto('any-token');

    await reset.setPassword(strongPassword(), strongPassword());

    await expect(page.getByText('These two do not match.')).toBeVisible();
    await expect(reset.submit()).toBeDisabled();
  });

  for (const [n, what, password] of [['06', 'a short', 'Qz7#a'], ['07', 'an all lower-case', 'abcdefghijkl'],
    ['08', 'a symbol-free', 'Qz7abcdefghi']] as const) {
    test(`TC-UI-PW-${n} ${what} password keeps the button disabled`, async ({ page }) => {
      const reset = new ResetPasswordPage(page);
      await reset.goto('any-token');

      await reset.setPassword(password);

      await expect(reset.submit()).toBeDisabled();
    });
  }
});

test.describe('Profile', () => {
  test('TC-UI-PW-10 a new full name is saved and shown after a reload', async ({ page, make, signIn }) => {
    const user = await make.user();
    await signIn(user);
    const profile = new ProfilePage(page);
    await profile.goto();

    await profile.fullName().fill('Asha Rao');
    await profile.save().click();

    await expect(page.getByRole('status')).toContainText('Profile updated');
    expect(userByUsername(user.username)!.full_name).toBe('Asha Rao');
    await page.reload();
    await expect(profile.fullName()).toHaveValue('Asha Rao');
  });

  test('TC-UI-PW-11 changing the password signs out and only the new one works', async ({ page, make, signIn }) => {
    const user = await make.user();
    const next = strongPassword();
    await signIn(user);
    const profile = new ProfilePage(page);
    await profile.goto();

    await profile.fillPasswords(user.password, next);
    await profile.changePassword().click();

    await expect(page).toHaveURL(/\/login/);
    const login = new LoginPage(page);
    await login.signIn(user.username, user.password);
    await expect(page.getByRole('alert').filter({ hasText: 'Invalid credentials' })).toBeVisible();
    await login.signIn(user.username, next);
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test('TC-UI-PW-12 a wrong current password is reported and the session kept', async ({ page, make, signIn }) => {
    const user = await make.user();
    await signIn(user);
    const profile = new ProfilePage(page);
    await profile.goto();

    await profile.fillPasswords('not-my-password', strongPassword());
    await profile.changePassword().click();

    await expect(page.getByRole('alert')).toContainText('not your current password');
    await expect(page).toHaveURL(/\/profile/);
  });

  test('TC-UI-PW-13 one wrong attempt sends one request', regression('BUG-011'), async ({ page, make, signIn }) => {
    await signIn(await make.user());
    const profile = new ProfilePage(page);
    await profile.goto();
    let sent = 0;
    page.on('request', r => { if (r.url().endsWith('/auth/change-password')) sent++; });

    await profile.fillPasswords('not-my-password', strongPassword());
    await profile.changePassword().click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(profile.changePassword()).toBeEnabled();

    expect(sent, 'each attempt counts against the password rate limit').toBe(1);
  });

  test('TC-UI-PW-14 the change button waits until every rule is met', async ({ page, make, signIn }) => {
    const user = await make.user();
    await signIn(user);
    const profile = new ProfilePage(page);
    await profile.goto();

    await profile.fillPasswords(user.password, 'weak');
    await expect(profile.changePassword()).toBeDisabled();

    await profile.fillPasswords(user.password, strongPassword(), 'different');
    await expect(profile.changePassword()).toBeDisabled();
    await expect(page.getByText('These two do not match.')).toBeVisible();
  });

  test('TC-UI-PW-15 the name field stops at the server limit', regression('BUG-013'), async ({ page, make, signIn }) => {
    const user = await make.user();
    await signIn(user);
    const profile = new ProfilePage(page);
    await profile.goto();

    await profile.fullName().fill('n'.repeat(101));

    await expect(profile.fullName()).toHaveValue('n'.repeat(100));
    await profile.save().click();
    await expect(page.getByRole('status')).toContainText('Profile updated');
    expect(userByUsername(user.username)!.full_name).toHaveLength(100);
  });

  test('TC-UI-PW-16 an over-long name that gets past the field is explained', regression('BUG-013'), async ({ page, make, signIn }) => {
    const user = await make.user();
    await signIn(user);
    const profile = new ProfilePage(page);
    await profile.goto();

    await profile.fullName().evaluate(field => field.removeAttribute('maxlength'));
    await profile.fullName().fill('n'.repeat(101));
    await profile.save().click();

    await expect(page.getByRole('alert')).toContainText('at most 100 characters');
    expect(userByUsername(user.username)!.full_name).toBeNull();
  });
});
