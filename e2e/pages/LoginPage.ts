import type { Locator, Page } from '@playwright/test';

export class LoginPage {
  readonly identifier: Locator;
  readonly password: Locator;
  readonly submit: Locator;

  constructor(private readonly page: Page) {
    this.identifier = page.getByLabel('Email or username');
    this.password = page.getByLabel('Password', { exact: true });
    this.submit = page.getByRole('button', { name: /^(Sign in|Signing in…)$/ });
  }

  async goto() {
    await this.page.goto('/login');
  }

  async signIn(identifier: string, password: string) {
    await this.identifier.fill(identifier);
    await this.password.fill(password);
    await this.submit.click();
  }
}
