import type { Page } from '@playwright/test';

export class ForgotPasswordPage {
  constructor(private readonly page: Page) {}

  // Exact: the sign-in page's "Email or username" is still there while this page loads.
  email = () => this.page.getByLabel('Email', { exact: true });
  submit = () => this.page.getByRole('button', { name: /Send me a link|Sending…/ });
  confirmation = () => this.page.getByRole('heading', { name: 'Check your email' });

  async request(email: string) {
    await this.page.goto('/forgot-password');
    await this.email().fill(email);
    await this.submit().click();
  }
}

export class ResetPasswordPage {
  constructor(private readonly page: Page) {}

  newPassword = () => this.page.getByLabel('New password');
  repeat = () => this.page.getByLabel('Type it again');
  submit = () => this.page.getByRole('button', { name: /Set my password|Setting it…/ });

  async goto(token: string) {
    await this.page.goto(`/reset-password?token=${encodeURIComponent(token)}`);
  }

  async setPassword(password: string, repeat = password) {
    await this.newPassword().fill(password);
    await this.repeat().fill(repeat);
  }
}
