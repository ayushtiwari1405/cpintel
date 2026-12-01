import { query } from './db';

export interface AuditRow {
  user_id: number | null;
  action: string;
  entity_id: string;
  // The whole row, to prove a secret is nowhere in it.
  row: string;
}

export const auditRows = (action: string, entityPrefix: string) => query<AuditRow>(
  `SELECT user_id, action, entity_id, row_to_json(a)::text AS row FROM audit_log a
    WHERE action = :'a' AND (entity_id = :'e' OR entity_id LIKE :'e' || ':%') ORDER BY created_at`,
  { a: action, e: entityPrefix });
