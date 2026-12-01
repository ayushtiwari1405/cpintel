// Every API route the application declares, read from its controllers, so a route added
// later is covered without anyone listing it.
import fs from 'node:fs';
import path from 'node:path';
import type { Method } from './api';

export interface Route {
  method: Method;
  // As declared, such as /api/v1/admin/users/{userId}.
  path: string;
  controller: string;
  superOnly: boolean;
}

const appDir = path.resolve(process.env.CPINTEL_DIR ?? path.join(__dirname, '..', '..'));
const sourceDir = path.join(appDir, 'backend/src/main/java/com/cpintel');

const MAPPING = /^@(Get|Post|Put|Patch|Delete)Mapping(?:\((.*)\))?/s;
const SUPER = /^@PreAuthorize\(.*(HAS_SUPER|SUPER_ADMIN)/s;

const quoted = (args: string | undefined) => {
  if (!args) return '';
  // Only the path: "consumes" and "produces" are named arguments.
  const named = /(?:^|,)\s*(?:value|path)\s*=\s*"([^"]*)"/.exec(args)?.[1];
  return named ?? /^\s*"([^"]*)"/.exec(args)?.[1] ?? '';
};

// Annotations with their (possibly multi-line) arguments, and the declarations after them.
function statements(source: string): string[] {
  const out: string[] = [];
  let open = '';
  let depth = 0;
  for (const raw of source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    if (!open && !line.startsWith('@')) { out.push(line); continue; }
    open += (open ? ' ' : '') + line;
    depth += (line.replace(/"[^"]*"/g, '').match(/\(/g)?.length ?? 0)
      - (line.replace(/"[^"]*"/g, '').match(/\)/g)?.length ?? 0);
    if (depth <= 0) { out.push(open); open = ''; depth = 0; }
  }
  return out;
}

function parse(file: string): Route[] {
  const routes: Route[] = [];
  const controller = path.basename(file, '.java');
  let base = '';
  let classSuper = false;
  let inClass = false;
  let pending: string[] = [];
  for (const statement of statements(fs.readFileSync(file, 'utf8'))) {
    if (statement.startsWith('@')) { pending.push(statement); continue; }
    if (!inClass) {
      if (/\bclass\s/.test(statement)) {
        const mapping = pending.find(a => a.startsWith('@RequestMapping('));
        base = quoted(mapping?.slice('@RequestMapping('.length, -1));
        classSuper = pending.some(a => SUPER.test(a));
        inClass = true;
        pending = [];
      }
      continue;
    }
    for (const annotation of pending) {
      const match = MAPPING.exec(annotation);
      if (!match) continue;
      routes.push({
        method: match[1].toUpperCase() as Method,
        path: base + quoted(match[2]),
        controller,
        superOnly: classSuper || pending.some(a => SUPER.test(a)),
      });
    }
    pending = [];
  }
  return routes;
}

const javaFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? javaFiles(path.join(dir, entry.name))
    : entry.name.endsWith('Controller.java') ? [path.join(dir, entry.name)] : []);

export const routes: Route[] = javaFiles(sourceDir).flatMap(parse)
  .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

// How many mapping annotations the source holds; parse() must find every one.
export const declaredMappings = javaFiles(sourceDir).reduce((total, file) => total
  + (fs.readFileSync(file, 'utf8').match(/^\s*@(Get|Post|Put|Patch|Delete)Mapping\b/gm)?.length ?? 0), 0);

// A concrete address for a route: ids become 1 unless given.
export function address(route: Route, values: Record<string, string | number> = {}): string {
  return route.path.replace(/\{(\w+)(?::([^}]*))?\}/g, (_, name: string, pattern?: string) =>
    String(values[name] ?? (pattern?.includes('|') ? pattern.split('|')[0]
      : /platform/i.test(name) ? 'DOMJUDGE' : '1')));
}

// Routes the application opens to callers who have not signed in.
export const PUBLIC = new Set([
  'POST /api/v1/auth/register',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/forgot-password',
  'POST /api/v1/auth/reset-password',
  'GET /api/version',
  'GET /api/v1/desktop/release',
  'GET /api/v1/desktop/download/{name:.+}',
]);

export const key = (route: Route) => `${route.method} ${route.path}`;
