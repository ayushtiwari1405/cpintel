import { test as base, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import { Api } from './api';
import { sessionFile, stackEnv } from './env';
import { Factory, type Account } from './factory';
import { LoginPage } from '../pages/LoginPage';

export interface SuperAdmin {
  token: string;
  userId: number;
  username: string;
}

interface Fixtures {
  api: Api;
  superAdmin: SuperAdmin;
  make: Factory;
  // Signs in through the UI and waits to land.
  signIn: (account: Pick<Account, 'username' | 'password'>, page?: Page) => Promise<void>;
  // A separate browser session.
  anotherPage: () => Promise<Page>;
}

export const test = base.extend<Fixtures>({
  api: async ({ playwright }, use) => {
    // Own cookie jar, separate from the browser.
    const context = await playwright.request.newContext();
    await use(new Api(context));
    await context.dispose();
  },

  superAdmin: async ({}, use) => {
    await use(JSON.parse(fs.readFileSync(sessionFile, 'utf8')));
  },

  make: async ({ api, superAdmin }, use) => {
    await use(new Factory(api, superAdmin.token));
  },

  signIn: async ({ page }, use) => {
    await use(async (account, target = page) => {
      const login = new LoginPage(target);
      await login.goto();
      await login.signIn(account.username, account.password);
      await expect(target).not.toHaveURL(/\/login/);
    });
  },

  anotherPage: async ({ browser }: { browser: Browser }, use) => {
    const contexts: Array<Awaited<ReturnType<Browser['newContext']>>> = [];
    await use(async () => {
      const context = await browser.newContext({ baseURL: stackEnv().webUrl });
      contexts.push(context);
      return context.newPage();
    });
    await Promise.all(contexts.map(c => c.close()));
  },
});

export { expect };

// Marks a test as the guard for a fixed defect in docs/bug-report.md.
export const regression = (id: string) => ({ annotation: { type: 'regression', description: id } });

// Marks a test for a problem that is still open in the application.
export const finding = (summary: string) => ({ annotation: { type: 'finding', description: summary } });
