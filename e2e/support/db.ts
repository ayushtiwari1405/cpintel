import { execFileSync } from 'node:child_process';

const psql = (sql: string, vars: Record<string, string | number>) => {
  const args = ['exec', '-i', 'cpintel-suite-postgres', 'psql', '-U', 'cpintel', '-d', 'cpintel',
    '--no-psqlrc', '--tuples-only', '--no-align', '-v', 'ON_ERROR_STOP=1'];
  for (const [name, value] of Object.entries(vars)) args.push('-v', `${name}=${value}`);
  return execFileSync('docker', args, { input: sql, encoding: 'utf8' });
};

// Change rows directly, only to set up states the API cannot produce (older data, elapsed time).
export function execSql(sql: string, vars: Record<string, string | number> = {}) {
  psql(`${sql};`, vars);
}

// Query the database; pass values as vars and reference them as :'name'.
export function query<T = Record<string, unknown>>(
  sql: string, vars: Record<string, string | number> = {},
): T[] {
  const output = psql(`SELECT coalesce(json_agg(t), '[]'::json) FROM (${sql}) t;`, vars);
  return JSON.parse(output) as T[];
}

export interface UserRecord {
  user_id: number;
  username: string;
  email: string;
  full_name: string | null;
  role: string;
  is_active: boolean;
  password_hash: string;
  password_changed_at: string | null;
}

export function userByUsername(username: string): UserRecord | undefined {
  return query<UserRecord>(`SELECT * FROM users WHERE username = :'username'`, { username })[0];
}
