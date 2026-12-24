# Releasing

1. In a pull request, set the version in `package.json` and give it a `## <version>` part in `CHANGELOG.md`. Merge it.
2. If the release needs something else to be live first (a mustfail cloud change), wait for that.
3. On GitHub: **Actions > publish > Run workflow**, on `main`.

The workflow runs the unit tests, checks what the package would hold, publishes to npm, creates the `v<version>` tag and GitHub release from the changelog, and points npm's `alpha` tag at the version. If a step fails, fix the cause and run it again: it skips what is already done.

## One-time setup

npm has to know the workflow. Do this **on the day of a release**: npm drops a new setup that has not published anything within two days.

On npmjs.com, open the package's **Settings > Trusted publishing**, add **GitHub Actions**, and fill in:

| Field | Value |
| --- | --- |
| Organization or user | `ashwink-tech` |
| Repository | `mustfail` |
| Workflow filename | `publish.yml` |
| Environment name | leave empty |
| Allowed actions | tick `npm publish` and `npm dist-tag` |

Without the first action, npm only stages the version. Without the second, everything works except moving the `alpha` tag.

Rules: [npm's page on trusted publishing](https://docs.npmjs.com/trusted-publishers).

## By hand

`npm publish` from an up-to-date `main` still works. It publishes as `latest`. Then: `npm dist-tag add mustfail@<version> alpha`.
