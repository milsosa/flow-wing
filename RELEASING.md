# Releasing

All packages have the same version.

1. Raise it in a pull request:
   - `pnpm --recursive version patch --no-git-tag-version` when apps don't have to change, such as from 0.1.0 to 0.1.1
   - `pnpm --recursive version minor --no-git-tag-version` when the API changes, such as from 0.1.0 to 0.2.0
2. Merge it.
3. Run the "Publish to npm" workflow on `main`. It tests the packages, adds the Git tag and publishes them.

**If the workflow fails,** choose "Re-run failed jobs" on that run. It uses the same commit, and skips packages that are already on
npm. If the code needs a fix and the version already has its Git tag, raise the version again.

**To publish by hand,** such as the first version of a new package, run this on an up-to-date `main`:

```bash
npm login
pnpm install
scripts/release.sh
```

**npm has to trust the workflow,** once for each package. It forgets this if the workflow publishes nothing within 2 days, so do it
just before a release:

```bash
npx npm@latest trust github @flow-wing/core --file publish.yml --repo milsosa/flow-wing --allow-publish
```

**Before 1.0.0,** rename the Git tags `v1.0.0` to `v2.0.0`, which belong to the old package, to `flow-wing@1.0.0` and so on. Point the
GitHub releases to the new tags before you delete the old ones.
