# Phase 2: fix suggestions

Phase 1 tells you which tests can't fail. Phase 2 tells you which line to change so they can.

For each test graded below strong, mustfail prints the assertion to add or change, using values the page
actually showed in the baseline run and the response field each value came from. You can paste the
suggestion as it is, and a run of mustfail afterwards shows whether it worked.

## What mustfail suggests

| Evidence from the baseline run | Suggestion | Grades it applies to |
|---|---|---|
| An assertion only checks that an element is visible or attached, and that element's text holds a value from a response | Keep the same locator and check the value: `toBeVisible()` becomes `toContainText('Beans')`. mustfail shows the source line before and after. | decorative, weak, no data check, unproven, write-gated |
| The page showed a response value in an element that has a stable handle (a test id or an id, on the element or a close parent), and no assertion checks it | Add `await expect(page.locator('#total')).toHaveText('42.00')` and name the field the value came from (`total` in `GET /api/cart`) | decorative, weak, no data check, unproven, write-gated |
| The test's own save failed and it stayed green | Wait for that request and check that it succeeded, or check what the page shows after the save | weak, decorative |

mustfail suggests nothing for strong tests, and nothing for not measurable tests (there is no run to learn
from). A test graded "no data check" may be about browser-only behaviour, so its suggestion starts with
"If this test should check data".

## Where suggestions show

- **Terminal:** a `fix:` line under the test's reason, with the code on the next line.
- **HTML report:** a "Fix" block in the Why column, with the code ready to copy.
- **report.json:** `results[].suggestions`, an array of `{ kind, at, code, before, why }`.

## What the baseline run records, newly

1. **For each passing locator assertion:** the locator as Playwright writes it (`getByRole('listitem').first()`,
   from `Locator.toString()`), and the file and line of the `expect` call.
2. **At the end of each passing test body:** up to 300 short texts the page shows, each with a stable
   locator for its element when there is one: a test id, then an id that doesn't look generated, on the
   element or a parent up to three levels up. The texts stay in the output folder with the rest of the
   baseline, which mustfail already keeps out of git.

Both happen in the baseline only. Fault runs are unchanged, so phase 2 can't change a grade.

## Choosing what to suggest

- **Response fields:** only fields from the test's own responses count, never login, session, the user's own
  record or telemetry.
- **Order of fields:** fields from the endpoints the fewest tests read come first, because those are the
  test's own data and not the app shell.
- **Where the values come from:** text in a list row (a name, a price) comes before a lone number, since a
  small number matches by accident far more often.
- **Created values first:** a value that first arrived after the test acted (the row it just added) comes first.
- **Write-gated tests:** these already stop on their save, so they get a page value only if the test created it.
  A row that was there before says nothing about the save.
- **Checkbox and enabled states:** a test whose only assertions are of this kind gets no text check, because it's
  about the state.
- **How many:** at most two suggestions per test, so the report stays readable.
- **Placeholders:** if an element has no stable handle, mustfail still names the value and field and writes the
  locator as a placeholder for you to fill in. It never suggests `getByText(value)` with
  `toHaveText(value)`, because that pair passes when the value shows up anywhere on the page.

## How we know a suggestion works

Each example suite gets a copy with its suggestions applied (`examples/cart-fixed`). The e2e test runs
mustfail on that copy and expects every suggested test to come out strong. If a suggestion doesn't make its
test strong, the e2e test fails, so a bad suggestion can't ship quietly.

## Status (5 Dec 2026, branch `phase-2-fix-suggestions`)

- **Cart example:** every test below strong gets a suggestion. `examples/cart-fixed` applies each printed line
  exactly as printed, and all 7 tests come out strong, checked by the e2e run.
- **Tasks example:** I pasted the suggestions for six tests (decorative, unproven, no data check) into a scratch
  copy, and all six came out strong. The suite went from 17 to 23 strong, with no other grade changed.
  - **No suggestion:** the write-gated test (its new row comes from the POST response, which the baseline
    doesn't record) and the checkbox-only test.
  - **Request check:** that test asserts its request body, which needs no fix.
- **No regressions:** the full e2e run (tasks, tasks-esm, cart, cart-odd, cart-fixed) passes with every
  earlier grade unchanged.
- **Unit tests:** 93 pass, 19 of them new in `test/unit/suggest.test.js`.

Closed on 5 Dec, after reading Commotion's write-gated tests:
- **Page objects:** snippets use the page as the test reaches it (`page`, `pageManager.page`, `tasksPage.page`),
  read from the test's own source.
- **Write-gated tests:** the fault runs now record where each test stopped (Playwright's error location and
  the user frames above it). The suggestion rewrites that line so the stop becomes an assertion:
  - **A `locator.waitFor()`:** becomes `expect(locator).toBeVisible()`, or the matcher for its `state`, with
    the options kept. This covers 11 of Commotion's 15 write-gated tests.
  - **A `waitForResponse` that only matches `ok()`:** loses that condition and gains
    `expect(res.ok()).toBe(true)` (2 tests).
  - **A plain `Error` from a helper:** mustfail points at the line, with no code. Commotion's 3 toggle tests
    stop in `setReadonlyToggle`, which swallows its `expect`.
- **Save responses:** the baseline keeps each save's JSON response apart from the read shapes. The planner never
  sees it, so the row a save created can be suggested by name. A stamped name like `Attr-1765...` beats a type
  like `Text`.
- **More locators:**
  - form fields by label or placeholder, checked with `toHaveValue`;
  - a container found by role, when it has an `aria-label` or is the only table, list or dialog on the page.
- **The signed-in user:** marked by where the value comes from (a `/user` or `/me` path, a `viewer` or
  `currentUser` object), no longer by the field name, so a record's own `name` on a detail page counts.
- **GraphQL waits:** a GraphQL save is matched by its operation name in the request body.

Commotion run 54 (5 Dec; 35 tests, 34 minutes against UAT) and what it changed:
- **Write-gated:** all 10 write-gated tests got a rewrite of the exact line they stopped on, page-object lines included.
  - 8 are `waitFor` lines that become an `expect`.
  - 2 are `waitForResponse` predicates that lose `&& resp.ok()`.
- **Toggle tests:** the 2 that stop in `retry-utils.ts:113` are pointed at, along with the `base-page.ts` caller.
- **Problems the real data showed, now fixed** (checked by regrading run 54 offline):
  - **Who made a row:** `createdByUser.fullName` (the signed-in user on every row) counts only on an exact match.
  - **Signed-in user:** profile operations such as `UserProfileGet` are treated as the signed-in user.
  - **App configuration:** labels from config, dropdown and menu operations (`ChatbotDropdownConfigGet`) are
    not test data.
  - **Machine values:** the id filter no longer drops stamped names like `Updated-1796486857024`.
  - **Stamped values:** a `Date.now()` value uses the test's variable (`updatedName`, `attr1`), not the literal.
  - **Created values:** a save that returns a row already on the page did not create it, and enum values in a
    save's response are not the record.
  - **No repeated lookups:** no value check on a locator built from the same value
    (`getAttributeRow(attr1)` with `toContainText(attr1)`).
- **Grade changes:** the 6 grade changes between run 51 and run 54 came from UAT (serial groups and an avatar
  upload breaking setup), not from this build. Suggestions run after grading.

Proof run (Commotion run 55, 5 Dec): run 54's suggestions applied to 8 write-gated tests in 5 files, then
run again.
- **Now strong:** TC_JR_116 and TC_JR_117 outright. TC-AW-969, TC_JR_120 and TC_JR_122 too, with the note that
  the failing assertion is in a helper.
- **Not measurable:** TC-AW-1011, because a network drop broke its serial group.
- **Still write-gated:** TC_QUAL_4 and TC_QUAL_11. The test's own wait was fixed, but a second wait gates the
  save: `armPersistWait` in `base-page.ts` also matches only `resp.ok()`, with `ok()` on its own line. mustfail
  didn't recognise that layout. It does now, and suggests the change there (a shared helper with 76 callers,
  so not applied).
- **Second suggestion applied (run 56):** with the `armPersistWait` change applied, TC_QUAL_4 and TC_QUAL_11
  come out strong, with the failing assertion in that helper. 7 of the 8 tests are now strong; the 8th is
  unmeasured because of the network drop.
- **Lesson:** suggestions peel one gate per run. A test can sit behind several waits that each match only
  success.
- **Toggle helper:** the 2 toggle tests are waiting on the owner's decision about the shared toggle helper.
- **No stable handle:** on the evals page, 32 of 35 texts had no test id, id or role container.

## Added overnight (6 Dec)

- **`mustfail fix`:** applies the suggestions that need no judgment, and lists the rest.
  - **Rules:** a line changes only if it still reads as it did during the run; a suggestion applies whole or
    not at all; a shared helper line changes once; a second run adds nothing.
  - **Check:** the `cart-autofix` e2e step rebuilds cart, runs `mustfail fix`, and expects all 7 tests strong
    (they are).
- **Checkbox tests:** a test whose only checks are checkbox state, and whose own save failed unnoticed, gets
  "reload, then check the state again". A browser-only checkbox (no save) gets nothing.
- **Count checks:** when emptying the page's data list left a test green, it gets `not.toHaveCount(0)` on the
  list's repeated test id. The suggestion says plainly that this catches an empty list only. On tasks, applying
  only that check moved two tests up one grade: from decorative and from no data check, both to unproven.
- **Rows:** a table cell without a handle is found through its row, named by its first cell:
  `getByRole('row').filter({ hasText: 'Audience Id' })`. The row's name itself gets no row handle. Checked in a
  browser on role=grid and table markup.
- **Measuring:** text that still has no handle keeps a short tag and role trail in the baseline, so the next
  real run shows which markup goes unnamed.

Commotion run 59 (6 Dec, after the test user's password was updated; 35 tests, 25 minutes, no network
drops):
- **Grades:** 21 strong, 5 write-gated, 8 no data check, 1 unproven. Run 54 had 11 strong and 10 write-gated:
  the applied suggestions held across all five spec files.
- **Handles:** of 349 texts the scan recorded, 23% now have a row handle (none before), 14% a role
  container, 3% a test id or id, and 57% still none. Nearly all of the unnamed text is plain nested `div`s;
  13 are inside `role="alert"`, now treated as a container.
- **Fixed from this run's data:**
  - a row named by a `Date.now()` value (`context_1796521629158_02i09o`) now uses the test's variable, or the
    suggestion is dropped;
  - a first cell with two lines (a name, then its category) now names the row by its first line only.
- **Write-gated:** TC-AW-971 and TC-AW-1019 now stop at a second wait (`evals-metrics-page.ts:553`), which
  their suggestion now rewrites.

## n8n, a bigger open-source suite (6 Dec)

n8n 2.50.7: 1,026 e2e tests in 237 files. Run here against the published npm build on SQLite (Node 24, no
Docker), with the suite's own `tsconfig` pointed at `n8n-containers` source and `channel: 'chrome'`; both are
local setup edits, not sent anywhere. At about 25 seconds per fault run on 2 CPUs the whole suite is a day's
work, so two folders: `credentials` (26 tests) and `sharing` (17, mostly two signed-in users).

- **Grades** (credentials + sharing, 43 tests, 73 minutes): 13 strong, 1 weak, 7 no data check, 2 unproven,
  1 write-gated, 19 not measurable. Of the 19: 8 API-only tests (correct), 6 unstable on this slow box, 1 that
  needs a server setting I did not turn on, and serial-group tests that depend on the one before.
- **Fixed from this run:**
  - contexts a test opens itself (`browser.newContext()`, n8n's `start.withNewUser()`) were not measured; now
    recorded and faulted like the fixture's own. "Set a default credential when adding nodes" went from not
    measurable to strong; the tasks example's "own browser context" test likewise;
  - suggestions hard-coded per-run values (`'Test Project 27q1B2e9'`) and leftover generated ids from other
    tests; now the test's variable, found by literal prefix, or nothing;
  - config text suggested as data (`'Enterprise'` from `/rest/license`, a label from `/types/credentials.json`,
    the role name `'Owner'`, the enum `'credential'`);
  - a "plain Error" suggestion on `page.waitForRequest: Target page closed`, printed as a line to delete;
  - snippets used `page` in tests that only take `n8n`; now `n8n.page`;
  - a label handle shared by three fields (`getByLabel('editable input')`) failed in strict mode.
  - a test that found a credential by name (`filter({ hasText })` then `toBeVisible()`) was graded "no data
    check": the name sat past row 5 of a long list, and a value named only in the locator was a weak link.
    Both fixed; it now comes out strong.
- **Proof:** `mustfail fix` applied 5 suggestions to 4 tests. Three are now strong. The fourth checks a node
  name that the test also uses to find its way, so a wrong name fails the navigation before the check: it moved
  to unproven, and no value check can do better there.

## Out of scope for phase 2

- Rewriting test files automatically. mustfail prints the change and you apply it. A `--fix` flag can come once
  the suggestions have proved themselves on real suites.
- Count assertions for lists (`toHaveCount`). mustfail knows how long a list was, but not which locator
  matches its rows.
- Booleans (checkboxes, enabled states). mustfail can't link them to a field by text.
