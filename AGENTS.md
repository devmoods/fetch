# AGENTS.md

`@devmoods/fetch` is a JSON-friendly wrapper around the Fetch API, with
timeouts and retries. It is built with Rollup and published from `dist/`.

## Releases

Do not edit the version in `package.json` or run `npm publish` by hand.

1. Run the Release workflow (`release.yml`) on `main` and pick `patch` (bug
   fixes) or `minor` (new features). Major versions are left out on purpose.
   Make that bump PR by hand, only when the user asks for it.
2. It opens a PR that bumps the version and shows the release notes.
3. Merge the PR when CI passes. The Publish workflow (`publish.yml`) runs
   when `package.json` changes on `main` and the version has no tag yet. It
   publishes to npm (`prepublishOnly` runs the build) and creates the tag
   and the GitHub release. The notes are made from merged PRs. Bump PRs and
   PRs with the label `dependencies` are left out.

If Publish fails, merge a fix if the code needs one, and run Publish by hand
on `main`. It does not publish the same version twice, and it always tags the
published commit. Running Release again updates the open bump PR.

Publish has no npm token. It uses npm trusted publishing, which is set up
for the file name `publish.yml`, so do not rename that file. Release pushes
with the deploy key in the secret `RELEASE_DEPLOY_KEY`, so CI runs on the
bump PR. It also needs the repo setting "Allow GitHub Actions to create and
approve pull requests".
