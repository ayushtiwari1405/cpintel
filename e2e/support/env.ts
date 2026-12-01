import fs from 'node:fs';
import path from 'node:path';

export const stackDir = path.resolve(__dirname, '..', '.stack');

export interface StackEnv {
  webUrl: string;
  apiUrl: string;
  judgeUrl: string;
  backendLog: string;
  mailFile: string;
  mailFrom: string;
  jwtSecret: string;
  adminEmail: string;
  adminPassword: string;
}

// Written by stack:up.
export function stackEnv(): StackEnv {
  const file = path.join(stackDir, 'env.json');
  if (!fs.existsSync(file)) {
    throw new Error('The E2E stack is not running. Start it with: npm run stack:up');
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export const sessionFile = path.join(stackDir, 'session.json');

// cpintel.rate-limit.account.limit as stack.mjs sets it: sign-ins per account per 5 minutes.
export const ACCOUNT_LIMIT = 10;
