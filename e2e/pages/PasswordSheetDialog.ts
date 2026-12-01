import { expect, type Download, type Page } from '@playwright/test';

export class PasswordSheetDialog {
  constructor(private readonly page: Page) {}

  root = () => this.page.getByRole('dialog').filter({ hasText: 'Password sheets' });
  message = () => this.root().getByLabel('Message');
  subject = () => this.root().getByLabel('Subject');
  download = () => this.root().getByRole('button', { name: 'Download PDF' });
  email = () => this.root().getByRole('button', { name: /^Email (\d+|the \d+)/ });
  sendNow = () => this.root().getByRole('button', { name: 'Send now' });
  cancel = () => this.root().getByRole('button', { name: 'Cancel' });
  close = () => this.root().getByRole('button', { name: 'Close' }).last();

  async open(button = 'Create password sheet') {
    await this.page.getByRole('button', { name: button, exact: true }).click();
    await expect(this.message()).toBeVisible();
  }

  // The downloaded file as one byte per character.
  async pdf(): Promise<{ name: string; content: string; pages: number }> {
    const waiting: Promise<Download> = this.page.waitForEvent('download');
    await this.download().click();
    const file = await waiting;
    // Streamed, because a browser run in a container has no local file to point at.
    const chunks: Buffer[] = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk as Buffer);
    const content = Buffer.concat(chunks).toString('latin1');
    return {
      name: file.suggestedFilename(), content,
      pages: content.match(/\/Type \/Page\b/g)?.length ?? 0,
    };
  }
}
