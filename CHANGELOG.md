# Changelog

## 0.1.0-alpha.58 (fair grades for login tests)

- **Tests about signing in are graded on their sign-in.** mustfail never fails a sign-in call, since most tests sign in
  first. So a login test stayed green with "every" call failing and came out decorative, or not measurable. A test whose
  title or file name says it is about signing in or out now gets one more run, in which that call returns 500. A test
  that notices is strong, and one that passes anyway is decorative. A wrong-password test that accepts any error is weak:
  it can't tell a refused sign-in from a server that is down.
- Most login tests move up with this. But one that was "not measurable" can now come out weak or decorative, and a run
  with that grade in `--fail-on` may then fail, with no change to your tests.
- Any other decorative test that signs in itself now says that its sign-in call was let through.
- **The advice about cleanup names fixtures and `afterEach` now, not `finally`.** When a test times out, Playwright closes
  the page and its `request` before `finally` runs, so cleanup there fails and the data stays.
- The README has a short demo of a test that stays green while the save fails.

## 0.1.0-alpha.57 (send fixes to mustfail cloud, when you ask for it)

- **You can correct what mustfail guesses about your API**, in a file called `mustfail.config.json`: which calls save, only
  read or sign in, and which fields name a record. A POST that only searches has its data changed instead of being failed
  as a save, and a page that deletes by a field called `position` no longer gets the number of another record. Without the
  file nothing changes.
- **`mustfail upload --send-fixes`** (or `MUSTFAIL_SEND_FIXES=1`) also sends the edits `mustfail fix` would make for each
  decorative or weak test, so mustfail cloud can open a pull request with them. Off by default: suggested fix code still
  stays on the machine that ran the tests unless you ask for this. The code can hold values your pages show and lines of
  your test files, so look at it first: `npx mustfail upload --send-fixes --dry-run` prints all of it and sends nothing.
  It is sent over `https://` only (or to your own machine), and never from a pull request build.

## 0.1.0-alpha.56 (more tests graded, and `mustfail prove`)

**A build that passed may fail after this update, with no change to your tests.** Grades can go up or down, for two reasons:
tests that check what the page sent are graded, and checkboxes, long lists and saves are graded more accurately. A test
that was "request check" or "no data check" can now come out weak, and one that was "request check" can also come out
decorative. A run with one of those in `--fail-on`, or with `--fail-on weaker`, may then fail. Run mustfail once without
`--fail-on` to see what changed; if you keep saved grades and agree with the new ones, run `npx mustfail save`. A test can get
up to two more runs than before.

Grading:

- **Tests that check what the page sent are graded.** `expect(request.postDataJSON()).toEqual({ title })` came out "request
  check": a real check, but nothing showed what it was worth. Such a test now gets one more run, in which its assertions are
  handed wrong values in place of the sent ones. It is strong when one fails, and weak when it stays green because any value
  will do. The request itself is never changed: it reaches the server as the page made it. A test that was "request check"
  can come out weak, so a run with `--fail-on weak` or `--fail-on weaker` may fail. The README says what mustfail can follow.
- A text the page shows is no longer taken for a check of the request because the same text was sent, unless the test read
  that field of the request itself. Such a test could come out "request check" instead of decorative, weak or "no data
  check".
- **A checkbox, switch or button outside a list can come out strong.** A test that checks a setting is on was "no data
  check": a true/false has no text to match. mustfail now matches the control's label to the field's name ("Email
  notifications" and `emailNotifications`) and flips that one field. It does so only when the page saves and deletes
  nothing during the test and its cleanup, and staying green lowers no grade. Each test can get one more run.
- **A page shown a wrong true/false can no longer save by it.** A test that turns a setting on when it is off would have
  turned it off, because the page showed the wrong state. When a test's page saves nothing in the baseline, a run that
  makes a true/false wrong now stops any save the page tries.
- **Rows far down a long list are linked by any text only they have**, such as an invoice number or a customer, not
  only by a field called `name` or `title`. A decimal the same assertion read, such as the row's total, is linked too.
  Whole numbers are not, since one can be what a page deletes the record by.
- **A save that does not look like one is recognised by what it did.** `POST /orders` answered with 200 counts as a save
  when the page's list lacks the record before the call and holds it after. A test that stays green when that call fails
  is "weak" now. mustfail also stops before the fault runs when such a save goes to an address that is not local.
- A row that only moved down a list is no longer taken for one the test created.

Fixed:

- **`mustfail fix` could put a check in the wrong test.** It found a test by its line number, so when a test was added or
  removed higher up in the file after the run, the check meant for one test was added to another, and reported as applied.
  A rewritten line could go wrong the same way when several tests have the same assertion. Now each fix knows which version
  of the file it was made for. In a file that changed since, a fix is applied only when its line is still in its place and
  no other line is like it; the rest are listed, and running mustfail again brings them back. A file you save while mustfail
  is running gets no automatic fixes from that run.

New, and no grade changes because of these:

- **Fix suggestions for tests that end before the page shows its data.** A test that only checks a fixed heading can end
  before the app's answer arrives or is drawn. mustfail read the page at that moment, found nothing to check, and gave
  few or no suggestions. In the baseline it now waits for calls still open when a test passes (2 seconds at most, and not
  again for a call that never ends, such as long polling) and reads the page after that. What arrives late is used for
  suggestions only: grades do not change.
- **`mustfail prove --before <url>` shows whether a bug fix's tests fail without the fix.** A test written after the fix can
  agree with the bug: it passes with the fix and without it. `prove` runs the spec files a branch changed against a copy of
  the app without the change, which you start, and then against the app with it. It lists the new and edited tests that
  pass on both. `--require-proof` exits with 1 unless at least one test fails without the change.
- **`--changed` warns when the branch changed the answer a test expects.** A test edited from `toHaveText('42')` to
  `toHaveText('43')` keeps its grade, so nothing showed it. The log and the GitHub Actions summary now list each existing
  assertion whose expected value the branch changed, with the old and the new one. It never fails the run, and
  `mustfail upload` does not send the values.
- **The report lists the pages that break when an API call fails.** Each entry has the page, the error it threw that
  nothing caught, the call that returned 500 or came back empty, and the tests that reached it. mustfail showed such an
  error only when the test stayed green. Now a page that breaks is listed whatever grade the test got. Grades do not
  change, and the list stays on your machine: it is in the log, `report.html` and `report.json` (`breaks`).
- **Mocks that no longer match the API are listed.** When one test mocks a call (`page.route`, a HAR file) and another test
  in the same run lets it reach the server, mustfail compares the two answers and lists each field that only the mock has,
  or that has another type there. The app and its mock can agree on a field the API never sends, and then the tests pass
  while the real page is broken. mustfail sends no request for this, changes no grade, and names fields without their values.

With `--experimental api-tests`, found by running public suites of a second API:

- **A fault could miss its call, and the grade depended on the letters of a generated id.** mustfail knows a call by its URL
  without the ids, and knew an id by its form. A slug of random letters (`/articles/my-post-kfwqzhtb`) often has no such form,
  so the call had another name in every run. An id is now known by having been in an earlier answer or request.
- **A test of a refusal is strong when it creates something first.** "Updating somebody else's article answers 403" came out
  "no data check", because the calls before the refusal were judged instead.
- **A test that deletes a record and looks for it in a list is strong.** Only a second read of the record itself counted.
- **A test that expects an empty list is strong.** It was told that nothing checks the values that come back.
- A delete on the last line of a test is taken for cleanup. Tests came out "weak" for not checking it.
- A list of plain texts (`tags: ["a", "b"]`) stayed right when one of them was a word every path starts with, such as "api".
- A "no data check" says which ids were left right, because a check on those does not show.

## 0.1.0-alpha.55 (a run uploaded twice is one run)

- **A run uploaded twice is one run on the dashboard.** When `mustfail upload` timed out and CI tried it again, mustfail
  cloud could show two runs. `mustfail run` now writes a random id into `report.json`, `upload` sends it, and the dashboard
  stores each id once per project. The second upload says the run is already there and passes.
- **A test that ends before the API answers is graded.** mustfail counted a call when its answer arrived. A test that only
  checks a fixed heading can end before that on a slow app, and came out "not measurable: No API calls seen". It now runs once
  with every call failing, like any other test, and a note says it ended before any answer. Such a test can
  now come out decorative or unproven, so a run with one of those in `--fail-on` may fail; `--fail-on weaker` alone does not.

## 0.1.0-alpha.54 (API tests: cleanup stays away from other records)

- **`--experimental api-tests` could make a test's cleanup delete another record.** mustfail knew an id by names like
  `orderId` and `order_id`, not `orderid` or `orderID`, and changed those by 7 like any number. A test that deletes by
  the id it got back then deleted by a wrong one. Every spelling counts as an id now (`mediaid` too, not only names that
  do not end like "paid" or "valid"), and so does any field whose value a later call puts in its path, or a delete puts in
  its query or body. Browser tests no longer change such ids either. Found by running public API suites.
- `--experimental api-tests`: a wrong order number, code or reference is one nobody has. A cleanup in `afterAll`, which
  mustfail cannot see in the baseline, deleted by it.
- **In a browser test, a page could delete or open another record.** To check that a test notices a wrong value, mustfail
  changed every equal value in its row, the id too when it was the same number (`{ id: 21, points: 21 }`), and it changed
  an order number by 7. When the test, or its `afterEach`, then clicked Delete, the page could delete record 28. Ids stay
  as they are now, and a wrong order number, code or reference is one no record has. Every earlier version has this.
- `--experimental api-tests`: a test that deletes a record, reads it again and checks that it is gone is graded by a run
  in which the delete answers as usual but deletes nothing. Such tests came out "no data check" or "strong", depending
  on what else they called.
- A wrong number is never one another row already has. In a list numbered 1 to 20, adding 7 left most numbers in place,
  so a test that finds its own row stayed green and came out "weak". One large number in the response, such as a time in
  milliseconds, does not make the others large.
- `--experimental api-tests`: the simulated outage is not sent as JSON. A test that checks only the type of the answer
  came out "decorative". An id is no longer taken as used because another one starts with it (`/tasks/12` and task 1).
- `--experimental api-tests`: a test that calls a URL with a `%` that starts no escape (`/search?q=100%`), after a call that
  answered with an id, failed in the baseline with "URI malformed", and so came out not measurable. It is graded now.

## 0.1.0-alpha.53 (broken setups are retried and graded, and no longer pass)

- **A test whose setup broke before it opened a page is retried and graded.** A fault run can break the setup of the tests
  after it: the test it failed skipped its own cleanup. mustfail runs those again, but it only noticed a setup that had
  opened a page. One that broke earlier in `beforeEach`, or in `beforeAll` (with every test the hook covers), came out
  "The fault run did not reach this test", or in a serial group with a reason that was wrong.
- In a serial group the retries of one test no longer make Playwright skip the retries of the next.
- A serial test whose setup broke once is no longer said to depend on the tests before it when another run of its own got
  past that setup.
- **When every fault run breaks in setup, also on the retry, the run stops with exit code 2** and shows the error. Where
  the setup had opened a page it ended with exit code 0 and every test "not measurable", so CI passed.

## 0.1.0-alpha.52 (API tests as an experiment, page errors in the report)

- **`--experimental api-tests` grades tests that call an API with `request` and open no browser.** They came out not
  measurable before, and still do without it. mustfail makes the values of a response wrong, empties its longest list,
  fails the test's own write, and runs once with every call failing. Setup and cleanup stay real, and so do ids that a
  later call or a cleanup may use. The README says how each kind of test is graded.
- **A test that stays green while the page breaks now says so.** When the page threw an error nothing caught in a run
  the test passed, the reason or a note says it, and the report shows the error. Grades do not change. The error text
  stays on your machine: it is not uploaded, nor put on the GitHub Actions summary.
- `report.json` has a `version` (now 1), and names the mustfail version that wrote it.
- Node 26 printed a deprecation warning (`DEP0205`) in every phase. From Node 26 on, mustfail uses the replacement.
- Terminal codes in a test's title or an error are left out of the output, where they could garble it.
- The README, and the reason of a test with no API calls, said mustfail cannot see `browser.newContext()`. It can. What it
  cannot see is a browser the test launches itself.

## 0.1.0-alpha.51 (tests that survive an outage, coloured output, GitHub Actions summary, grading and safety fixes)

The first three come with a mustfail cloud plan or trial. Grading, reasons and fixes stay free.

- **`@survives-outage`**: a test with this Playwright tag is not run with every API call failing, and keeps the faults
  that change its data. An app that falls back to cached data used to get its good tests graded "decorative"; tagged,
  they can earn "strong". Staying green when its own write fails is not held against a tagged test.
  `mustfail save` records which grades were made with the tag. A run that cannot use it (a pull request from a fork has
  no key) does not compare those tests under `--fail-on weaker`, lists them, and `save` keeps their grades.
- **Coloured terminal output**: green for strong; red for decorative, weak and weakened tests and for failed `--fail-on`
  checks. Off in files and pipes, and where `NO_COLOR` is set.
- **The grades show on the GitHub Actions summary page**, so a reviewer need not open the log: the tests that got
  weaker or have a grade that fails the run, how many tests have each grade, and each test with its reason and a link
  to its code. One run only, with no history. Set `MUSTFAIL_UPLOAD_KEY` on the `mustfail run` step.
  `--no-summary` turns it off, and a problem writing it never changes the exit code.
- **The plan check**: `mustfail run` asks mustfail cloud whether the plan includes these, with `MUSTFAIL_UPLOAD_KEY` or
  `--key`, once and only when a run has a tagged test, a terminal to colour or a GitHub
  Actions summary to write. It sends the key and nothing else. With no key it makes no call. When the server cannot be reached the features stay on.

The rest is for everyone.

### Wrong or missing grades

- **A project that sets its own `repeatEach` was graded on a fraction of its fault runs**, so strong tests came out
  unproven. mustfail now sets the repeat count on each project.
- **`--shard` is refused**, and so is `shard` in the config. A shard got different tests in the baseline and in the
  fault runs: the second of two graded every test "not measurable" and still exited 0.
- A persisted GraphQL query named `SettingsPage`, `AddressList` or `CancelledOrders` was taken for a write (set, add,
  cancel) and its data was never changed. Only a whole first word counts now.
- **A setup project (a sign-in) slower than the tests' own checks no longer stops the run.** It got the short assertion
  timeout meant for fault runs, failed, and nothing was graded. It now keeps your config's time limits, and when a setup
  test does fail before the fault runs, mustfail names it.

### Safety

- **mustfail stops before the fault runs when your tests save to an address that is not local**, unless you pass
  `--allow-remote`. Before, only `baseURL` was checked, so a local page using a shared API had its writes repeated there.
- `--fail-on` with an empty value (an unset CI variable) turned the check off. An empty value is now an error for every
  option.
- An option of another command is refused instead of ignored: `run --dry-run` ran everything, and `run --project x` ran
  every project.
- `--out` can no longer be the folder that holds your Playwright config, or one above it.

### `mustfail fix`

- A test written on one line got its check in front of it, outside the test. It is now left for you.
- Files with Windows line endings keep them.
- Quotes and braces in regular expressions no longer hide the end of a test.

### Other fixes

- Retries set by a project or by `test.describe.configure` no longer repeat fault runs, and a project's own
  `expect.timeout` no longer slows them down (92 s to 34 s on `examples/cart` with a 10 s limit).
- `mustfail upload` gives up after 60 seconds without an answer, and says why an upload failed.
- The README said reports hold no response values. They quote single values in fix suggestions and error lines, and it
  now says so.
- `-c` after `--` is refused: it replaced the config mustfail generates.
- `--max-targeted` takes whole numbers only, and the two timeouts 1 or more.

## 0.1.0-alpha.50 (pull requests, saved grades, clean stops)

### Grade a pull request, and fail only on weaker tests

- **`mustfail run --changed [ref]`** grades only the spec files a branch changed, or whose imports it changed (by
  Playwright's own import tracking), compared with where the branch left its base. In CI the base is the pull
  request's target branch. With nothing changed it exits 0 and writes an empty report. Needs `fetch-depth: 0` in
  GitHub Actions.
- **`mustfail save`** writes the last run's grades to `mustfail-grades.json`, a file to commit, and
  **`--fail-on weaker`** fails a run only when a test drops below its grade there. A grade listed beside `weaker`
  counts only for tests not saved at that grade, such as new ones. Saved tests that are gone (deleted, moved or
  renamed) are listed.
- `save` keeps a test's grade when the last run could not judge it (it failed or wavered with no fault, or was
  skipped), and saves nothing when most tests failed that way. Grades saved with `--experimental` are compared only
  with runs that use it.
- `mustfail upload` says when a run was `--changed`, so a dashboard does not read the other tests as deleted.

### Behaviour changes

- **`--fail-on` exits 2 when most tests failed with no fault at all**, such as when the app never started. It used to
  exit 0, since none of those tests gets a grade it lists.
- `--only-changed` can no longer be passed through to Playwright: use `--changed`.

### Stopping, and stuck runs

- **Stopping mustfail with SIGTERM (a CI timeout) or by closing the terminal stops the web server Playwright
  started.** It used to be left running, and the next run could test that old app. This holds when Playwright itself
  gets stuck stopping, which it can when interrupted while its workers start.
- When no test run has finished for 3 minutes, mustfail names the tests still running. A stuck browser used to look
  like a slow suite.

### Experimental: halve-list

- **It cuts the list the test is about.** It used to cut the largest list in any response the test read. In an admin
  app that is often the home page's widget (every test lands there after signing in) or the app's own setup. It now
  prefers, in order: a list whose rows the assertions read, one fetched in the test body, one fewer tests fetch, one
  the test fetched more often, then the longer one. The other faults still use the main list.
- It skips lists inside one row (a rich-text field's blocks), and lists that look like the app's own setup (URL
  segments or keys like `init`, `configuration`, `settings`, `layouts`, `locales`, `*-meta`) unless the test's body
  fetches one and its assertions read it.
- No note when every row an assertion matches was dropped and the test stayed green: it read that text somewhere else
  on the page.
- No note for a test that counts rows (`toHaveCount(n)` or `toHaveLength(n)`, n above 0). `toHaveCount(0)` and
  `not.toHaveCount(0)` count no rows, so the note stays for them.
- The `toHaveCount` suggestion names the list halve-list cut, and a test that has only `not.toHaveCount(0)` gets it
  too.
- A grade raised by a text check no longer says the test checks how many rows there are.
- On Strapi's content-manager tests (16 tests), notes went from 13 to 2, and one test rose from unproven to strong.

## 0.1.0-alpha.49 (shared fixtures packages, whole-response faults, experimental halve-list)

- **Tests whose `test` comes from a fixtures package in `node_modules` are graded.** mustfail used to hand the
  real `@playwright/test` to anything under `node_modules`, so a published package's `base.extend(...)` never
  got mustfail's fixtures and every test that used it came out not measurable. Now every importer gets mustfail's
  `@playwright/test` except Playwright's own packages (`playwright`, `playwright-core`, `@playwright/*`) and
  mustfail itself. Workspace packages (npm, yarn and pnpm workspaces link them) already worked, since Node
  resolves the link to a path outside `node_modules`.
- Assertions in a shared package's page objects are recorded too, so they can tie a test to its data.
- `MUSTFAIL_HOOK_PACKAGES=0` goes back to hooking the project's own files only, in case a package misbehaves.
- The ES-module loader hook is registered for every project on Node 20.6+, not only `"type": "module"` ones, so
  an ES-module fixtures package used from a CommonJS project is reached too.

### Whole-response lists and values

- **Faults reach a list or value that is the whole response.** When an API answers with a bare list
  (`GET /items` returning `[...]`) or a single value (`GET /count` returning `42`), emptying the list, changing
  its rows' text, flipping their true/false fields and changing the value never applied: those runs were
  dropped. Tests that check such data came out "no data check" or "unproven" instead of strong. On a small app
  with a bare list and a bare number, 15 of 19 targeted runs never applied before; now all apply.
- Reasons name such a list or value by its call ("GET /api/tasks returned an empty list", "the value
  GET /api/count returns changed") instead of `(root)`.

### Experimental: halve-list

- **`--experimental halve-list`**: one more run per test, keeping the first half of the rows of the page's main
  list (two rows or more). It never lowers a grade: many good tests check one row and rightly ignore how many
  there are. When a test that reads the list stays green, the report notes that no assertion checks the number
  of rows. A test graded below strong that fails on an empty list but not on a halved one gets a
  `toHaveCount(n)` suggestion (not applied by `mustfail fix`: whether the count is fixed for the test's data is
  your call). When a value assertion fails, a weak, unproven or "no data check" test becomes strong, and the
  reason says it checks how many rows the page shows.
- Off by default, behind `--experimental`, until its grades have been compared on more suites.

## 0.1.0-alpha.48 (upload: who changed each test)

- **`mustfail upload` sends who last changed each test**, for mustfail cloud's grades by author. It runs
  `git blame` on each test's lines (from the test's first line to the next test in the file) and sends the
  newest commit's author name, and the AI tool when that commit has a `Co-authored-by` trailer from Claude,
  Copilot, Cursor, Codex, Devin, Aider, Gemini and the like. Names only, never email addresses.
  `--no-authors` or `MUSTFAIL_NO_AUTHORS=1` turns it off.
- In a shallow clone (`actions/checkout`'s default) git has no history to blame, so authors are left out and
  the upload says to set `fetch-depth: 0`.
- The upload also sends the mustfail version, so a disputed grade on the dashboard says which version made it.

## 0.1.0-alpha.47 (example data)

- Docs, code comments and unit-test fixtures use neutral example data. No behaviour change.

## 0.1.0-alpha.46 (trial notice)

- **`mustfail upload` prints the server's notice**, such as a free trial on mustfail cloud that ends in a
  few days. On GitHub Actions it is a warning annotation, so it shows on the run's summary page.

## 0.1.0-alpha.45 (GitHub App: pull request head commit)

- **`mustfail upload` sends the pull request's head commit** (`git.head`) on GitHub Actions `pull_request`
  runs, read from the event file. `GITHUB_SHA` there is a merge commit GitHub makes for the run, so mustfail
  cloud needs the head to put its check on the commit the pull request shows. Nothing else changes: other CI
  providers and push runs send what they sent before.

## 0.1.0-alpha.44 (phase 2: fix suggestions)

- **A locator that names a value is a check of it.** `toBeVisible()` on `filter({ hasText: 'X' })`,
  `getByText('X')` or `{ name: 'X' }` fails when X is wrong, so it now links the test to X and plans a fault on
  it. Negated and hidden checks stay weak links: they hold once the row is gone.
- **Rows past the first five keep their names** (`name`, `title`, `label` and the like, up to 400 rows), so a
  row far down a long list, such as one other tests left in a shared database or one just added at the end,
  can still be linked. Found on n8n, where a correct credential check was graded "no data check".
- **Contexts a test opens itself are measured.** A test that calls `browser.newContext()` (to sign in a
  second user, say), in its body or in a fixture, used to come out not measurable. Its contexts are now
  recorded and faulted like the one Playwright gives it. Found on n8n, whose `start.withNewUser()` does this.
- **Fix suggestions no longer hard-code values made fresh by each run.** The baseline runs twice; a value only
  one run showed (a random suffix from `nanoid()`, a timestamp) is checked through the test's own variable
  (`` const name = `My account ${nanoid()}` `` is found by its literal prefix), or not suggested at all. An
  element found by such a value is not used as a place to check another one.
- **Fix suggestions no longer hard-code generated ids.** A value or test id holding a nanoid-style token
  (`1CNIcaZgPDGl2XVfos9Zg`) is treated like a timestamp, even when both runs showed it (leftover data from
  another test, on a database that is not reset between tests).
- **Config text is not suggested as data,** in either kind of value check: licence and plan, roles and role
  names (`globalRole.displayName`), types, versions, translations and any static `.json` file, unless the test
  created the value. A lone lowercase word (`credential`) matches only an element whose whole text it is.
- **Snippets reach the page the way the test's fixture does elsewhere** (`n8n.page`), when the test itself
  never names its page, instead of a bare `page` it doesn't have.
- **A label handle must be unique on the page,** hidden fields included, as `getByLabel` is strict.
- **No "plain Error" advice for a Playwright call's own error** (`page.waitForRequest: Target page closed`),
  and a suggestion with no code shows its line as context, not as a line to delete.
- **Fix suggestions.** Each test graded below strong gets up to two changes to make, built from what the
  baseline run saw. A suggestion never changes a grade. Shown in the terminal (`fix:`), in the HTML report and
  in `report.json` (`results[].suggestions`). There are three kinds:
  - **Check the value:** a `toBeVisible()` whose element showed a response value becomes `toContainText(value)`
    on the same locator, shown as the source line before and after.
  - **Check the save:** a test that stayed green when its own write failed gets a `waitForResponse` and an
    `ok()` check.
  - **Add a check:** a response value the page showed in an element with a test id or id, which no assertion
    checks, gets a `toHaveText` or `toContainText` line.
- **More baseline recording, baseline only:**
  - the locator and call site of each passing locator assertion;
  - up to 300 short texts the page shows when a test body ends, each with a stable locator where there is one.
- **Write-gated tests:** these get the line they stopped on rewritten:
  - a timed-out `waitFor` becomes an `expect`;
  - a `waitForResponse` that only matches success gets an explicit `ok()` check;
  - a plain `Error` from a helper is pointed at.

  Fault runs record `errorAt` and `errorFrames` for this.
- **Page variable:** snippets use the test's own page expression (`pageManager.page`, `tasksPage.page`).
- **Save responses:** these are recorded apart from read shapes, so the row a save created can be suggested.
- **More locators:** form fields by label or placeholder (`toHaveValue`), and containers by role.
- **`mustfail fix`:** applies the last run's suggestions that need no judgment (`--dry-run` to preview).
  - Lines are rewritten in place only if they still read as they did during the run, and each suggestion is
    applied whole or not at all.
  - Checks are added at the end of the test.
  - Anything else, like where a save starts, is listed for you.
  - The e2e step `cart-autofix` runs it on a fresh copy of cart, and all 7 tests must come out strong.
- **More suggestions:** a checkbox test whose save failed unnoticed gets a reload check. A test that passes on
  an empty list gets `not.toHaveCount(0)`. Table cells without a handle are found through their row.
- **`mustfail upload`:** sends the last run's grades to a mustfail cloud dashboard (`--server`, `--key`, or
  `MUSTFAIL_SERVER`, `MUSTFAIL_UPLOAD_KEY`). It sends only test names, files, grades, reasons, notes, the kinds of
  fix suggestions, and the git branch and commit. It never sends response samples or suggestion code. Off unless
  called.
- **New example:** `examples/cart-fixed` is the cart example with every suggestion applied. The e2e run checks
  that each suggested line appears there exactly as printed and that all of its tests come out strong.

## 0.1.0-alpha.43

- Fixed: an interactive run (in a terminal, without `--yes`) crashed right after printing the plan with `ReferenceError: Cannot access 'confirm' before initialization`, local or remote target alike. A variable added for the second look in alpha.39 shadowed the prompt. Runs with `--yes`, and all CI runs, were not affected. A unit test now drives the CLI to the prompt.

## 0.1.0-alpha.42

- README rewritten in plainer language. Same content; no code change.

## 0.1.0-alpha.41

- Verified in CI on Windows, macOS and Linux with Chrome, Firefox and WebKit, Node 20 to 24: every example grade identical.
- `package.json` names the author, repository and issue tracker. The README lists requirements, says mustfail makes no network calls of its own, and says what feedback helps most.
- Example fix: one example test read the table before its rows arrived and flaked on slower runners. No change to mustfail itself.

## 0.1.0-alpha.40

- Code comments and unit-test fixtures use neutral example data. No behaviour change.

## 0.1.0-alpha.39

- **Second look.** The one run each strong or write-gated grade rests on is repeated once. If the two runs disagree, the weaker result counts and a note says what each run did. Found on a test that, with its delete failing, timed out on a toast wait in two runs and failed an assertion in a third. `--no-confirm` skips it.
- **What changed since last time.** With an earlier report in the output folder, the run ends with the tests that got stronger or weaker, and the HTML report shows the previous grade.
- Projects that other projects depend on (login, seeding, teardown) run once per phase, not once per repeat: their repeats all ran up front as extra logins.
- An unproven reason says when the data that broke the test is read by most tests in the run (probably the app's configuration, not the test's data).
- Not done, on purpose: turning traces, videos and screenshots off during fault runs. Suites usually record them only on retry, which mustfail already disables, and a suite can have code that reads the video and attachments, so switching them off could make a test fail for a reason that is not the fault.

## 0.1.0-alpha.38

From a full review of the code.

Fixed:
- A `maxFailures` in the config (common for CI) stopped the fault runs after that many failures, leaving the rest of the suite ungraded. It is now off during mustfail's runs, `globalTimeout` scales with the repeat count, and fault runs use `updateSnapshots: 'none'` so they can never write a snapshot. `-u`, `--last-failed` and `--global-timeout` are refused like the other clashing flags.
- A `globalSetup`, `globalTeardown` or snapshot path template named without `./` ('global-setup.ts') no longer fails with "Cannot find module" (broken since the temporary config moved to the output folder in alpha.36).
- Test files or folders with spaces in their names were not counted: "Playwright listed no tests".
- Generated ids that are not numbers or UUIDs (cuid, nanoid, ULID) in a URL path made the endpoint look different on every run, so its fault never applied. They are folded like other ids.
- Errors outside any test (a failing globalSetup, a crashed worker) were swallowed, because mustfail replaces the project's reporters. They are printed now, and a baseline failure is quoted in the test's reason.
- When the fault runs produced nothing (Playwright crashed), every test was graded not measurable without saying why. mustfail now stops with an error.
- "Asset", "Address" and "Settings" counted as saving verbs ("set", "add") when classifying writes. Words are matched whole, in one place instead of four slightly different ones.
- The temporary config is `.cjs`/`.mjs`, so its module type no longer depends on the package.json above the output folder (an ES-module project with `--out` outside the project).
- A listener or attachment error in mustfail's recorder can no longer surface as an error in a test.
- If a future Playwright moves the internal used to tell a test's body from its setup, mustfail now says so and treats the body as unknown, instead of reading every failed run as "broke in setup".
- Result paths use forward slashes on every OS (grade snapshots would not have matched on Windows).
- README: the example output was not what the cart example prints, and the grades table lacked "no data check".

Added:
- A REST `POST` the server answered with `201 Created` counts as a save, so a test that stays green when its create fails is graded weak (before, only paths holding a verb, PUT, PATCH and DELETE did).
- `import ... from 'playwright/test'` is hooked like `@playwright/test`; `mergeExpects()` results are recorded.
- A note when no test used mustfail's `test` object at all (tests built on a package in node_modules).
- HTML report: click a grade to filter, a search box, the failing error under each proof, all eight grades in the legend.
- The output folder gets a `.gitignore`: baseline.json and plan.json hold samples of API responses.
- In a CI log, one progress line every 25 runs instead of one per run.
- e2e case `cart-odd`: the cart example with the setups above, which must grade the same as cart.

## 0.1.0-alpha.37

- `--fail-on <grades>` exits with code 1 when any test gets one of the listed grades, for CI.
- Playwright flags that would break the runs (`--retries`, `--repeat-each`, `--reporter`, `-x`, `--max-failures`, `--ui`, `--debug`, `--list`) are refused with a reason.
- `--version`; `--help` works as the first argument; options that need a value or a number say so.
- Ctrl-C, SIGTERM (a CI timeout) and a closed terminal now reach Playwright straight away: it shuts down its workers and web server, then mustfail removes its temporary config. Before, a SIGTERM waited for the whole phase to finish.
- A clear error when the output folder cannot be written, and a note when most tests fail with no fault at all.
- Windows: path comparisons ignore drive-letter case; helper names are read from files with CRLF line endings.
- Unit tests run on Node 20 (no glob support in `node --test` there). CI workflow for Windows, macOS and Linux, Chrome, Firefox and WebKit, Node 20 to 24, and Playwright 1.50 to 1.65.

## 0.1.0-alpha.36

- Runs that broke in setup before their fault touched anything are no longer graded on. mustfail re-runs the tests that failed just before them with no fault, retries those runs once, warns with the error and the suspects, and grades not measurable where key runs still broke. Found on Strapi, whose rate-limit test leaves rate limiting on when it fails.
- New weak rule: a test that stays green when its own create, update, delete or save returns 500.
- Writes are recorded when sent, so a write whose response arrives after the test body ends is still faulted.
- REST writes are recognised as saves by method and path (PUT, PATCH, DELETE, or a path naming create, update, delete…).
- Playwright runs from the folder mustfail was started in; the temporary config lives in the output folder, with relative paths in your config made absolute, so suites that `git clean` between tests do not delete it.
- `/tokens` endpoints (API tokens, transfer tokens) are no longer treated as login endpoints.

## 0.1.0-alpha.1 to alpha.35

The first working versions: zero-touch hooking (CommonJS and ES modules), two baseline runs, blackout, targeted change-value, empty-list, change-rows, flip-booleans and failed-write faults, assertion text matching, helper attribution, request checks, leaky-run filtering, and the HTML and console reports.
