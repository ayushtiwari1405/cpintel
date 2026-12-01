import { request } from '@playwright/test';
import fs from 'node:fs';
import { sessionFile, stackEnv } from './env';

// Check the stack and share one super admin token (avoids the sign-in limit).
export default async function globalSetup() {
  const env = stackEnv();
  const context = await request.newContext({ baseURL: env.apiUrl });
  const health = await context.get('/actuator/health').catch(() => null);
  if (!health?.ok()) {
    throw new Error(`Backend not healthy at ${env.apiUrl}. Run: npm run stack:down && npm run stack:up`);
  }
  // The suite is written for a closed deployment; refuse to run against an open one.
  const signUp = await context.post('/api/v1/auth/register', {
    data: {
      username: 'e2e_probe', email: 'e2e_probe@e2e.test', password: `Qz7#${Date.now()}probeVm`,
    },
  });
  if (signUp.status() !== 403) {
    throw new Error(`Self-registration must be closed, but sign-up answered ${signUp.status()}. `
      + 'Run: npm run stack:down && npm run stack:up');
  }
  const login = await context.post('/api/v1/auth/login', {
    data: { identifier: env.adminEmail, password: env.adminPassword },
  });
  if (!login.ok()) {
    throw new Error(`Super admin sign-in failed: ${login.status()} ${await login.text()}`);
  }
  const { data } = await login.json();
  fs.writeFileSync(sessionFile, JSON.stringify({
    token: data.accessToken, userId: data.user.userId, username: data.user.username,
  }), { mode: 0o600 });
  await context.dispose();
}
