// Accessible names for fields and buttons.
import { regression, expect, test } from '../../support/fixtures';

test('TC-UI-A11Y-01 the sign-in fields are labelled', async ({ page }) => {
  await page.goto('/login');

  await expect(page.getByLabel('Email or username')).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
});

test('TC-UI-A11Y-02 the forgotten-password field is labelled', regression('BUG-014'), async ({ page }) => {
  await page.goto('/forgot-password');
  await expect(page.getByPlaceholder('you@example.com')).toBeVisible();

  await expect(page.getByLabel('Email')).toBeVisible({ timeout: 3_000 });
});

test('TC-UI-A11Y-03 the reset-password fields are labelled', regression('BUG-014'), async ({ page }) => {
  await page.goto('/reset-password?token=x');
  await expect(page.locator('input').first()).toBeVisible();

  await expect(page.getByLabel('New password')).toBeVisible({ timeout: 3_000 });
  await expect(page.getByLabel('Type it again')).toBeVisible({ timeout: 3_000 });
});

test('TC-UI-A11Y-04 every button on the reset page has a name', regression('BUG-014'), async ({ page }) => {
  await page.goto('/reset-password?token=x');
  await expect(page.locator('input').first()).toBeVisible();

  for (const button of await page.getByRole('button').all()) {
    await expect(button).toHaveAccessibleName(/\S/, { timeout: 3_000 });
  }
});

test('TC-UI-A11Y-05 sign-in works with the keyboard alone', async ({ page, make }) => {
  const user = await make.user();
  await page.goto('/login');
  await expect(page.getByLabel('Email or username')).toBeFocused();

  await page.keyboard.type(user.username);
  await page.keyboard.press('Tab');
  await page.keyboard.type(user.password);
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/dashboard/);
});
