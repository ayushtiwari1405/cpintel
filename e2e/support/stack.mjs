#!/usr/bin/env node
// Isolated CPIntel stack: node support/stack.mjs up [--rebuild] | down | status | webkit

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stack = path.join(root, '.stack');
// This folder lives in the application repository; CPINTEL_DIR tests another checkout.
const appDir = path.resolve(process.env.CPINTEL_DIR ?? path.join(root, '..'));

// Chosen to stay clear of the development setup (5173, 8080, 5432, ...).
const PORTS = { backend: 28080, web: 25173, judge: 28090, smtp: 28025 };
const WEB_URL = `http://localhost:${PORTS.web}`;
const API_URL = `http://127.0.0.1:${PORTS.backend}`;
const JUDGE_URL = `http://127.0.0.1:${PORTS.judge}`;

const files = {
  env: path.join(stack, 'env.json'),
  pids: path.join(stack, 'pids.json'),
  backendLog: path.join(stack, 'backend.log'),
  webLog: path.join(stack, 'web.log'),
  judgeLog: path.join(stack, 'judge.log'),
  smtpLog: path.join(stack, 'smtp.log'),
  mail: path.join(stack, 'mail.jsonl'),
  fingerprint: path.join(stack, 'build.json'),
  dist: path.join(stack, 'frontend-dist'),
  backendBuild: path.join(stack, 'backend-build'),
  webkit: path.join(stack, 'webkit.json'),
};
const WEBKIT = { container: 'cpintel-suite-webkit', port: 28091 };

const secret = (bytes = 24) => randomBytes(bytes).toString('base64url');

function run(command, args, options = {}) {
  console.log(`$ ${command} ${args.join(' ')}`);
  execFileSync(command, args, { stdio: 'inherit', ...options });
}

function composeEnv(env) {
  return {
    ...process.env,
    CPINTEL_DIR: appDir,
    E2E_POSTGRES_PASSWORD: env.postgresPassword,
    E2E_MONGO_ROOT_PASSWORD: env.mongoRootPassword,
    E2E_MONGO_APP_PASSWORD: env.mongoAppPassword,
    E2E_REDIS_PASSWORD: env.redisPassword,
  };
}

const compose = (env, ...args) =>
  run('docker', ['compose', '-f', path.join(root, 'docker-compose.e2e.yml'), ...args], {
    env: composeEnv(env),
  });

async function reachable(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

const listening = port => new Promise(resolve => {
  const socket = net.connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
});

async function waitForPort(name, port, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (await listening(port)) return console.log(`${name} is up on port ${port}`);
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`${name} did not open port ${port} within ${seconds}s. See the logs in ${stack}.`);
}

async function waitFor(name, url, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (await reachable(url)) return console.log(`${name} is up at ${url}`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(`${name} did not answer at ${url} within ${seconds}s. See the logs in ${stack}.`);
}

// Hash of what a build is made from, so a changed application is rebuilt without being asked.
function fingerprint(...entries) {
  const hash = createHash('sha256');
  // Installed or generated, not sources.
  const skipped = new Set(['frontend/node_modules', 'frontend/dist', 'frontend/coverage',
    'frontend/public/mathjax'].map(entry => path.join(appDir, entry)));
  const visit = file => {
    if (!fs.existsSync(file) || skipped.has(file)) return;
    if (fs.statSync(file).isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) visit(path.join(file, name));
      return;
    }
    hash.update(path.relative(appDir, file)).update(fs.readFileSync(file));
  };
  for (const entry of entries) visit(path.join(appDir, entry));
  return hash.digest('hex');
}

const sources = () => ({
  backend: fingerprint('backend/pom.xml', 'backend/src/main'),
  frontend: fingerprint('frontend'),
});

function buildBackend(rebuild) {
  const target = path.join(files.backendBuild, 'target');
  const findJar = () => fs.existsSync(target)
    ? fs.readdirSync(target).find(f => f.endsWith('.jar') && !f.endsWith('-sources.jar'))
    : undefined;
  if (rebuild || !findJar()) {
    fs.rmSync(files.backendBuild, { recursive: true, force: true });
    const source = path.join(appDir, 'backend');
    fs.cpSync(source, files.backendBuild, {
      recursive: true,
      filter: from => path.relative(source, from).split(path.sep)[0] !== 'target',
    });
    run('./mvnw', ['-q', '-B', '-Dmaven.test.skip=true', 'package'], { cwd: files.backendBuild });
  }
  return path.join(target, findJar());
}

function buildFrontend(rebuild) {
  if (!rebuild && fs.existsSync(path.join(files.dist, 'index.html'))) return;
  const frontend = path.join(appDir, 'frontend');
  if (!fs.existsSync(path.join(frontend, 'node_modules'))) {
    throw new Error(`Run "npm ci" in ${frontend} first.`);
  }
  // What "npm run build" does first; the build goes elsewhere so frontend/dist is untouched.
  run('node', ['scripts/copy-mathjax.mjs'], { cwd: frontend });
  run('npx', ['vite', 'build', '--outDir', files.dist, '--emptyOutDir'], { cwd: frontend });
}

function start(command, args, logFile, env) {
  const log = fs.openSync(logFile, 'w');
  const child = spawn(command, args, {
    detached: true, stdio: ['ignore', log, log], env: { ...process.env, ...env },
  });
  child.unref();
  fs.closeSync(log);
  return child.pid;
}

async function up(rebuild) {
  if (await reachable(`${API_URL}/actuator/health`) && fs.existsSync(files.env)) {
    console.log('The E2E stack is already running. Use "down" first for a clean one.');
    return;
  }
  if (!fs.existsSync(path.join(appDir, 'backend', 'pom.xml'))) {
    throw new Error(`CPIntel not found at ${appDir}. Set CPINTEL_DIR.`);
  }
  fs.mkdirSync(stack, { recursive: true });

  // Fresh secrets each run, kept in git-ignored .stack/.
  const env = {
    webUrl: WEB_URL,
    apiUrl: API_URL,
    judgeUrl: JUDGE_URL,
    backendLog: files.backendLog,
    mailFile: files.mail,
    mailFrom: 'no-reply@e2e.test',
    postgresPassword: secret(),
    mongoRootPassword: secret(),
    mongoAppPassword: secret(),
    redisPassword: secret(),
    jwtSecret: secret(48),
    adminEmail: 'superadmin@e2e.test',
    adminPassword: `Sa1!${secret(18)}`,
  };

  const now = sources();
  const built = fs.existsSync(files.fingerprint)
    ? JSON.parse(fs.readFileSync(files.fingerprint, 'utf8')) : {};
  const jar = buildBackend(rebuild || built.backend !== now.backend);
  buildFrontend(rebuild || built.frontend !== now.frontend);
  fs.writeFileSync(files.fingerprint, JSON.stringify(now));

  fs.writeFileSync(files.env, JSON.stringify(env, null, 2), { mode: 0o600 });
  compose(env, 'down', '--volumes', '--remove-orphans');
  compose(env, 'up', '--detach', '--wait');

  fs.writeFileSync(files.mail, '');
  const pids = {};
  pids.smtp = start('node', [path.join(root, 'support/fake-smtp.mjs'), String(PORTS.smtp),
    files.mail], files.smtpLog);
  pids.judge = start('node', [path.join(root, 'support/fake-judge.mjs'), String(PORTS.judge)],
    files.judgeLog);
  pids.web = start('node', [path.join(root, 'support/web-server.mjs'), String(PORTS.web),
    files.dist, String(PORTS.backend)], files.webLog);

  const settings = {
    'server.port': PORTS.backend,
    'server.address': '127.0.0.1',
    // Raise per-address limits; keep the per-account limit testable.
    'cpintel.rate-limit.login.limit': 100000,
    'cpintel.rate-limit.recovery.limit': 100000,
    'cpintel.rate-limit.account.limit': 10,
    // Small, so the quota is testable.
    'cpintel.files.max-files': 5,
    // No calls to real third-party judges.
    'cpintel.platforms.codeforces.base-url': `${JUDGE_URL}/codeforces/api`,
    'cpintel.platforms.codeforces.web-url': `${JUDGE_URL}/codeforces`,
    'cpintel.platforms.leetcode.base-url': `${JUDGE_URL}/leetcode`,
    'cpintel.platforms.cses.base-url': `${JUDGE_URL}/cses`,
  };
  pids.backend = start('java', ['-Xmx1g', '-jar', jar,
    ...Object.entries(settings).map(([key, value]) => `--${key}=${value}`)],
  files.backendLog, {
    SPRING_PROFILES_ACTIVE: 'dev',
    SPRING_DATASOURCE_URL: 'jdbc:postgresql://127.0.0.1:25433/cpintel',
    SPRING_DATASOURCE_USERNAME: 'cpintel',
    SPRING_DATASOURCE_PASSWORD: env.postgresPassword,
    SPRING_DATA_MONGODB_URI:
      `mongodb://cpintel_app:${env.mongoAppPassword}@127.0.0.1:27028/cpintel?authSource=cpintel`,
    SPRING_DATA_REDIS_HOST: '127.0.0.1',
    SPRING_DATA_REDIS_PORT: '26379',
    SPRING_DATA_REDIS_PASSWORD: env.redisPassword,
    JWT_SECRET: env.jwtSecret,
    JWT_EXPIRY_MS: '3600000',
    // No self-registration: administrators create every account.
    CPINTEL_REGISTRATION_ENABLED: 'false',
    CPINTEL_ADMIN_EMAIL: env.adminEmail,
    CPINTEL_ADMIN_PASSWORD: env.adminPassword,
    // Mail goes to the fake SMTP server, where the tests read it.
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(PORTS.smtp),
    SMTP_USER: '',
    SMTP_PASSWORD: '',
    SMTP_AUTH: 'false',
    SMTP_STARTTLS: 'false',
    CPINTEL_MAIL_FROM: `CPIntel E2E <${env.mailFrom}>`,
    CPINTEL_MAIL_LOG_UNDELIVERED: 'false',
    CPINTEL_LAB_NETWORKS: '',
    CPINTEL_DESKTOP_REPOSITORY: '',
    CPINTEL_DESKTOP_GITHUB_TOKEN: '',
    CPINTEL_DESKTOP_DIR: '',
    CPINTEL_PUBLIC_URL: WEB_URL,
    CPINTEL_CORS_ALLOWED_ORIGINS: '',
    CPINTEL_SESSION_KEY: secret(48),
    CPINTEL_EXAM_PASSWORD_KEY: secret(48),
    CPINTEL_DOMJUDGE_CREDENTIAL_KEY: secret(48),
    // Never run submitted code here.
    CPINTEL_RUNNER_ENABLED: 'false',
    CPINTEL_RUNNER_URL: '',
  });
  fs.writeFileSync(files.pids, JSON.stringify(pids));

  await waitForPort('Fake mail server', PORTS.smtp, 20);
  await waitFor('Fake judge', `${JUDGE_URL}/judge/api/v4/info`, 20);
  await waitFor('Backend', `${API_URL}/actuator/health`, 180);
  await waitFor('Frontend', WEB_URL, 20);
  console.log('\nE2E stack ready. Run the suite with: npm test');
}

// For hosts missing WebKit's system libraries: serve it from Playwright's own image.
async function webkit() {
  const modules = path.join(root, 'node_modules');
  const { version } = JSON.parse(fs.readFileSync(path.join(modules, 'playwright-core/package.json'), 'utf8'));
  removeWebkit();
  run('docker', ['run', '--detach', '--rm', '--init', '--name', WEBKIT.container, '--network', 'host',
    '--user', 'pwuser', '--volume', `${modules}:/work/node_modules:ro`, '--workdir', '/work',
    `mcr.microsoft.com/playwright:v${version}-noble`, 'node', 'node_modules/playwright-core/cli.js',
    'run-server', '--host', '127.0.0.1', '--port', String(WEBKIT.port)]);
  fs.mkdirSync(stack, { recursive: true });
  fs.writeFileSync(files.webkit, JSON.stringify({ wsEndpoint: `ws://127.0.0.1:${WEBKIT.port}/` }));
  await waitForPort('WebKit server', WEBKIT.port, 60);
}

function removeWebkit() {
  if (!fs.existsSync(files.webkit)) return;
  execFileSync('docker', ['rm', '--force', WEBKIT.container], { stdio: 'ignore' });
  fs.rmSync(files.webkit);
}

function down() {
  removeWebkit();
  if (fs.existsSync(files.pids)) {
    for (const [name, pid] of Object.entries(JSON.parse(fs.readFileSync(files.pids, 'utf8')))) {
      try {
        process.kill(-pid, 'SIGTERM');
        console.log(`Stopped ${name}`);
      } catch {
        // Already gone.
      }
    }
    fs.rmSync(files.pids);
  }
  if (fs.existsSync(files.env)) {
    compose(JSON.parse(fs.readFileSync(files.env, 'utf8')), 'down', '--volumes', '--remove-orphans');
    fs.rmSync(files.env);
  }
  fs.rmSync(path.join(stack, 'session.json'), { force: true });
}

async function status() {
  for (const [name, url] of [['backend', `${API_URL}/actuator/health`], ['frontend', WEB_URL],
    ['fake judge', `${JUDGE_URL}/judge/api/v4/info`]]) {
    console.log(`${name.padEnd(10)} ${await reachable(url) ? 'up' : 'down'}  ${url}`);
  }
  console.log(`${'fake mail'.padEnd(10)} ${await listening(PORTS.smtp) ? 'up' : 'down'}  port ${PORTS.smtp}`);
}

const [command, ...flags] = process.argv.slice(2);
const commands = { up: () => up(flags.includes('--rebuild')), down, status, webkit };
if (!commands[command]) {
  console.error('Usage: node support/stack.mjs up [--rebuild] | down | status | webkit');
  process.exit(2);
}
await commands[command]();
