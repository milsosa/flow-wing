# The flow-wing website

Made with [Astro](https://astro.build). The guides come from `docs/` and the README of the repository, and the examples from
`examples/`, so a change there changes the website too.

It has packages of its own, so that the library doesn't need them. Run `pnpm install` at the top of the repository first, which
also builds the library, and then in this folder:

```sh
pnpm install
pnpm dev             # while you work on it
pnpm build           # into dist/
pnpm check           # opens every page of dist/ in Chrome, and fails on errors, dead links and accessibility problems
pnpm check:recipes   # runs the code of guides/
pnpm prettier --write .
```

Some data is made by scripts and kept in the repository:

```sh
pnpm examples        # after a change of a script in examples/: runs and records every case
pnpm flows           # after a change in demo-code/: reads its flows again
pnpm record:ordinary # the three flows of "The rest is ordinary JavaScript"
pnpm record:photos   # the requests of the photo upload
pnpm record:crash    # kills the shop of "After a crash" in the middle of an order
```

## Publishing

`.github/workflows/website.yml` builds and checks the website in every pull request, and publishes `main` to GitHub Pages. This needs
Settings > Pages > Source: "GitHub Actions". If the address changes, change `SITE` in `src/code/addresses.js`. It is only used for the
picture that appears when somebody shares a link.

## Where things are

- `src/pages/` has the pages. `example-[name].astro` makes one for each example script, so a new example only needs a script.
  `[picture].svg.js` takes the pictures from `docs/pictures` of the repository.
- `src/code/guides.js` has the order of the guides. A new guide is one line there. An anchor that doesn't exist stops the build.
  The guides say themselves where the website differs: `<!-- website: crash.md -->for GitHub<!-- /website -->` shows `guides/crash.md`
  instead of what is between the two, and `> [!WARNING]`, `> [!NOTE]` and `> [!TIP]` are callouts. In `guides/`, `[[demo crash]]` is the place of a demo.
- The home page takes its main sentences from "The vision" in the README of the repository (`src/code/vision.js`).
- `guides/` has the texts that the repository doesn't have yet, and the tests of their code.
- The search looks through `search-index.js`, which is made with the pages and loaded when somebody searches.
- `src/components/` has the parts of the pages. `Demo.astro` is the box that every demo uses: a change there reaches all of them.
- `src/code/` works while the site is built: it reads the examples, turns Markdown into pages, and colors, folds and compares code.
- `src/browser/` works on the page: the player, the timeline, the diagram, and the demos that run there.
- Any box with `data-full` gets a button that lets it fill the page (`src/browser/full-screen.js`).
- `src/data/` has the recorded runs.
- `demo-code/` is the code of the site's own demos. The services in `trip/` are also the ones that run in the browser.
- `as-function.js` lets the page run the files that it shows: `?as-function` makes a function of a file, which gets what the file imports.
  `src/browser/demos/` uses it, and `src/browser/trip/` has the rest of the home demo: noting the calls, the cases, and the texts.
- `demo-clock.js` gives the library and the services the exact time of `src/browser/clock.js`, so a slow computer shows the same run.
- `tools/` reads and records flows. Reading and drawing them (`tools/pictures/read.ts`, `src/browser/draw.js`, `flow-view.js`) is to become a
  package of its own later.

## What a script needs to become an example

An opening comment (title, empty line, text), `export const cases = { 'What happens': () => … }` where each case runs one flow and
returns how it ended, services that take time, and `if (import.meta.main)` around the part that runs all cases. An example with several
files is a folder with a `demo.ts`, and its README is shown on its page.
