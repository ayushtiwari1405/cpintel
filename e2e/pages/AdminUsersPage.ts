import type { Page } from '@playwright/test';

export class AdminUsersPage {
  constructor(private readonly page: Page) {}

  search = () => this.page.getByPlaceholder('Search by username, email or name');
  newAccount = () => this.page.getByRole('button', { name: 'New account' });
  dialog = () => this.page.locator('form').filter({ hasText: 'New account' });
  username = () => this.dialog().getByLabel('Username');
  email = () => this.dialog().getByLabel('Email');
  fullName = () => this.dialog().getByLabel('Full name');
  password = () => this.dialog().getByLabel('Password');
  role = () => this.dialog().getByRole('combobox');
  create = () => this.dialog().getByRole('button', { name: 'Create account' });

  // Table row of one account.
  row = (username: string) => this.page.getByRole('row').filter({ hasText: `${username}@` });

  async goto() {
    await this.page.goto('/admin/users');
    await this.search().waitFor();
  }

  // Search for an account and return its row.
  async find(username: string) {
    await this.search().fill(username);
    const row = this.row(username);
    await row.waitFor();
    return row;
  }

  async openCreate() {
    await this.newAccount().click();
    await this.username().waitFor();
  }

  async fillCreate(account: { username: string; email: string; password: string; fullName?: string }) {
    await this.username().fill(account.username);
    await this.email().fill(account.email);
    if (account.fullName) await this.fullName().fill(account.fullName);
    await this.password().fill(account.password);
  }
}
