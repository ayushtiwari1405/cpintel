# CPIntel end-to-end tests

Playwright tests of the whole application: the API directly, and the web interface in Chromium,
Firefox and WebKit. Negative cases use **bypass testing**: sending what the interface would never
let a person send.

The deployment under test is a closed one. **Self-registration is off**, every account is made by
an administrator, and `tests/api/registration.spec.ts` and `tests/ui/registration.spec.ts` check
that there is no other way in. Global setup refuses to run against a stack that accepts sign-ups.

## Run

Needs Docker with Compose, Java 21 and Node.js 24. From the repository root, one command installs
what is missing, builds this checkout, starts an isolated copy, runs the tests and stops it:

```bash
scripts/e2e-suite.sh                      # everything
scripts/e2e-suite.sh --project=api        # the API only, the quickest
scripts/e2e-suite.sh --keep -g TC-REG     # some tests, leaving the stack up afterwards
```

### While writing tests

Keep one stack running and run tests against it, from `e2e/`:

```bash
npm run stack:up      # after "npm ci" here and in frontend/
npm run stack:webkit  # only if WebKit cannot launch on this machine (see below)
npm test              # everything
npm run report        # the HTML report, with traces and screenshots of failures
npm run stack:down    # stop it and discard its data
```

| Command | Runs |
|---|---|
| `npm run test:api` | API tests only |
| `npm run test:ui` | Browser tests in three engines |
| `npm run test:bypass` | The bypass testing files only |
| `npx playwright test --project=chromium password-sheet` | One browser, one file |
| `npm run typecheck` | Type check of the tests |
| `npm run stack:rebuild` | Build again from scratch |

`stack:up` rebuilds the backend or frontend when their sources have changed since the last build.
A running stack is left alone, so run `stack:down` first after changing the application.
`CPINTEL_DIR` tests a different checkout.

If WebKit reports missing system libraries, install them (`sudo npx playwright install-deps
webkit`) or run `npm run stack:webkit`, which serves WebKit from Playwright's own container.
`scripts/e2e-suite.sh` does the latter by itself.

## In CI

`.github/workflows/ci.yml` runs one `End-to-end` job per project: the API and Chromium on pull
requests, all four otherwise. A failed job uploads the report, traces and server logs. Tests are
never retried. The image builds do not wait for these jobs.

## Reading the results

| Marking | Meaning |
|---|---|
| `regression` | Guards a fixed defect, from [docs/bug-report.md](../docs/bug-report.md) or the named commit |
| `finding` | A problem that is **still open**. The test uses `test.fail()`, so the run stays green while the problem exists |

When a finding is fixed its test reports "expected to fail, but passed". Delete the `test.fail()`
line and change `finding` to `regression`. For the accessible-name findings,
remove the page from the `OPEN` list in `tests/ui/pages.spec.ts`.

### Open findings

| Test | Problem |
|---|---|
| TC-ACL-64 | A classroom admin can enrol an account the super admin made, and set its password. Only a super admin creates classrooms and so owns them, which makes the super admin "staff they work with" for every admin (`ClassroomService.madeByStaff`) |
| TC-PASS-26 | A wrong room password never reaches the invigilator's flags: the event is written inside the transaction that the refusal rolls back (`ExamAccessService.unlock`). The audit entry survives |
| TC-CNS-L-11 | `null` in a lab's problem list answers 500 (`LabsDto.LabRequest` lacks `@NotNull` on the list item) |
| TC-CNS-A-01 | Adding a teaching assistant with a taken username and a different address links the existing account instead of refusing (`ClassroomTaService.add`). Confirm which is intended |
| TC-UI-NAME-USER `/practice` | An icon-only button has no accessible name |
| TC-UI-NAME-ADMIN | Filter drop-downs on Users, Audit, Examinations, Teams and Groups have no label |

## The isolated stack

Tests never touch a development installation or its data.

| Part | Address | Note |
|---|---|---|
| Frontend (built, with an `/api` proxy) | `localhost:25173` | |
| Backend | `127.0.0.1:28080` | Built from a copy of the source in `.stack/` |
| PostgreSQL, MongoDB, Redis | `25433`, `27028`, `26379` | Containers `cpintel-suite-*`, no volumes |
| Fake DOMjudge and Codeforces | `127.0.0.1:28090` | No real judge is ever called |
| Fake mail server | `127.0.0.1:28025` | Mail is written to `.stack/mail.jsonl` |

Settings that differ from the application's defaults (see `support/stack.mjs`):

- Per-address rate limits are raised; the per-account sign-in limit is 10 per 5 minutes.
- A file library holds 5 files.
- The code runner is off, so no submitted code is executed.
- All secrets are generated per run into `.stack/`, which git ignores.

In the fake judge, the account `team-<n>` belongs to team *n*, the password `wrong` is refused,
and a source containing `WRONG` is judged a wrong answer.

## Not covered

- A real DOMjudge, Codeforces, LeetCode or CSES; publishing question-bank papers to a judge;
  checking a model solution (it needs the code runner).
- The code runner, the Electron desktop app and the browser extension.
- nginx and the production images, which `scripts/integration-test.sh` covers.
- Load and a real mail provider.

## Layout

```
tests/api/    registration, authentication, route authorization, access control, bypass
              (value, parameter, control flow), examinations, password mail, console,
              files, concurrency, workflows, regressions
tests/ui/     the same journeys in the browser, password sheets, network failures,
              page rendering and accessible names
pages/        Page objects
support/      Stack script, fake services, fixtures, API client, database and mail helpers
```

`tests/api/route-authorization.spec.ts` reads every route from the Java controllers, so a new
route is checked for signed-out and ordinary-user access without being listed. It fails if a new
public or super-admin route appears, until it is added to the expected lists.
