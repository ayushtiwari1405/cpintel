// Password sheets: one message, downloaded as a PDF or emailed to each person.
import type { Page } from '@playwright/test';
import { minutesFromNow, strongPassword, unique } from '../../support/data';
import { query } from '../../support/db';
import { stackEnv } from '../../support/env';
import { expect, regression, test } from '../../support/fixtures';
import { mailTo, waitForMail } from '../../support/mailbox';
import { AdminUsersPage } from '../../pages/AdminUsersPage';
import { PasswordSheetDialog } from '../../pages/PasswordSheetDialog';

const superAccount = () => ({ username: stackEnv().adminEmail, password: stackEnv().adminPassword });

// Create an account in the console and open its sheet.
async function newAccountSheet(page: Page, prefix = 'sheet') {
  const users = new AdminUsersPage(page);
  const username = unique(prefix);
  const account = { username, email: `${username}@e2e.test`, password: strongPassword(), fullName: 'Asha (Rao)' };
  await users.goto();
  await users.openCreate();
  await users.fillCreate(account);
  await users.create().click();
  const sheet = new PasswordSheetDialog(page);
  await sheet.open();
  return { account, sheet };
}

test.beforeEach(async ({ signIn }) => { await signIn(superAccount()); });

test('TC-UI-SHEET-01 a new account’s sheet downloads as a one-page PDF', async ({ page }) => {
  const { account, sheet } = await newAccountSheet(page);

  const file = await sheet.pdf();

  expect(file.name).toBe(`${account.username}-password-sheet.pdf`);
  expect(file.content.startsWith('%PDF-')).toBe(true);
  expect(file.pages).toBe(1);
  expect(file.content).toContain(account.username);
  expect(file.content).toContain(account.password);
  // Brackets are escaped inside PDF text.
  expect(file.content).toContain('Asha \\(Rao\\)');
});

test('TC-UI-SHEET-02 nothing is mailed until it is confirmed', async ({ page }) => {
  const { account, sheet } = await newAccountSheet(page);

  await sheet.email().click();

  await expect(sheet.root()).toContainText(`Send this password to ${account.email}`);
  await expect(sheet.root()).toContainText(stackEnv().mailFrom);
  await sheet.cancel().click();
  await expect(sheet.sendNow()).toHaveCount(0);
  expect(mailTo(account.email)).toEqual([]);
});

test('TC-UI-SHEET-03 confirming mails the filled-in message', regression('mail with two bodies (411ce98)'), async ({ page }) => {
  const { account, sheet } = await newAccountSheet(page);

  await sheet.email().click();
  await sheet.sendNow().click();

  await expect(sheet.root()).toContainText('1 of 1 handed to the mail server.');
  const mail = await waitForMail(account.email);
  expect(mail.subject).toBe('Your CPIntel account');
  expect(mail.text).toContain(account.password);
  expect(mail.text).toContain(account.username);
  expect(mail.text).toContain(stackEnv().webUrl);
  expect(mail.text).not.toContain('{{');
  expect(mail.html).toContain('<code');
});

test('TC-UI-SHEET-04 an unknown value blocks both the download and the email', async ({ page }) => {
  const { sheet } = await newAccountSheet(page);

  await sheet.message().fill('Hello {{nickname}} {{password}}');

  await expect(sheet.root()).toContainText('There is no value called {{nickname}}');
  await expect(sheet.download()).toBeDisabled();
  await expect(sheet.email()).toBeDisabled();
});

test('TC-UI-SHEET-05 another script cannot be printed but can be emailed', async ({ page }) => {
  const { account, sheet } = await newAccountSheet(page);

  await sheet.message().fill('नमस्ते {{username}} {{password}}');

  await expect(sheet.root()).toContainText('can only print English and western European characters');
  await expect(sheet.download()).toBeDisabled();
  await sheet.email().click();
  await sheet.sendNow().click();
  expect((await waitForMail(account.email)).text).toContain(`नमस्ते ${account.username}`);
});

test('TC-UI-SHEET-06 the password is kept out of the subject', async ({ page }) => {
  const { sheet } = await newAccountSheet(page);

  await sheet.subject().fill('Your password is {{password}}');

  await expect(sheet.root()).toContainText('Keep the password out of the subject.');
  await expect(sheet.email()).toBeDisabled();
});

for (const [n, what, change, reason] of [
  ['07', 'a blank subject', { subject: '   ' }, 'Give the email a subject.'],
  ['08', 'an empty message', { message: '' }, 'Finish the message first.'],
  ['09', 'a message of 201 lines', { message: Array(201).fill('{{password}}').join('\n') }, 'too long to email'],
] as const) {
  test(`TC-UI-SHEET-${n} ${what} cannot be sent`, async ({ page }) => {
    const { sheet } = await newAccountSheet(page);

    if ('subject' in change) await sheet.subject().fill(change.subject);
    if ('message' in change) await sheet.message().fill(change.message);

    await expect(sheet.root()).toContainText(reason);
    await expect(sheet.email()).toBeDisabled();
  });
}

test('TC-UI-SHEET-10 a message without the password is warned about', async ({ page }) => {
  const { sheet } = await newAccountSheet(page);

  await sheet.message().fill('Hello {{name}}');

  await expect(sheet.root()).toContainText('nobody will be given one');
});

test('TC-UI-SHEET-11 the wording is remembered, the password is not', async ({ page }) => {
  const { account, sheet } = await newAccountSheet(page);
  await sheet.message().fill('Remembered wording {{password}}');

  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).toContain('Remembered wording');
  expect(stored).not.toContain(account.password);
  expect(stored).not.toContain(account.username);

  await sheet.root().getByRole('button', { name: 'Restore the original wording' }).click();
  await expect(sheet.message()).toHaveValue(/An account has been created for you/);
});

test('TC-UI-SHEET-12 a refused mailbox is named with its reason', async ({ page }) => {
  const { account, sheet } = await newAccountSheet(page, 'bounce');

  await sheet.email().click();
  await sheet.sendNow().click();

  await expect(sheet.root()).toContainText(`${account.username}: The mail server did not accept it.`);
  await expect(sheet.email()).toBeEnabled();
});

test('TC-UI-SHEET-13 a failed request is reported and nothing is claimed sent', async ({ page }) => {
  const { account, sheet } = await newAccountSheet(page);
  await page.route('**/api/v1/admin/users/password-mail', route =>
    route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue());

  await sheet.email().click();
  await sheet.sendNow().click();

  await expect(sheet.email()).toBeVisible();
  await expect(sheet.root()).not.toContainText('handed to the mail server');
  expect(mailTo(account.email)).toEqual([]);
});

for (const [n, what, handler, text] of [
  ['14', 'mail is not set up', { status: 200, body: { success: true, data: { configured: false, from: null } } }, 'Email is not set up on this server'],
  ['15', 'the mail status cannot be read', { status: 500, body: { code: 'INTERNAL_ERROR', message: 'x' } }, 'Could not check whether email is set up'],
] as const) {
  test(`TC-UI-SHEET-${n} when ${what}, only the download is offered`, async ({ page }) => {
    await page.route('**/api/v1/admin/users/password-mail', route => route.fulfill({
      status: handler.status, contentType: 'application/json', body: JSON.stringify(handler.body),
    }));

    const { sheet } = await newAccountSheet(page);

    await expect(sheet.root()).toContainText(text, { timeout: 20_000 });
    await expect(sheet.email()).toHaveCount(0);
    await expect(sheet.download()).toBeEnabled();
  });
}

test('TC-UI-SHEET-16 a newly set password gets its own sheet', async ({ page, make }) => {
  const user = await make.user();
  const users = new AdminUsersPage(page);
  await users.goto();
  const row = await users.find(user.username);
  await row.getByRole('button', { name: 'Set a new password and sign them out everywhere' }).click();
  await page.getByRole('button', { name: 'Set it' }).click();
  const issued = (await page.locator('code').textContent())!.trim();
  const sheet = new PasswordSheetDialog(page);
  await sheet.open();

  const file = await sheet.pdf();

  expect(file.content).toContain(issued);
  expect(file.content).not.toContain(user.password);
});

test('TC-UI-SHEET-17 a roster import gives one page per new account', async ({ page, make }) => {
  const team = await make.team((await make.classroom()).classroomId);
  const names = [unique('ros'), unique('ros'), unique('ros')];
  await page.goto(`/admin/teams/${team.groupId}`);
  await page.getByPlaceholder(/email|username/i).last().waitFor();
  await page.locator('textarea').first().fill(`username,email\n${names.map(n => `${n},${n}@e2e.test`).join('\n')}`);
  // The judge-password panel below has a Preview button of its own.
  await page.getByRole('button', { name: 'Preview', exact: true }).first().click();
  await page.getByRole('button', { name: /^Import 3/ }).click();
  const sheet = new PasswordSheetDialog(page);
  await sheet.open('Create password sheets');

  const file = await sheet.pdf();

  expect(file.pages).toBe(3);
  for (const name of names) expect(file.content).toContain(name);
  await sheet.email().click();
  await sheet.sendNow().click();
  await expect(sheet.root()).toContainText('3 of 3 handed to the mail server.');
  for (const name of names) await waitForMail(`${name}@e2e.test`);
});

test.describe('Examination passwords', () => {
  async function passwordsTab(page: Page, eventId: number) {
    await page.goto(`/admin/exams/${eventId}`);
    await page.getByRole('button', { name: 'Passwords' }).or(page.getByRole('tab', { name: 'Passwords' })).click();
  }

  const stored = (eventId: number) => query<{ user_id: number; code: string }>(
    `SELECT user_id, code FROM exam_passcodes WHERE contest_id = :'e' ORDER BY user_id`, { e: eventId });

  async function draft(make: import('../../support/factory').Factory, count = 2) {
    const students = [];
    for (let i = 0; i < count; i++) students.push(await make.user());
    const { eventId } = await make.event((await make.classroom()).classroomId, {
      userIds: students.map(s => s.userId), startsAt: minutesFromNow(600), endsAt: minutesFromNow(690),
    });
    return { eventId, students };
  }

  test('TC-UI-SHEET-20 each candidate gets a page, with their own code', async ({ page, make }) => {
    const { eventId, students } = await draft(make, 3);
    await passwordsTab(page, eventId);
    await page.getByRole('button', { name: 'Issue passwords' }).click();
    const sheet = new PasswordSheetDialog(page);
    await sheet.open('Create password sheets');

    const file = await sheet.pdf();

    expect(file.pages).toBe(3);
    for (const student of students) expect(file.content).toContain(student.username);
    const codes = await page.locator('tbody code').allTextContents();
    for (const code of codes) expect(file.content).toContain(code.trim());
  });

  test('TC-UI-SHEET-21 one code is reissued while the examination is a draft', regression('reissue in a draft (516c97f)'), async ({ page, make }) => {
    const { eventId, students } = await draft(make);
    await passwordsTab(page, eventId);
    await page.getByRole('button', { name: 'Issue passwords' }).click();
    const row = page.getByRole('row').filter({ hasText: students[0].username });
    const before = (await row.locator('code').textContent())!;
    const saved = stored(eventId);

    await row.getByRole('button', { name: 'Reissue' }).click();

    await expect(row.locator('code')).not.toHaveText(before);
    await expect(page.getByRole('alert')).toHaveCount(0);
    const after = stored(eventId);
    expect(after.filter((c, i) => c.code !== saved[i].code)).toHaveLength(1);
  });

  test('TC-UI-SHEET-22 emailing a code warns what a mailed one gives up', async ({ page, make }) => {
    const { eventId, students } = await draft(make, 1);
    await passwordsTab(page, eventId);
    await page.getByRole('button', { name: 'Issue passwords' }).click();
    const code = (await page.locator('tbody code').textContent())!.trim();
    await page.getByRole('button', { name: `Password sheet for ${students[0].username}` }).click();
    const sheet = new PasswordSheetDialog(page);

    await sheet.email().click();
    await expect(sheet.root()).toContainText('can sign in for the examination as that candidate');
    await sheet.sendNow().click();

    await expect(sheet.root()).toContainText('1 of 1 handed to the mail server.');
    expect((await waitForMail(students[0].email)).text).toContain(code);
  });
});
