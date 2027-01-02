<h1 align="center"><img src="https://raw.githubusercontent.com/ashwink-tech/mustfail/main/.github/assets/logo.png" alt="mustfail: a test passes only when it fails" width="460"></h1>

`mustfail` finds Playwright tests that stay green when the app is broken. It runs your suite while it fails or changes your API's responses, then reports which tests noticed. You don't edit your tests or your config.

```bash
npx mustfail run
```

```
mustfail: 3 decorative · 1 unproven · 3 strong  (of 7 tests)

DECORATIVE — Stays green when the app is broken
  cart.spec.ts:2  cart page loads
      Stayed green with every API call failing (3 calls failed).
      note: Only checks that elements are visible, not what they show.

UNPROVEN — Notices an outage; nothing more could be tested
  cart.spec.ts:6  shows cart items
      Fails when `items` emptied in GET /api/cart, so it needs that data, but none of the
      assertions mustfail could read are tied to its values.

STRONG — An assertion failed when the data was wrong
  cart.spec.ts:15  checkout works
      Failed when POST /api/checkout returned 500.
  merged.spec.ts:3  custom fixture: total shown
      Failed when `total` changed in GET /api/cart.
```

(Shortened output from `examples/cart`.)

A test that renames a project stays green while the save fails. mustfail finds it, and the check it suggests fixes it:

![Demo: the rename test passes even though the server rejects the save. mustfail grades it weak. With the suggested check added, it grades strong.](https://raw.githubusercontent.com/ashwink-tech/mustfail/main/docs/demo.gif)

mustfail also writes an HTML report to `.mustfail/report.html`. Click a grade to see its tests, or type to filter by test name or file.

![The HTML report for examples/cart: grade tiles, then each test with its grade and the reason](https://raw.githubusercontent.com/ashwink-tech/mustfail/main/docs/report.png)

**Requirements:** Node 20 or newer (20.6+ for ES-module projects) and `@playwright/test` 1.50 or newer. mustfail has no dependencies.

**Network:** without an upload key, `mustfail run` makes no calls of its own. (`mustfail prove` makes one, to the address you give it, to see that your app is up.) With one set, it may ask mustfail cloud whether your plan includes the [paid extras](#extras-with-a-mustfail-cloud-plan); that request holds the key and nothing else. `run` changes responses on their way from your app to the browser, through Playwright, and writes its report to a local folder. Only `mustfail upload`, when you call it, sends the report's test names, grades and reasons, and a random id of the run (never response samples) to the server you name, with the name of whoever last changed each test by `git blame` (never an email address; `--no-authors` leaves names out). Suggested fix code stays on your machine unless you pass [`--send-fixes`](#fix-pull-requests).

> **Alpha.** Run it against a local or disposable environment. Fault runs repeat your tests' requests, writes included, even the ones no fault targets. mustfail stops when your `baseURL` is not local, or when the baseline shows your tests saving to an address that is not, unless you pass `--allow-remote`. It knows a save by its shape (see [Limits today](#limits-today)), so a remote `POST` that answers 200 on a plain path gets past that check.

## What the grades mean

| Grade | Rule |
| --- | --- |
| **Decorative** | Passed a run where every API call returned 500, or ran no assertion. If the app is meant to work in an outage, see [`@survives-outage`](#extras-with-a-mustfail-cloud-plan) |
| **Weak** | Failed that run, but passed when mustfail changed its own data or failed its own write (a create, update, delete or save returned 500 and nothing it checks noticed) |
| **No data check** | Fails when the page can't load, but none of its assertions ties to a server value, and it stayed green when mustfail changed or emptied its data. Fine for browser-only behaviour like form rules or date pickers; a gap if you meant the test to verify data |
| **Strong** | An assertion failed when mustfail changed a value the test displays, emptied its list, flipped the true/false fields in its rows, or failed its write, or when the values the page sent were wrong. Marked "via a helper" when the only failing assertion sits in a setup helper (`createX`, `waitForX`) rather than the test or a check helper (`expectX`, `verifyX`) |
| **Request check** | Its real check reads the request the page sent, in a way mustfail could not test (see [Requests the page sends](#requests-the-page-sends)). Tests with other grades that also check their request say so in their reason |
| **Write-gated** | Stops when its own write fails, but only because a click or wait timed out. It waits for the save, and no assertion checks the result. If that write is only setup, the grade tells you little about what the test is for |
| **Unproven** | Needs the data (fails when it's gone), but no assertion mustfail can read ties to its values, and changing them didn't make it fail |
| **Not measurable** | Fails or flakes without faults, is marked `test.fail()` (a known open bug), makes no API calls in the browser, checks data it mocks itself, mocks a 4xx/5xx itself, or its key fault runs broke in setup for a reason the fault can't explain (see below) |

## Fix suggestions

Each test graded below strong comes with up to two changes, built from what the page actually showed:

```
DECORATIVE: Stays green when the app is broken
  cart.spec.ts:2  cart page loads
      Stayed green with every API call failing (3 calls failed).
      fix: The page showed '42.00' (total in GET /api/cart) and no assertion checks it.
        await expect(page.locator('#total')).toHaveText('42.00');
UNPROVEN: Notices an outage; nothing more could be tested
  cart.spec.ts:6  shows cart items
      fix: cart.spec.ts:8 only checks that the element is there. It showed 'Beans', which is items[*].name in GET /api/cart. Check the value instead.
        - await expect(page.getByRole('listitem').first()).toBeVisible();
        + await expect(page.getByRole('listitem').first()).toContainText('Beans');
```

Paste the change, or let `npx mustfail fix` apply the ones that need no judgment (it changes a test only while
it can tell it is the one that ran: after you edit the file, run mustfail again first; it lists the rest for you), then run mustfail again to see
whether the test is now strong. Suggestions never change a grade.
They name an element only when it has a test id or an id. The "check the save" snippet uses `page`, so
change it to your page object's page where needed. `examples/cart-fixed` is the cart example with every
suggestion applied, and all of its tests come out strong.

## How it works

1. **Baseline.** mustfail runs your suite twice with no faults. It records each test's API calls, the shape of every JSON response per endpoint (so it sees a list the app fetches again after the test creates a row), and the text each passing assertion checked. It leaves out tests that fail or flip between the two runs.
2. **Plan.** Each test gets one blackout run and up to three targeted faults (`--max-targeted`). On top of those come probes of the page's main list, one failed write of the test's own and, if it checks booleans, one flip of them. mustfail picks targets by matching the text your assertions checked against response values: a test that asserts `42.00` gets the field `total: 42` changed. A value the test created itself counts as a match even when the assertion only checks that the row is visible. mustfail spots those as values with digits in them (a generated name, say) that turn up only in a later response.
3. **Fault runs.** mustfail runs them all in one Playwright invocation with `--repeat-each`, on your config's workers and projects, and applies faults with `context.route`. It leaves login and session endpoints alone, and the signed-in user's own record (`/me`, `/users/me`) with them, because every test that signs in first would stop there. The exception is a test about signing in: when its title or file name says so ("logs in", "wrong password", `login.spec.ts`), it gets one more run in which the sign-in it makes in its body returns 500 (the sign-out, for a test about signing out). A `beforeEach` that signs in is never touched. So it can't prove a test that only shows the user's name or email.
4. **Retry of broken setups.** Sometimes a fault run fails before the test body starts, and its fault hasn't touched a single request. The fault didn't cause that. Most often an earlier test failed partway (fault runs make tests fail) and skipped the cleanup at the end of its body, leaving a setting on, a rate limit hit or leftover data behind. mustfail re-runs the tests that failed just before each such stretch with no fault, since their passing run tends to undo the damage. Then it retries the broken runs once. The report shows the error and the suspects. A test whose key runs still broke gets "not measurable" instead of a grade built on what was left. To fix it in your suite, move that cleanup into a fixture or `afterEach`. That also protects you when a real bug makes the test fail. (A `finally` block misses one case: when the test times out, Playwright closes the page and its `request` before `finally` runs.)
5. **Second look.** Each strong or write-gated grade rests on one run, so mustfail repeats that run once. If the two disagree (an assertion failed one time, a wait timed out the other), the weaker result counts and the test's notes say so. Skip this with `--no-confirm`.

Run it again into the same output folder and the new report ends with the tests whose grade changed (stronger, weaker, other). The HTML report shows each one's previous grade.

**When the page itself broke.** If the page threw an error that nothing caught while a test stayed green, the reason says so, and the report shows the error under it:

```
  shop.spec.ts:4  shop opens
      Stayed green with every API call failing (1 call failed), while the page threw an uncaught error.
      page error: TypeError: Cannot read properties of undefined (reading 'name')
```

It never changes a grade. Errors the page also throws with no fault are left out. The error text can quote response data, so it stays in the report: `mustfail upload` and the GitHub Actions summary leave it out.

**Pages that break when an API call fails.** The report ends with a list of these, whatever grade the tests got. They are likely bugs in your app, not in your tests:

```
PAGES THAT BREAK WHEN AN API CALL FAILS (1)
  /shop: TypeError: Cannot read properties of undefined (reading 'name')
      when GET /api/products returned 500
      reached by shop.spec.ts:4  shop opens
```

It covers calls that returned 500 and lists that came back empty, on pages your tests open. When several calls failed before the page threw, it names them all, since any of them can be the cause. It lists errors nothing caught, so it can't see a page that catches the error and shows nothing, or one that shows an unclear message. In `report.json` the list is `breaks`. It is not uploaded, nor put on the GitHub Actions summary.

### Mocks that no longer match the API

A test that mocks a call passes even when the API has changed since. When one test mocks a call (`page.route`, `routeFromHAR`) and another test in the same run lets it reach the server, mustfail compares the two answers:

```
STALE MOCKS — A mock does not match what the API sent in this run (grades do not change)
  GET /api/profile
      `user.full_name` is in the mock, but in no response the API sent. The API sent `fullName` there, which the mock lacks.
      `user.visits` is text in the mock and a number in the API's response.
      mocked in tests/profile.spec.ts:12  shows the name
      called for real in tests/home.spec.ts:4  greets the user
```

- **It sends no request of its own.** It reads the answers your tests already got in the baseline, so it can't create, change or delete anything.
- **Only names and types are compared**, in JSON answers with a status below 400. A mock that leaves fields out is normal and isn't listed.
- **An endpoint no test calls for real can't be checked.** The report names it. With `--experimental api-tests`, calls from tests that use only `request` count as real ones too.
- **"The API" is whatever server answered your tests.** A stub server counts as real.
- **A field the API sends only sometimes can be listed wrongly**, if no answer in this run had it. When rows have a `type`, `kind` or `__typename`, a mock of a kind the API didn't send isn't checked for extra fields.
- Left out: GraphQL calls with no name or several in one request, JSON-RPC, and answers from a service worker.

`report.json` lists the same under `mocks`. `mustfail upload` doesn't send it.

`report.json` starts with `version`, the shape of the file. It goes up only when a tool that reads the file would get something wrong.

mustfail hooks in at load time. In your own files, imports of `@playwright/test` (and `playwright/test`) resolve to a thin wrapper that adds the fixtures. Playwright runs from the folder you started mustfail in, as `npx playwright test -c <config>` would. mustfail writes nothing to your repo except the output folder (`.mustfail/` by default). The temporary config that wraps yours lives there, and mustfail removes it at the end.

That config is yours with a few settings changed for the run:

- retries off, also where a project or a spec sets its own, and mustfail's reporter in place of yours
- `maxFailures` off, since fault runs fail on purpose
- projects that others depend on (login, seeding) run once rather than once per repeat
- `globalTimeout` multiplied by the number of times each test runs
- `updateSnapshots: 'none'` during fault runs, so a page showing wrong data can't write or replace a snapshot

`baseline.json` and `plan.json` in the output folder hold samples of what your API returned: names, emails, whatever the app shows. mustfail adds a `.gitignore` to the folder to keep them out of git. Treat both files like test data from that environment. `report.html` and `report.json` hold no samples, but they do quote single values the page showed, in fix suggestions (`The page showed '42.00'`) and in error lines. Keep that in mind before you publish a report from an environment with real people's data.

## Options

```
npx mustfail run [options] [-- <extra playwright test args>]

  -c, --config <file>        Playwright config (default: playwright.config.{ts,js,mts,mjs,cjs,cts})
  -o, --out <dir>            Output folder (default: .mustfail)
      --changed [ref]        Grade only the spec files this branch changed (see "On pull requests")
      --max-targeted <n>     Targeted faults per test after the blackout (default: 3)
      --experimental <names> Faults still being validated, comma-separated (see below)
      --expect-timeout <ms>  Assertion timeout during fault runs (default: 3x the slowest baseline assertion, min 1500)
      --action-timeout <ms>  Action timeout during fault runs (default: your config's)
      --allow-remote         Allow a baseURL, or saves, that are not local (fault runs repeat real writes)
      --fail-on <grades>     Exit with code 1 if any test gets one of these grades, e.g. decorative,weak,
                             or if one got weaker than its saved grade: weaker
      --grades <file>        The saved grades file (default: mustfail-grades.json)
      --before <url>         prove: the address of the app without your change
      --require-proof        prove: exit with code 1 unless a test fails without the change and passes with it
      --no-confirm           Do not repeat the run each strong or write-gated grade rests on
      --no-summary           In GitHub Actions, do not add the grades to the run's summary page
      --yes                  Skip the confirmation prompt
  -h, --help                 Show this help
  -v, --version              Show mustfail's version

  npx mustfail run -- --project=chromium tests/checkout
```

Exit codes:

- **0:** the run finished, whatever the grades, unless `--fail-on` matched
- **1:** `--fail-on` matched, `--require-proof` found no proof, or mustfail crashed
- **2:** a usage or setup problem (no config, no `@playwright/test`, no tests listed, no saved grades to compare with, a remote target without `--allow-remote`, `--fail-on` on a run where most tests failed with no fault at all, a git clone too shallow for `--changed`, no app at `--before`)

Ctrl-C or a CI timeout stops Playwright and its web server, and mustfail removes its temporary config.

### When mustfail guesses wrong

mustfail tells a save, a sign-in and an id by their names and shapes. Where your API is different, say so in `mustfail.config.json`, next to your Playwright config, and commit it:

```json
{
  "calls": {
    "POST /api/orders/search": "read",
    "POST /api/orders/*/ship": "save",
    "POST /api/sessions": "save",
    "POST /api/enter": "login",
    "GraphQL PriceQuote": "read"
  },
  "fields": {
    "position": "id",
    "gridid": "value"
  }
}
```

| Say | For | What changes |
| --- | --- | --- |
| `"save"` | a call that saves something | A test that stays green when it fails is "weak". mustfail stops before the fault runs when it goes to an address that is not local. |
| `"read"` | a call that saves nothing, such as a search sent as a POST | Its data is changed like that of any other read, and it may go to an address that is not local. |
| `"login"` | a call that signs in or out | It is only made to fail in a test about signing in. |
| `"id"` | a field your app opens or deletes a record by | A wrong value in it is one no record has, so no other record can be hit. |
| `"value"` | a field mustfail takes for an id, a link or a token | Its value is changed and checked like any other. |

A call is a method and a path, without the server's address, or `GraphQL` and the name of the operation. `*` stands for one part of the path and `**` for any number of them; a name copied from a report, such as `PUT /api/notes/:id`, works too. The first line that matches counts. mustfail stops with exit code 2 when it cannot read the file, and says when no test made one of the calls.

`"read"` on a call that does save takes away a protection: fault runs would repeat it on a shared server without asking.

### Extras with a mustfail cloud plan

Grading, reasons and fixes are free and need no account. Three extras come with a [mustfail cloud](https://mustfail.com) plan or trial. Set `MUSTFAIL_UPLOAD_KEY` to an upload key from its settings, in your shell or on the CI step that runs `mustfail run` (or pass `--key`):

```yaml
- run: npx mustfail run --yes
  env: { MUSTFAIL_UPLOAD_KEY: '${{ secrets.MUSTFAIL_UPLOAD_KEY }}' }
```

**Tests that should survive an outage.** An app that falls back to cached or built-in data keeps working when every API call fails, so a good test of it stays green and gets "decorative". Tag the test, or its `describe`:

```ts
test('shows the last known rates', { tag: '@survives-outage' }, async ({ page }) => { ... });
```

mustfail then leaves out the run where every API call fails, and still changes the data the test reads. If an assertion fails on the changed data, the test is strong. A tagged test that stays green when its own write fails isn't marked down for it, but one that misses wrong data still is, and one with no assertion is still decorative.

**Coloured output.** On a terminal, strong tests are green; decorative, weak and weakened tests and failed `--fail-on` checks are red. Files and pipes get plain text, and so does a terminal where `NO_COLOR` is set.

**Grades on the GitHub Actions summary page.** In GitHub Actions, `mustfail run` adds its grades to the run's summary page: the tests that got weaker or have a grade that fails the run, how many tests have each grade, and each test with its reason and a link to its code. It covers that run only. `--no-summary` turns it off.

Without a plan nothing is added to the summary page, and the tag does nothing: the test is graded like any other and a note says so. That includes pull requests from forks, which get no secrets on GitHub: `--fail-on weaker` doesn't compare a test there that was saved with its tag in use, and lists it instead. A plain `--fail-on decorative` has no saved grade to go by and does fail on one, so use `--fail-on weaker` if you take pull requests from forks. If mustfail cloud can't be reached, the extras stay on, so an outage there can't fail your build. `MUSTFAIL_SERVER` (or `--server`) names another server.

### Experimental faults

`--experimental halve-list` adds one run per test: mustfail keeps the first half of the rows of one list (two rows or more) and drops the rest. It picks the list the test is about: one whose rows the assertions read, fetched in the test body, and fetched by fewer tests than the page you land on after signing in. It skips lists inside a row, and lists that look like the app's own setup (content types, field layouts, settings, locales) unless the test's body fetches one and its assertions read it. A test that checks the first row rightly stays green, so this fault never lowers a grade. When a test whose assertions read the list stays green (and still has every value it reads), its report gets a note saying no assertion checks how many rows the page shows, and a test graded below strong gets a `toHaveCount` suggestion that `mustfail fix` leaves to you. When a value assertion fails (a count, or text from a dropped row), a weak, unproven or "no data check" test becomes strong. It is off by default until its grades have been checked on more suites: if a note or a raised grade looks wrong, please open an issue.

## In CI

Read a first report and agree with it before you gate a build on grades. Then, in GitHub Actions for example:

```yaml
- run: npx mustfail run --yes --fail-on decorative -- --project=chromium
- uses: actions/upload-artifact@v4
  if: always()
  with: { name: mustfail-report, path: .mustfail/report.html }
```

CI has no terminal, so mustfail skips the prompt anyway; `--yes` makes that explicit.

To send runs to a mustfail cloud dashboard, add `npx mustfail upload` after the run. The dashboard splits grades by who last changed each test, and by whether that commit had an AI co-author (a `Co-authored-by` trailer from Claude, Copilot, Cursor and the like). That needs the git history, which `actions/checkout` leaves out by default:

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }
# ... npx mustfail run ...
- run: npx mustfail upload --server https://app.mustfail.com --key "$MUSTFAIL_UPLOAD_KEY"
  env: { MUSTFAIL_UPLOAD_KEY: '${{ secrets.MUSTFAIL_UPLOAD_KEY }}' }
```

If an upload times out, it is safe to run `mustfail upload` again: the dashboard stores each run once.

A full run takes 3 to 4 times your suite's runtime, so run it on a schedule on your main branch, and grade only what changed on pull requests.

### Fix pull requests

`npx mustfail upload --send-fixes` (or `MUSTFAIL_SEND_FIXES=1`) also sends the edits `mustfail fix` would make for each decorative or weak test, so that mustfail cloud can show the change to people in your org there, and open a pull request with it when one who can push to your GitHub repository asks. It is off by default, because this is code: the lines it changes in your test files, the line below each line it adds, and values your page showed, such as a name or a total. mustfail cloud keeps only those of your default branch, so add it to that upload only. A pull request build sends none.

**Look at the code before you turn it on.** After a run, `npx mustfail upload --send-fixes --dry-run` prints every line that would be sent, and sends nothing. Do not turn it on where a page shows real people's data or a secret, such as an API key, or where a test file has a password written in it: mustfail leaves out values that look random, but it can't tell every secret from other text. On your machine, an upload also prints the code before it sends it. In CI it prints only the names of the files, because others may be able to read the log.

The code goes only to an `https://` address, or to a server on your own machine.

Only files that git has exactly as they are on disk are sent. Fixes that need your judgment are left out, as in `mustfail fix`.

### On pull requests

`--changed` grades the spec files the branch changed, and the ones that import a file it changed (a page object, a fixture):

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }
# ... install, start your app ...
- run: npx mustfail run --yes --changed --fail-on weaker
```

- It compares with the point where the branch left its base: the pull request's target branch on GitHub, GitLab, Bitbucket and Jenkins, otherwise `origin`'s default branch. Name another with `--changed <branch or commit>`. Uncommitted changes count too.
- It needs the git history back to that point, hence `fetch-depth: 0`.
- It grades whole files, not single tests, since a changed hook or constant can affect any test in its file.
- When no spec file changed, it grades nothing and exits 0. A change to the app alone selects no tests: mustfail grades tests, so keep the scheduled full run.
- A change to the Playwright config or a setup project can affect every test. mustfail says so and doesn't grade the rest.

**Changed expected values.** When a test fails, the quick way out is to change the answer it expects. Its grade doesn't show that: a test changed from 42 to 43 still catches a wrong value, so it stays strong. `--changed` therefore lists each existing assertion whose expected value the branch changed:

```
Warning: this branch changed the expected value of 1 assertion. Check that the new answer is right, and not only what the app shows now. This does not fail the run.
  cart.spec.ts:12  total is right
      - expect(page.locator('#total')).toHaveText('42.00')
      + expect(page.locator('#total')).toHaveText('43.00')
```

It is a warning only, since most such edits are right. The [GitHub Actions summary](#extras-with-a-mustfail-cloud-plan) shows the same list. The values stay in the log, the summary and `report.json`; `mustfail upload` doesn't send them. mustfail reads the spec files and the helpers whose assertions ran, and follows a constant declared in the same file. It doesn't see values kept in another file, in a table the test loops over, or in snapshot files.

### Prove that a fix's tests fail without the fix

A test written along with a bug fix can agree with the bug: it passes with the fix, and it would have passed before. `mustfail prove` runs the spec files your branch changed against a copy of the app without the change, then against the app with it:

```bash
git worktree add ../before "$(git merge-base origin/main HEAD)"
(cd ../before && npm ci && PORT=4000 npm start) &    # however your app starts, on another port
npx mustfail prove --before http://localhost:4000
```

```
mustfail prove: 1 fails without the change · 1 passes without it too · 0 not judged

FAILS WITHOUT THE CHANGE: passes with it, so it can tell the two apart
  cart.spec.ts:4  total is right
      A check failed on the app without the change at cart.spec.ts:7: Error: expect(locator).toHaveText(expected) failed

PASSES WITHOUT THE CHANGE TOO: new or edited, and does not prove the fix
  cart.spec.ts:9  total is shown
      Passes on the app without the change too.
```

- **It suits bug fixes and changed behaviour.** A test for a brand new page always fails on the old app, whatever it checks. A branch that only tidies up its tests has nothing to prove, so passing on both is right there.
- `--require-proof` exits with 1 unless at least one test fails without the change and passes with it, and with 2 when no new or edited test could be judged. Without it, `prove` lists and exits 0.
- mustfail puts `--before` in place of the `baseURL` in your config. A test that goes to a full address (`page.goto('http://localhost:3000/cart')`) stays on the same copy, so it is not judged. mustfail can't see the address of a call made through `request.newContext()`.
- If the bug was in the backend, the old copy needs the old backend too. mustfail tells you when both copies used the same local server.
- Each test runs twice on each copy, with its real creates, updates and deletes. One that passes only some of the time is not judged.
- It judges the tests whose own lines the branch wrote or edited, and counts the rest of the file. A new row in a table of cases that a loop turns into tests counts as the rest, unless it fails without the change.
- It finds the branch's base as `--changed` does. Name another with `--changed <branch or commit>`.
- The results are also in `.mustfail/proof.json`. Grades and `report.json` stay as they were.

### Adopt it without fixing the backlog first

Save the grades your tests have today, and fail only when one gets weaker:

```bash
npx mustfail run     # a full run
npx mustfail save    # writes mustfail-grades.json: commit it
npx mustfail run --fail-on weaker
```

A test already decorative stays allowed; a strong test that drops to weak fails the run. To hold new tests to a standard as well, list grades beside it: `--fail-on weaker,decorative,weak` also fails a new test that comes out decorative or weak. A test that became not measurable is listed but doesn't fail the run, unless you list `"not measurable"` too. A saved test that is gone is listed too: a renamed test counts as new, so listing grades beside `weaker` is what stops a rename from hiding a drop.

When tests improve, or a lower grade is intended, run `npx mustfail save` again and commit the file; it prints every grade it lowers. After a `--changed` run it updates only the tests that ran. A test the run couldn't judge (it failed or wavered with no fault, or was skipped) keeps the grade it had. Grades saved from a run with `--experimental` compare only with runs that use it too, since those faults can raise a grade. The file holds test names and grades, never response data.

## API tests (experimental)

```
npx mustfail run --experimental api-tests
```

This grades tests that call your API with Playwright's `request` and open no browser. Without it they come out not measurable.

mustfail makes every value in a response wrong (texts, numbers, true and false) and sees whether an assertion objects. It also empties the longest list, fails one of the test's own writes, and runs once with every call failing. Some tests get a run more:

- It deletes something and reads anything afterwards: the delete is answered as usual but deletes nothing.
- The API refuses one of its calls (401, 403, 404, 422): that call answers 500 instead.
- An answer holds an empty list: a row appears in it.

| Your test | Grade |
| --- | --- |
| checks a value that came back | strong |
| checks only the status code of a call that returns data | no data check |
| loops over the rows, checking only that each has a title | no data check: it also passes with wrong titles and with no rows |
| expects a 401, 403, 404 or 422 and checks for it, also after creating what it needs | strong |
| deletes a record, and checks that it is gone or no longer in the list | strong |
| expects an empty list and checks for it | strong |
| stays green when its own write fails | weak |

What it leaves alone:

- **Calls outside the test's body.** What `beforeEach`, fixtures and `afterEach` do stays real.
- **Every id a write returns, and any value a later call takes from a response to name a record**, so cleanup never deletes somebody else's. mustfail knows an id by its name (`id`, `orderId`, `order_id`, `orderid`), and another field by seeing its value in a later path, or in the query or body of a delete. A wrong id, order number, code or reference is one nobody has. Links, tokens, dates and page counts stay too.
- **A delete after the test's last assertion.** That is the test tidying up, and a note on the test says so.
- **`request` in a test that opens a page.** There it is setup, and the test is graded on what the page shows.

A test that reads a record, changes one field and sends the whole record back will send the wrong values. A record deleted by a number mustfail cannot tell is a name (a field called `position`, used only in `afterAll`) can still be the wrong one, unless [you say so](#when-mustfail-guesses-wrong), and a test whose own delete is held back leaves its record behind. Use a local or disposable environment, as for any run. There are no fix suggestions for API tests yet.

## Requests the page sends

Some tests check what the page sent, not what came back:

```ts
const [req] = await Promise.all([page.waitForRequest('**/api/tasks'), page.getByRole('button', { name: 'Add' }).click()]);
expect(req.postDataJSON()).toEqual({ title: 'Buy milk' });   // strong: a wrong title fails it
expect(req.postDataJSON().title).toBeTruthy();               // weak: any title passes
```

Such a test gets one more run, in which its assertions are handed wrong values in place of the ones the page sent. If one fails, the test is strong. If the test stays green, and has no other check that may be about the request, it is weak.

**The request itself is never changed.** It reaches your server, or your mock, as the page made it. Only Playwright's own matcher sees the wrong values, so no click, later call or cleanup can use one.

mustfail follows a body read with `postDataJSON()` or `postData()`: the whole of it, a part, or a field read right in the assertion, also through `expect.poll` and in a list the test collects. These come out "request check", or keep the grade they have:

- a text field stored in a variable and checked after an `await` (a number or true/false stored that way isn't recognised), or one taken from `JSON.parse(req.postData())`
- anything inside `toPass()`, where a wrong value would repeat the steps in it
- a request picked out by its body, as in `page.waitForRequest(r => r.postDataJSON().title === title)`: that may be the check itself
- `.not` and custom matchers
- a request's URL, method, query and headers, whether they are checked before the body or after it, file uploads, and `postDataBuffer()`

## Limits today

- **A page that deletes by a number mustfail cannot tell is a name can delete the wrong record.** Fault runs change numbers a test checks. Ids stay as they are, and a field called `number`, `code`, `reference` or `orderNo` gets a number no record has. A row the page deletes by a field called `position`, say, can still be another one, unless you [say that it is an id](#when-mustfail-guesses-wrong). One more reason to use a disposable environment.

- **No sharding.** mustfail refuses `--shard`: Playwright counts each repeat of a test as a test of its own, so a shard would get different tests in the baseline and in the fault runs. To split a run, give each job its own folder or `--project`, and its own `--out`.
- **mustfail sees tests that get `test` from `@playwright/test`, directly or through your own fixtures or a shared fixtures package** (a workspace package or one installed from a registry). It can't reach a browser the test launches itself (`chromium.launch()`), or, unless you turn on [`--experimental api-tests`](#api-tests-experimental), tests that only call an API. If a package that imports `@playwright/test` misbehaves under mustfail, `MUSTFAIL_HOOK_PACKAGES=0` limits the hook to your own files. It grades those not measurable, and tells you when it saw no test at all.
- **mustfail recognises a save by its shape.** For GraphQL, that's a saving verb in the operation name. For REST, it's PUT, PATCH, DELETE, a saving verb in the path, or a POST the server answered with 201. A create that answers 200 on a plain path (`POST /orders`) counts too when the baseline shows the page's list without the record before the call and with it after. When the page doesn't read its list again, mustfail still fails that call once, but a test that stays green then doesn't get "weak", unless you [say that it saves](#when-mustfail-guesses-wrong).
- **ES modules need Node 20.6 or newer.** mustfail redirects `require` calls through a `--require` hook, and `import` statements through a Node loader hook (`module.register`, or `module.registerHooks` from Node 26 on). A project with `"type": "module"` or an `.mjs`/`.mts` config needs the loader. So does a CommonJS project that uses a fixtures package written as ES modules: on older Node, that package's tests come out not measurable.
- **Browser traffic only.** Data your app fetches on the server (Next.js SSR, server components) never reaches the browser, so tests that depend on it come out not measurable. So do API-only tests using `request`, unless you turn on [`--experimental api-tests`](#api-tests-experimental). A browser context the test opens itself (`browser.newContext()` to sign in a second user, in the test or in a fixture) is recorded and faulted like the one Playwright gives it; one from a browser the test launches itself is not.
- **mustfail never changes a request your app sends.** It tests a check of one by what the assertion is given, and can't follow every way of writing it (see [Requests the page sends](#requests-the-page-sends)).
- **mustfail flips booleans only when the test shows signs of reading them.** A test asserting `toBeChecked`, `toBeEnabled` or `toBeDisabled` gets one extra fault that flips the true/false fields in the rows of a list it reads. That happens when its checked text comes from that list, or when a boolean in the list changed between responses. A checkbox or button outside a list is matched by name: "Email notifications" and the field `emailNotifications`, or `notifications.email`. Only that field is flipped, and never in a test whose page saves or deletes anything, cleanup included, because the page could send the wrong value back. If a page that saved nothing before tries to save in such a run (a test that turns the setting on when it is off), mustfail stops that save. A test that stays green then keeps its grade, with a note. Booleans whose name matches nothing stay as they are.
- **mustfail reads every field of a list's first five rows, and less of the rows after them.** A row further down is linked when your assertion or its locator holds a text only that row has, such as an invoice number. Whole numbers in those rows are not linked: among hundreds of rows they match by accident.
- **A strong grade means some assertion failed.** It doesn't tell you the one you care about did. When the only failing assertion sits in a helper whose name has no check verb (`createMetric`, `waitForTile`, as opposed to `expectRow` or `verifyTotal`), mustfail marks the grade "strong (via a helper)" and names the helper. That's often a page object checking the setup it just did, while the test's own check is a count or a boolean mustfail can't see. mustfail tells helpers apart by name only.
- **A changed value that breaks a click proves nothing.** A test that finds a row by the value mustfail changed stops on the click before any assertion runs. It doesn't get "strong", but its reason says the wrong value stopped it.
- **Unproven also covers tests that only need the app's own configuration.** When the blackout breaks a test in setup, the next fault that breaks it is often an emptied schema or menu list (`/init`, content-type definitions). The grade stays unproven, and the reason says so when most tests in the run read that call. If you run one feature's folder, most of its tests read that feature's own list too, so treat the wording as a hint.
- **The suspects in a broken-setup warning are a shortlist.** Tests in one file run back to back, so the one that leaked state looks the same as its neighbours. The retry fixes the grades either way.
- **mustfail repeats only the deciding run.** A test with a race in it can stop at a different step each time: a wait one run, an assertion the next. mustfail runs the deciding run of a strong or write-gated grade twice and counts the weaker result. Two runs catch such a race often, not always, and mustfail runs the deciding run of any other grade once.
- **Two baseline runs** catch some flaky tests and miss others.
- **Runtime:** a full run takes about 3 to 4 times your suite's runtime. Use `--changed` or pass extra Playwright args to scope it.
- **Tested on Playwright 1.50 to 1.65** (1.50, 1.53, 1.56, 1.59, 1.62 and 1.65, every example grade identical) and Node 20, 22, 24 and 26, on Linux, macOS and Windows, with Chrome, Firefox and WebKit (every example grade identical in CI). Also run with Chrome/Chromium against Strapi's admin, settings and content-manager e2e tests.

## How this differs from similar tools

| Tool | Approach | Needs test changes |
| --- | --- | --- |
| **mustfail** | Fails or changes real API responses at runtime and checks whether each test notices | No |
| playwright-mutation-gate | Inverts each test's primary assertion and checks the test goes red | Yes, mark one assertion per test |
| falsegreen, hollowtest, vacuous | Read test source for patterns that can't fail (no assertion, tautologies) | No, but can't see runtime behaviour |
| Stryker and other mutation tools | Change application source and run unit tests | No, but unit-level rather than end-to-end |

## Development

How it is built and why: [docs/architecture.md](https://github.com/ashwink-tech/mustfail/blob/main/docs/architecture.md).

```
npm test            # unit tests (node:test, no dependencies)
npm run test:e2e    # runs mustfail on examples/tasks, tasks-esm, cart and cart-odd and compares every grade with test/expected/
node test/e2e-paid.js      # the @survives-outage tag with and without a plan, on examples/rates
node test/e2e-shop.js      # settings checkboxes, long lists and saves that answer 200, on examples/shop
node test/e2e-api.js       # API tests with --experimental api-tests, on examples/api
node test/e2e-mocks.js     # mocks that differ from the real API
node test/e2e-pr.js        # --changed, save and --fail-on weaker, in a throwaway git repository (--esm: as ES modules)
node test/e2e-prove.js     # prove, with a fixed and an unfixed copy of the cart app (--esm: as ES modules)
node test/e2e.js --update        # rewrite the snapshots after an intended change (review the diff)
node test/matrix.js 1.50.1 1.65.1  # the tasks example against other @playwright/test versions
```

Releases: [docs/releasing.md](https://github.com/ashwink-tech/mustfail/blob/main/docs/releasing.md).

The examples need Google Chrome installed (they use `channel: 'chrome'`). The e2e script generates `examples/tasks-esm` from `examples/tasks`, so edit the tasks app and leave the copy alone. It also generates `examples/cart odd` from `examples/cart`, with the awkward setups that broke mustfail before: spaces in paths, a bare `globalSetup` name, `maxFailures`, an import from `playwright/test` and an output folder outside the project.

## Feedback

The most useful report is a grade you think is wrong. Send the test (or a cut-down copy) and the reason mustfail gave, in an issue at https://github.com/ashwink-tech/mustfail/issues. Leave out response data from your own environment; the reason and the test source are enough.

## License

MIT. Built by Ashwin ([ashwink-tech](https://github.com/ashwink-tech)).
