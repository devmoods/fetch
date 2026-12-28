# AGENTS.md

`@devmoods/fetch` is a JSON-friendly wrapper around the Fetch API, with
timeouts and retries. It is built with Rollup and published from `dist/`.

## Pull requests

Do not post on GitHub yourself (no `gh pr create`, `gh pr comment` or
`git push`). Commit your work and run `hagos ship`. It pushes, opens or
updates the PR, and posts your replies to PR comments. Write the replies in
`.hagos/pr-replies.json` and the PR title and body in `.hagos/pr.md`.
If `hagos ship` refuses or is not there, tell the user.

## Releases

Do not edit the version in `package.json` or run `npm publish` by hand.

`release.yml` and `publish.yml` call the reusable workflows `npm-release.yml`
and `npm-publish.yml` in devmoods/actions. Its README says how they work and
what they check. Only the inputs are here.

Do not say a release step is missing before you check what is there. The
user has released from the GitHub UI before. Read
`.github/workflows/release.yml`, `.github/workflows/publish.yml` and the
steps below first. Most steps run inside the reusable workflows in
devmoods/actions. If you can not read them, say so instead of saying a step
is missing.

1. Run the Release workflow (`release.yml`) on `main` and pick `patch` (bug
   fixes) or `minor` (new features). Major versions are left out on purpose.
   Make that bump PR by hand, only when the user asks for it.
2. It opens a PR, "Release vX.Y.Z", that bumps the version and shows the
   release notes.
3. Merge the PR when CI passes. The Publish workflow (`publish.yml`) runs
   when `package.json` changes on `main` and the version has no tag yet.
   The `build` job builds and packs the package. The `publish` job runs in
   the `npm` environment and publishes the packed file to npm. The
   `release` job then creates the tag and the GitHub release. The notes are
   made from merged PRs. Bump PRs and PRs with the label `dependencies` are
   left out (`.github/release.yml`).

If Publish fails, merge a fix if the code needs one, and run Publish by hand
on `main`. It does not publish the same version twice, and it always tags the
published commit (the `gitHead` the build job writes into the package).
Running Release again updates the open bump PR.

Publish has no npm token. Only the `publish` job can log in to npm, with npm
trusted publishing. It is set up for the file name `publish.yml` (the file in
this repo) and the environment `npm`, so do not rename either. Only `main`
can deploy to the `npm` environment, so a workflow changed on another branch
can not publish.

The permissions in `publish.yml` are the most the whole called workflow can
use, also its `build` job, which installs and builds. So `npm-publish.yml`
must keep its own job permissions: `contents: read` on `build`, `id-token:
write` only on `publish`, and `build` only on `main`. Check this when you
move to a new version of devmoods/actions.

The `publish` job does not trust the `build` job. Before npm reads the packed
file, it checks the name, version and `gitHead`, that the rest of
`package.json` is the same as in the commit, and the files against `files`
in `publish.yml`. It can not check the code in `dist/` or the text of
`README.md` and `LICENSE`, so a bad build dependency can still change those.
When `files` or `exports` in `package.json`, or the files `postbuild.sh`
checks, change, update `files` in `publish.yml` too.

All actions and reusable workflows are pinned to a full commit SHA, with the
version in a comment. Update the SHA and the comment together. Use the same
version of devmoods/actions in both files.

Release pushes with the deploy key in the secret `RELEASE_DEPLOY_KEY`, so CI
runs on the bump PR. It also needs the repo setting "Allow GitHub Actions to
create and approve pull requests". devmoods/actions is private, so it must
allow access from repositories in the devmoods organization.
