import { randomBytes } from 'node:crypto';

// Unique across parallel workers.
export const unique = (prefix = 'u') => `${prefix}_${randomBytes(5).toString('hex')}`;

// Passes the password policy.
export const strongPassword = () => `Qz7#${randomBytes(8).toString('hex')}Vm`;

export const minutesFromNow = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();
