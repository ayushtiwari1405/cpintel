// Fake DOMjudge (and a stub Codeforces). Any path prefix works, and each prefix is its own judge.
// Usage: node fake-judge.mjs <port>
//
// Basic-auth user "team-<id>" is the account of that team; any other user is an API admin.
// The password "wrong" is refused. A submitted source containing "WRONG" is judged WA, else AC.

import http from 'node:http';

const port = Number(process.argv[2]);
const judges = new Map();

function judge(prefix) {
  if (!judges.has(prefix)) {
    judges.set(prefix, { submissions: [], judgements: [] });
  }
  return judges.get(prefix);
}

const iso = offsetMinutes => new Date(Date.now() + offsetMinutes * 60_000).toISOString();
const contest = id => ({
  id, name: `Contest ${id}`, formal_name: `Contest ${id}`, start_time: iso(-5), end_time: iso(120),
  duration: '2:05:00.000', scoreboard_freeze_duration: null, penalty_time: 20,
});
const PROBLEMS = [
  { id: 'p1', label: 'A', name: 'Judge Sum', ordinal: 0, time_limit: 1, externalid: 'sum' },
  { id: 'p2', label: 'B', name: 'Judge Graph', ordinal: 1, time_limit: 2, externalid: 'graph' },
];
const LANGUAGES = [
  { id: 'cpp', name: 'C++', extensions: ['cpp'], allow_submit: true, allow_judge: true },
  { id: 'python3', name: 'Python 3', extensions: ['py'], allow_submit: true, allow_judge: true },
];
const TEAMS = ['1', '2', '3'].map(id => ({ id, name: `Team ${id}`, display_name: `Team ${id}` }));
const TYPES = [
  { id: 'AC', name: 'correct', penalty: false, solved: true },
  { id: 'WA', name: 'wrong answer', penalty: true, solved: false },
];

function reply(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

function account(request) {
  const [scheme, value] = (request.headers.authorization ?? '').split(' ');
  if (scheme !== 'Basic') return null;
  const [username, ...password] = Buffer.from(value, 'base64').toString('utf8').split(':');
  return { username, password: password.join(':'), team: /^team-(\d+)$/.exec(username)?.[1] };
}

function submit(request, response, state, body) {
  const field = name => new RegExp(`name="?${name}"?[^]*?\\r\\n\\r\\n([^]*?)\\r\\n--`).exec(body)?.[1];
  const id = String(state.submissions.length + 1);
  const team = field('team_id')?.trim() ?? account(request)?.team ?? '1';
  state.submissions.push({
    id, team_id: team, problem_id: field('problem')?.trim(), language_id: field('language')?.trim(),
    time: new Date().toISOString(), contest_time: '0:05:00.000',
    source: field('code\\[\\]') ?? '',
  });
  state.judgements.push({
    id: `j${id}`, submission_id: id, valid: true,
    judgement_type_id: body.includes('WRONG') ? 'WA' : 'AC',
    start_time: new Date().toISOString(), end_time: new Date().toISOString(), max_run_time: 0.1,
  });
  reply(response, 200, { id });
}

function codeforces(response, url) {
  if (url.pathname.endsWith('/problemset.problems')) {
    return reply(response, 200, {
      status: 'OK',
      result: {
        problems: [{ contestId: 1700, index: 'A', name: 'Optimal Path', type: 'PROGRAMMING', rating: 800, tags: ['math'] }],
        problemStatistics: [{ contestId: 1700, index: 'A', solvedCount: 10 }],
      },
    });
  }
  const handle = url.searchParams.get('handles') ?? url.searchParams.get('handle') ?? '';
  if (!/^cf_\w+$/.test(handle)) {
    return reply(response, 400, { status: 'FAILED', comment: `handles: User with handle ${handle} not found` });
  }
  if (url.pathname.endsWith('/user.info')) {
    return reply(response, 200, { status: 'OK', result: [{ handle, rating: 1400, maxRating: 1500, rank: 'specialist' }] });
  }
  return reply(response, 200, { status: 'OK', result: [] });
}

http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname.startsWith('/codeforces/api/')) return codeforces(response, url);
  const [, prefix, route] = /^(.*?)\/api\/v4(\/.*)$/.exec(url.pathname) ?? [];
  if (!route) return reply(response, 404, { message: 'not found' });

  const state = judge(prefix);
  const user = account(request);
  if (route === '/info' || route === '/version') {
    return reply(response, 200, { api_version: 4, domjudge: { version: '8.2.0-e2e' } });
  }
  if (user?.password === 'wrong') return reply(response, 401, { message: 'bad credentials' });
  if (route === '/user') {
    return reply(response, 200, user?.team
      ? { id: `u${user.team}`, username: user.username, team_id: user.team, team: `Team ${user.team}`, roles: ['team'] }
      : { id: '1', username: user?.username ?? 'svc', roles: ['admin'] });
  }
  if (route === '/teams') return reply(response, 200, TEAMS);
  if (route === '/contests') return reply(response, 200, []);

  const [, cid, rest = '', item] = /^\/contests\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?/.exec(route) ?? [];
  if (!cid) return reply(response, 404, { message: 'not found' });
  if (request.method === 'POST' && rest === 'submissions') {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => submit(request, response, state, Buffer.concat(chunks).toString('utf8')));
    return;
  }
  if (rest === '') return reply(response, 200, contest(cid));
  if (rest === 'state') {
    return reply(response, 200, { started: iso(-5), ended: null, frozen: null, thawed: null, finalized: null });
  }
  if (rest === 'problems' && !item) return reply(response, 200, PROBLEMS);
  if (rest === 'languages') return reply(response, 200, LANGUAGES);
  if (rest === 'teams') return reply(response, 200, TEAMS);
  if (rest === 'judgement-types') return reply(response, 200, TYPES);
  if (rest === 'scoreboard') return reply(response, 200, { rows: [] });
  if (rest === 'judgements') return reply(response, 200, state.judgements);
  if (rest === 'submissions' && !item) {
    return reply(response, 200, state.submissions.map(({ source, ...s }) => s));
  }
  if (rest === 'submissions' && url.pathname.endsWith('/source-code')) {
    const found = state.submissions.find(s => s.id === item);
    return found
      ? reply(response, 200, [{ id: found.id, submission_id: found.id, filename: 'main.cpp', source: Buffer.from(found.source).toString('base64') }])
      : reply(response, 404, { message: 'not found' });
  }
  return reply(response, 404, { message: 'not found' });
}).listen(port, '127.0.0.1', () => console.log(`fake judge on ${port}`));
