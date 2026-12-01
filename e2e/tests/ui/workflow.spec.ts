// Critical browser workflows.
import { minutesFromNow, unique } from '../../support/data';
import { query } from '../../support/db';
import { stackEnv } from '../../support/env';
import { regression, expect, test } from '../../support/fixtures';
import { LoginPage } from '../../pages/LoginPage';

const superAccount = () => ({ username: stackEnv().adminEmail, password: stackEnv().adminPassword });

test('TC-UI-WF-01 classroom, then team, then member, as the super admin sees them', async ({ page, make, signIn, api, superAdmin }) => {
  const room = unique('Room');
  const team = unique('Team');
  const student = await make.user();
  await signIn(superAccount());

  await test.step('create a classroom', async () => {
    // Creating during the first load hides the new tile (BUG-027, TC-UI-WF-06).
    const listed = page.waitForResponse(r => r.url().endsWith('/admin/classrooms') && r.ok());
    await page.goto('/admin/classrooms');
    await listed;
    await page.getByRole('button', { name: 'New classroom' }).click();
    const form = page.locator('#new-classroom');
    await form.getByLabel('Name', { exact: true }).fill(room);
    await form.getByLabel('DOMjudge URL').fill(make.judgeUrl());
    await form.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('link', { name: new RegExp(room) })).toBeVisible();
    expect(query(`SELECT 1 FROM classrooms WHERE name = :'n'`, { n: room })).toHaveLength(1);
  });

  const groupId = await test.step('create a team in it', async () => {
    const listed = page.waitForResponse(r => r.url().endsWith('/admin/groups') && r.ok());
    await page.goto('/admin/teams');
    await listed;
    const form = page.locator('#new-team');
    await form.getByRole('combobox').selectOption({ label: room });
    await form.getByLabel('Name', { exact: true }).fill(team);
    await form.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('link', { name: new RegExp(team) })).toBeVisible();
    return query<{ group_id: number }>(
      `SELECT group_id FROM contest_groups WHERE name = :'n'`, { n: team })[0].group_id;
  });

  await test.step('the member appears on the team page', async () => {
    await api.post(`/admin/groups/${groupId}/members`, {
      token: superAdmin.token, data: { userId: student.userId },
    });
    await page.getByRole('link', { name: new RegExp(team) }).click();
    await expect(page.getByText(student.username).first()).toBeVisible();
  });
});

test('TC-UI-WF-02 an unreachable judge is reported and nothing saved', async ({ page, signIn }) => {
  const room = unique('Dead');
  await signIn(superAccount());
  await page.goto('/admin/classrooms');
  await page.getByRole('button', { name: 'New classroom' }).click();
  const form = page.locator('#new-classroom');
  await form.getByLabel('Name', { exact: true }).fill(room);
  await form.getByLabel('DOMjudge URL').fill('http://127.0.0.1:1/judge');

  await form.getByRole('button', { name: 'Create' }).click();

  await expect(page.getByRole('alert')).toContainText('Could not reach DOMjudge');
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue(room);
  expect(query(`SELECT 1 FROM classrooms WHERE name = :'n'`, { n: room })).toHaveLength(0);
});

test('TC-UI-WF-03 a duplicate team name is reported', async ({ page, make, signIn }) => {
  const room = await make.classroom();
  const team = await make.team(room.classroomId);
  await signIn(superAccount());
  await page.goto('/admin/teams');
  const form = page.locator('#new-team');

  await form.getByRole('combobox').selectOption({ label: room.name });
  await form.getByLabel('Name', { exact: true }).fill(team.name);
  await form.getByRole('button', { name: 'Create' }).click();

  await expect(page.getByRole('alert')).toContainText('already exists');
});

test('TC-UI-WF-04 a candidate signs in to a running examination and is held to it', async ({ page, make, api }) => {
  const exam = await make.examWithCandidate({ startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60) });
  const login = new LoginPage(page);

  await test.step('the examination password opens examination mode', async () => {
    await login.goto();
    await login.signIn(exam.student.username, exam.passcode);
    await expect(page).toHaveURL(/\/exam$/);
    await expect(page.getByText(/Examination mode/).first()).toBeVisible();
  });

  await test.step('no other page can be opened', async () => {
    for (const path of ['/dashboard', '/profile', '/practice', '/admin']) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/exam$/);
    }
  });

  await test.step('the account password is refused while the paper runs', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
    // Running exams are re-read every 30 s.
    await expect.poll(async () => (await api.login(exam.student.username, exam.student.password)).status,
      { timeout: 45_000, intervals: [3_000] }).toBe(401);
    await login.signIn(exam.student.username, exam.student.password);
    await expect(page.getByRole('alert').last()).toContainText('is running');
    await expect(page).toHaveURL(/\/login/);
  });
});

test('TC-UI-WF-05 after the paper ends the account password works again', async ({ page, make, signIn }) => {
  const exam = await make.examWithCandidate({ startsAt: minutesFromNow(-1), endsAt: minutesFromNow(60) });
  await make.lifecycle(exam.eventId, 'ENDED');

  // Lock lifts on the next re-read.
  await expect(async () => {
    await signIn(exam.student);
  }).toPass({ timeout: 45_000, intervals: [3_000] });

  await expect(page).toHaveURL(/\/dashboard/);
});

test('TC-UI-WF-06 a classroom created while the list is loading still appears', regression('BUG-027'), async ({ page, make, signIn }) => {
  const room = unique('Early');
  await signIn(superAccount());
  let held = false;
  // Hold the first list reply, fetched before the classroom exists.
  await page.route('**/api/v1/admin/classrooms', async route => {
    if (held || route.request().method() !== 'GET') return route.continue();
    held = true;
    const stale = await route.fetch();
    await new Promise(resolve => setTimeout(resolve, 4_000));
    await route.fulfill({ response: stale });
  });
  await page.goto('/admin/classrooms');
  await page.getByRole('button', { name: 'New classroom' }).click();
  const form = page.locator('#new-classroom');
  await form.getByLabel('Name', { exact: true }).fill(room);
  await form.getByLabel('DOMjudge URL').fill(make.judgeUrl());

  await form.getByRole('button', { name: 'Create' }).click();

  await expect(page.getByRole('status')).toContainText(`Created ${room}`);
  await expect(page.getByRole('link', { name: new RegExp(room) })).toBeVisible();
});

