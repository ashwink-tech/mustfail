# Architecture

How mustfail is put together, and why. `test/unit/architecture.test.js` checks the rules on this page in CI.

## What matters most, in order

1. **A grade is right, or there is none.** When a run says nothing about a test, the grade is "not measurable".
2. **It does no harm to the project it runs in.** Nothing in the repository changes, and no shared environment gets repeated writes, unless the user asks.
3. **It works on the project as it is.** No edits to tests or config, any supported Playwright, three operating systems.
4. **It explains itself.** Every grade has a reason a person can check.
5. **It is fast.** Last: a run takes 3 to 4 times the suite's own time, and that is the price of 1.

When two of these pull apart, the higher one wins. The repeat of each deciding run (`confirm.js`) costs time for 1; `--allow-remote` costs convenience for 2.

## A run

```mermaid
flowchart LR
  B[baseline<br>suite twice, no faults] --> P[plan.js<br>picks faults]
  P --> F[fault runs<br>one Playwright call]
  F --> L[lost.js<br>retry broken setups]
  L --> G[grade.js]
  G --> C[confirm.js<br>repeat deciding runs]
  C --> G
  G --> S[suggest.js] --> R[report]
```

Two kinds of process take part. The `mustfail` command plans, grades and reports. Playwright, started once per phase, runs the tests with mustfail's fixtures inside. They share no memory: environment variables go in, a JSON file comes out.

## Modules

`bin` uses `cli`, `cli` uses `core`, and `core` uses only itself. The worker modules use each other and `shared.js`. There are no cycles, and nothing outside Node is loaded.

| Layer | Module | Owns |
| --- | --- | --- |
| bin | `mustfail.js` | Picks the command, turns its result into an exit code |
| cli | `run.js` | The order of a run's steps |
| | `prove.js` | `prove`: the changed tests against the app without the change, then with it |
| | `commands.js` | `fix`, `save` and `upload`, which work from the last report |
| | `args.js`, `stop.js` | Options and help; ending early with a message and exit code 2 |
| | `project.js` | The user's config, module type and copy of Playwright |
| | `wrapper.js` | The temporary config mustfail runs Playwright with |
| | `playwright.js` | Starting, listing and stopping Playwright |
| | `output.js` | The files in the output folder |
| core, pure | `plan.js`, `evidence.js` | Which faults each test gets; what fix suggestions will need |
| | `grade.js`, `grades.js`, `runs.js` | The grading rules; the names and order of grades; how one run ended |
| | `sign-in.js` | Tests about signing in: when their sign-in call is made to fail, and what that run says |
| | `api-plan.js`, `api-grade.js` | The same two jobs for tests that only call an API (`--experimental api-tests`) |
| | `breaks.js` | Which pages threw an error when a call failed |
| | `lost.js`, `confirm.js` | Which runs to retry or repeat, and how to merge them |
| | `prove.js` | What a test's runs with and without the branch's change say about it |
| | `compare.js`, `target.js`, `shared.js` | Changes since the last run; what counts as local; endpoints and response shapes |
| | `corrections.js` | What the user says a call or a field is (`mustfail.config.json`), which goes before any guess in `shared.js` |
| | `mocks.js` | Mocks that differ from what the real API sent in the same run |
| | `colour.js` | Red and green, or plain text where a terminal cannot or should not show them |
| core | `call-site.js`, `suggest.js`, `fix.js` | Read the user's test files; only `fix.js` writes them |
| | `report.js`, `summary.js`, `saved.js` | The report; the GitHub Actions summary page; the saved grades file |
| | `repo.js`, `changed.js`, `edited.js`, `authors.js` | What git says: the repository, changed files, edited tests, who last changed a test |
| | `expected.js` | Which assertions a branch gave another expected value, from the source before and after |
| | `paid.js`, `upload.js`, `send-fixes.js` | The two requests mustfail makes itself: what the user's plan includes, and sending grades, with the fixes when asked to (shown first, over https, not from a pull request build) |
| worker | `register.js`, `register-esm.mjs`, `esm-hooks.mjs`, `hook-scope.js` | Give the user's files mustfail's `@playwright/test` |
| | `shim.js`, `shim.mjs`, `fixture.js`, `expect-wrap.js` | Record traffic and assertions; apply faults |
| | `api-calls.js` | The same for calls made with Playwright's `request` |
| | `responses.js` | What a response's shape leaves out: rows far down a list, and which calls saved a record |
| | `sent.js` | What a test checks of the requests its page sent; hands those assertions wrong values |
| | `visited.js` | Which addresses a test used (`prove`) |
| | `reporter.js` | Writes one row per run |

"Pure" modules work on data they are given: no files, programs or requests. (`grade.js` asks `call-site.js` for a helper's name.) That is why a saved run can be graded again without a browser.

## Between the processes

Set by the command for each phase:

| Variable | Holds |
| --- | --- |
| `MUSTFAIL_MODE` | `baseline`, `fault`, `prove`, or `off` when not set |
| `MUSTFAIL_PHASE` | The phase's name, for progress lines |
| `MUSTFAIL_PLAN`, `MUSTFAIL_RESULTS` | The plan to read and the results file to write |
| `MUSTFAIL_REPEAT` | How many times each test runs |
| `MUSTFAIL_EXPECT_MS`, `MUSTFAIL_ACTION_MS` | Assertion and action time limits in fault runs |
| `MUSTFAIL_ROOT` | The folder of the user's config |
| `MUSTFAIL_API` | `1` with `--experimental api-tests` |
| `MUSTFAIL_CORRECTIONS` | What `mustfail.config.json` holds, as JSON |
| `MUSTFAIL_BEFORE` | With `prove`: the address of the app without the change, in place of the config's baseURL |
| `MUSTFAIL_PREFLIGHT` | Where the wrapper writes what the config says (baseURL, projects) |

Set by users: `MUSTFAIL_HOOK_PACKAGES`, `MUSTFAIL_SERVER`, `MUSTFAIL_UPLOAD_KEY`, `MUSTFAIL_PROJECT`, `MUSTFAIL_NO_AUTHORS`, `MUSTFAIL_SEND_FIXES`; and `NO_COLOR`. In CI, mustfail reads what the CI system says about the branch, commit and pull request, and writes to `GITHUB_STEP_SUMMARY`. For grading a saved run on another machine: `MUSTFAIL_SOURCE_ROOT`.

Files in the output folder, each written by one step:

| File | Written by | Holds response samples |
| --- | --- | --- |
| `preflight.json` | the temporary config, when mustfail lists the tests | no: baseURL and project names |
| `changed.json` | Playwright, with `--changed` | no: test names and files |
| `baseline.json` | reporter, baseline phase | yes |
| `plan.json`, `retry-plan.json`, `confirm-plan.json` | command | yes |
| `faults.json` | reporter, then the command when it merges retries and repeats in | error lines |
| `retry.json`, `confirm.json` | reporter | error lines |
| `before.json`, `after.json` | reporter, with `prove` | error lines |
| `proof.json` | command, with `prove` | error lines |
| `report.json`, `report.html` | command | error lines and suggested values |

`mustfail-grades.json`, which users commit, is the only one kept between versions, so its format must stay readable. `report.json` has a `version` for tools that read it: it goes up when a field is removed, renamed or given another meaning.

## Decisions

Each with what it costs.

**Hook at load time, not a wrapper API.** Imports of `@playwright/test` are redirected, so tests need no edits. *Cost:* two hooks to maintain (CommonJS and ES modules), a need for Node 20.6 with ES modules, and a dependence on how Playwright loads files. CI runs six Playwright versions for this reason.

**Fail responses in the browser, not in the app.** `context.route` needs nothing from the backend and touches no data. *Cost:* data fetched on the server (SSR) never reaches the browser, so tests of it cannot be graded. Tests that only call an API need a second way in (`api-calls.js`).

**A wrong request is shown to the assertion, never sent.** To see whether a test notices that the page sent something wrong, mustfail hands Playwright's own matcher a changed copy of what the test read from the request. The request goes out as the page made it, and nothing else in the test (a click, a mock, a cleanup) gets the copy, so no wrong value can save or delete a record. *Cost:* it only follows values the test reads with `postData()` or `postDataJSON()` straight into an assertion. Checks it cannot follow stay "request check".

**One Playwright call for all faults, with `repeatEach`.** Each repeat of a test is one fault. Starting Playwright per fault would start the web server, logins and browsers each time. *Cost:* anything that changes which repeat runs where breaks the plan. That is why retries and the repeat count are set on every project, and `--shard` is refused.

**Files between the phases, not a server.** Every phase can be read, kept and graded again. *Cost:* files of many megabytes on large suites, and response samples on disk, hence the `.gitignore` in the output folder.

**Stale mocks are found in what the baseline saw.** Mocks are compared with responses the user's own tests got from the server, so the check sends no request and cannot change data. *Cost:* an endpoint every test mocks has nothing to compare with, and the report says so.

**`prove` gives no verdict it cannot back.** A test that fails on the old app is proof only if it began, reached that copy and not the new one, and did the same twice. mustfail cannot check that the old copy is healthy or truly old, so it says what makes that doubtful. *Cost:* a new worker mode, and tests with full addresses in them are not judged.

**The weaker result counts.** When two runs of the same fault disagree, the lower grade stands. *Cost:* a test with a race in it can be graded below what it deserves. The note says so.

**No dependencies.** People run this inside their own test suite, with their credentials around it. *Cost:* the argument parser and the scanner in `fix.js` that finds the end of a test are our own. The scanner gives up, rather than guess, when it cannot place an edit.

**Grading never waits for a plan.** Grades, reasons and fixes are free and make no request. The outage tag, colour and the summary page come with a mustfail cloud plan: a run that uses one asks once, sending the upload key and nothing else. When the server cannot answer, they stay on. *Cost:* an outage of ours gives them away for a while, which is better than turning a customer's CI red.

**Grades are names, not a score.** A number would invite a threshold that means nothing. *Cost:* harder to put on a chart.

## Known weak spots

- `fixture.js` holds both the recorder and the fault injector. They change for different reasons, but share the context hook and the endpoint rules. Split it when one of them next needs real work.
- What counts as a save, a login or telemetry is a set of name patterns in `shared.js`. They will be wrong for some APIs, and users cannot correct them yet. A save they miss is still found when the baseline sees the record it made (`responses.js`).
- API tests have a planner and a grader of their own, checked so far only on `examples/api`. The rules they share with browser tests are in `runs.js` and `grades.js`; keep it that way.
