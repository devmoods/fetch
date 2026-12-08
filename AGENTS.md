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
   when `package.json` changes on `main` and the version has no tag yet.
   The `build` job builds and packs the package. The `publish` job runs in
   the `npm` environment. It publishes the packed file to npm and creates
   the tag and the GitHub release. The notes are made from merged PRs. Bump
   PRs and PRs with the label `dependencies` are left out.

If Publish fails, merge a fix if the code needs one, and run Publish by hand
on `main`. It does not publish the same version twice, and it always tags the
published commit (the `gitHead` the build job writes into the package).
Running Release again updates the open bump PR.

Publish has no npm token. Only the `publish` job can log in to npm, with npm
trusted publishing. It is set up for the file name `publish.yml` and the
environment `npm`, so do not rename either. Only `main` can deploy to the
`npm` environment, so a workflow changed on another branch can not publish.
Keep the `build` job without `id-token`, and do not install or build in the
`publish` job: code from dependencies must never run where it can log in to
npm. The `publish` job does not trust the `build` job: it reads the version
from the commit, and checks the packed file before npm reads it (name,
version, `gitHead`, no `publishConfig`, the rest of `package.json` the same
as in the commit, and a fixed list of regular files). It can not check the
code in `dist/` or the text of `README.md` and `LICENSE`, so a bad build
dependency can still change those. When `files` in `package.json` or the files `postbuild.sh` checks
change, update the list in `publish.yml` too.

All actions in the workflows are pinned to a full commit SHA, with the
version in a comment. Update the SHA and the comment together.

Release pushes with the deploy key in the secret `RELEASE_DEPLOY_KEY`, so CI
runs on the bump PR. It also needs the repo setting "Allow GitHub Actions to
create and approve pull requests".
