import type { Page } from '@playwright/test';

export class ProfilePage {
  constructor(private readonly page: Page) {}

  fullName = () => this.page.getByLabel('Full name');
  save = () => this.page.getByRole('button', { name: /Save changes|Saving…/ });
  currentPassword = () => this.page.getByLabel('Current password');
  newPassword = () => this.page.getByLabel('New password');
  repeatPassword = () => this.page.getByLabel('Type it again');
  changePassword = () => this.page.getByRole('button', { name: /Change password and sign out|Changing…/ });

  // Waits for session renewal too, so a following reload cannot interrupt it.
  async goto() {
    const loaded = this.page.waitForResponse(r => r.url().endsWith('/users/me') && r.ok());
    await this.page.goto('/profile');
    await loaded;
    await this.fullName().waitFor();
  }

  async fillPasswords(current: string, next: string, repeat = next) {
    await this.currentPassword().fill(current);
    await this.newPassword().fill(next);
    await this.repeatPassword().fill(repeat);
  }
}
