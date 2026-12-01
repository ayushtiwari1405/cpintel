import { expect } from '@playwright/test';
import fs from 'node:fs';
import { stackEnv } from './env';

export interface Mail {
  from: string;
  to: string[];
  subject: string;
  // Decoded bodies; empty when the message has no such part.
  text: string;
  html: string;
  headers: Record<string, string>;
}

function decodeBytes(body: string, encoding: string): Buffer {
  if (encoding === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64');
  if (encoding === 'quoted-printable') {
    const bytes = body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/gi,
      (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    return Buffer.from(bytes, 'latin1');
  }
  return Buffer.from(body, 'utf8');
}

// =?UTF-8?Q?...?= and =?UTF-8?B?...?= words in a header.
const decodeHeader = (value: string) => value
  .replace(/\?=\s+=\?/g, '?==?')
  .replace(/=\?[^?]+\?([QB])\?([^?]*)\?=/gi, (_, kind, text) => (kind.toUpperCase() === 'B'
    ? Buffer.from(text, 'base64')
    : decodeBytes(text.replace(/_/g, ' '), 'quoted-printable')).toString('utf8'));

function parsePart(raw: string, into: Mail, top = false) {
  const split = raw.indexOf('\r\n\r\n');
  const head = raw.slice(0, split).replace(/\r\n[ \t]+/g, ' ');
  const body = raw.slice(split + 4);
  const headers: Record<string, string> = {};
  for (const line of head.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  if (top) {
    into.headers = headers;
    into.subject = decodeHeader(headers.subject ?? '');
  }
  const type = headers['content-type'] ?? 'text/plain';
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (/^multipart\//i.test(type) && boundary) {
    for (const piece of body.split(`--${boundary}`).slice(1)) {
      if (piece.startsWith('--')) break;
      parsePart(piece.replace(/^\r\n/, '').replace(/\r\n$/, ''), into);
    }
    return;
  }
  const text = decodeBytes(body, (headers['content-transfer-encoding'] ?? '').toLowerCase())
    .toString('utf8');
  if (/^text\/html/i.test(type)) into.html += text;
  else if (/^text\/plain/i.test(type)) into.text += text;
}

// Everything the application has sent to an address, oldest first.
export function mailTo(email: string): Mail[] {
  return fs.readFileSync(stackEnv().mailFile, 'utf8').split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as { from: string; to: string[]; raw: string })
    .filter(m => m.to.some(to => to.toLowerCase() === email.toLowerCase()))
    .map(m => {
      const mail: Mail = { from: m.from, to: m.to, subject: '', text: '', html: '', headers: {} };
      parsePart(m.raw, mail, true);
      return mail;
    });
}

export async function waitForMail(email: string, count = 1): Promise<Mail> {
  await expect.poll(() => mailTo(email).length, {
    message: `mail for ${email}`, timeout: 15_000,
  }).toBeGreaterThanOrEqual(count);
  return mailTo(email)[count - 1];
}

// Reset tokens mailed to an address, oldest first.
export function resetTokens(email: string): string[] {
  return mailTo(email).flatMap(mail => {
    const match = /\/reset-password\?token=([A-Za-z0-9_%-]+)/.exec(mail.text);
    return match ? [decodeURIComponent(match[1])] : [];
  });
}

export async function waitForResetToken(email: string, count = 1): Promise<string> {
  await expect.poll(() => resetTokens(email).length, {
    message: `reset mail for ${email}`, timeout: 15_000,
  }).toBeGreaterThanOrEqual(count);
  return resetTokens(email)[count - 1];
}
