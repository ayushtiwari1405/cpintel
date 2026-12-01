// Every page renders for the people allowed on it, and its controls can be named.
import type { Page, Request } from '@playwright/test';
import { minutesFromNow, unique } from '../../support/data';
import { stackEnv } from '../../support/env';
import { expect, finding, test } from '../../support/fixtures';
import type { Factory } from '../../support/factory';

const STUDENT_PAGES = ['/dashboard', '/analytics', '/recommendations', '/roadmap', '/roadmap/gauntlet',
  '/practice', '/compete', '/exams', '/labs', '/platforms', '/teams', '/groups', '/evaluate', '/profile',
  '/questions', '/visualise', '/download', '/extension'];
const PUBLIC_PAGES = ['/login', '/forgot-password', '/reset-password?token=x', '/download'];
const ADMIN_PAGES = ['/admin', '/admin/users', '/admin/audit', '/admin/contest-files', '/admin/classrooms',
  '/admin/teams', '/admin/groups', '/admin/exams'];
const DETAIL_PAGES = ['classroom', 'class dashboard', 'student', 'new lab', 'team', 'examination'] as const;

const superAccount = () => ({ username: stackEnv().adminEmail, password: stackEnv().adminPassword });

// Crashes and server errors seen while a page is open.
async function watch(page: Page) {
  // Leave the current page first: WebKit reports requests cancelled by a navigation as errors.
  if (page.url() !== 'about:blank') await page.goto('about:blank');
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(`script error: ${error.message}`));
  page.on('response', response => {
    if (response.status() >= 500) problems.push(`${response.status()} ${response.url()}`);
  });
  return problems;
}

// Requests still in flight, per page. Playwright's "networkidle" does not always fire in Firefox.
const traffic = new WeakMap<Page, { pending: Set<Request>; last: number }>();

test.beforeEach(({ page }) => {
  const seen = { pending: new Set<Request>(), last: Date.now() };
  traffic.set(page, seen);
  const done = (request: Request) => { seen.pending.delete(request); seen.last = Date.now(); };
  page.on('request', request => { seen.pending.add(request); seen.last = Date.now(); });
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  // A new document abandons whatever the old one was still waiting for.
  page.on('framenavigated', frame => { if (frame.url() === 'about:blank') seen.pending.clear(); });
});

async function settle(page: Page) {
  await expect(page.locator('#root')).not.toBeEmpty();
  const seen = traffic.get(page)!;
  await expect.poll(() => seen.pending.size === 0 && Date.now() - seen.last > 500, {
    message: 'the page finished loading', timeout: 20_000,
  }).toBe(true);
  await expect(page.getByText(/Something went wrong in/)).toHaveCount(0);
}

// Visible controls with no accessible name.
async function unnamed(page: Page) {
  const missing: string[] = [];
  for (const role of ['button', 'link', 'textbox', 'combobox', 'checkbox', 'spinbutton'] as const) {
    const all = await page.getByRole(role).count();
    const named = await page.getByRole(role, { name: /\S/ }).count();
    if (all === named) continue;
    for (const control of await page.getByRole(role).all()) {
      const name = await control.evaluate(el => (el as HTMLElement).outerHTML.slice(0, 160));
      const snapshot = await control.ariaSnapshot();
      if (!/^- \w+ "[^"]*\S/.test(snapshot)) missing.push(`${role}: ${name}`);
    }
  }
  return missing;
}

async function detailPath(make: Factory, page: (typeof DETAIL_PAGES)[number]) {
  const student = await make.user();
  const room = await make.classroom();
  const team = await make.team(room.classroomId, [student]);
  const { eventId } = await make.event(room.classroomId, {
    teamIds: [team.groupId], startsAt: minutesFromNow(600), endsAt: minutesFromNow(690), name: unique('smoke'),
  });
  const base = `/admin/classrooms/${room.classroomId}`;
  return {
    classroom: base, 'class dashboard': `${base}/dashboard`, student: `${base}/students/${student.userId}`,
    'new lab': `${base}/labs/new`, team: `/admin/teams/${team.groupId}`, examination: `/admin/exams/${eventId}`,
  }[page];
}

PUBLIC_PAGES.forEach(path => {
  test(`TC-UI-PAGE-PUBLIC ${path} renders signed out`, async ({ page }) => {
    const problems = await watch(page);

    await page.goto(path);
    await settle(page);

    expect(problems).toEqual([]);
  });
});

STUDENT_PAGES.forEach(path => {
  test(`TC-UI-PAGE-USER ${path} renders for a new account`, async ({ page, make, signIn }) => {
    await signIn(await make.user());
    const problems = await watch(page);

    await page.goto(path);
    await settle(page);

    expect(problems).toEqual([]);
  });
});

ADMIN_PAGES.forEach(path => {
  test(`TC-UI-PAGE-ADMIN ${path} renders in the console`, async ({ page, signIn }) => {
    await signIn(superAccount());
    const problems = await watch(page);

    await page.goto(path);
    await settle(page);

    await expect(page).toHaveURL(new RegExp(`${path}$|/admin/teams$`));
    expect(problems).toEqual([]);
  });
});

DETAIL_PAGES.forEach(name => {
  test(`TC-UI-PAGE-DETAIL the ${name} page renders`, async ({ page, make, signIn }) => {
    const path = await detailPath(make, name);
    await signIn(superAccount());
    const problems = await watch(page);

    await page.goto(path);
    await settle(page);

    expect(problems).toEqual([]);
  });
});

test.describe('Controls have names', () => {
  // OPEN FINDINGS: controls a screen reader cannot name.
  const OPEN: Record<string, string> = {
    '/practice': 'an icon-only button on the practice page has no accessible name',
    '/admin/users': 'the role and status filters have no label',
    '/admin/audit': 'the audit filters have no label',
    '/admin/exams': 'the classroom filter has no label',
    '/admin/teams': 'the classroom filter has no label',
    '/admin/groups': 'the classroom filter has no label',
  };
  const known = (path: string) => OPEN[path] ? finding(OPEN[path]) : {};

  for (const path of PUBLIC_PAGES) {
    test(`TC-UI-NAME-PUBLIC ${path}`, async ({ page }) => {
      await page.goto(path);
      await settle(page);

      expect(await unnamed(page)).toEqual([]);
    });
  }

  for (const path of ['/dashboard', '/analytics', '/roadmap', '/practice', '/exams', '/labs', '/platforms', '/teams', '/profile']) {
    test(`TC-UI-NAME-USER ${path}`, known(path), async ({ page, make, signIn }) => {
      test.fail(path in OPEN);
      await signIn(await make.user());
      await page.goto(path);
      await settle(page);

      expect(await unnamed(page)).toEqual([]);
    });
  }

  for (const path of ADMIN_PAGES) {
    test(`TC-UI-NAME-ADMIN ${path}`, known(path), async ({ page, signIn }) => {
      test.fail(path in OPEN);
      await signIn(superAccount());
      await page.goto(path);
      await settle(page);

      expect(await unnamed(page)).toEqual([]);
    });
  }
});
