---
status: approved 2027-01-02
---

# Visualizer package with themes

## Goal

Developers give the visualizer a TypeScript file and get a picture of each flow in it, in the look of their own app or docs. They can also play a recorded run on top. The package is `@flow-wing/visualizer`, in `packages/visualizer` of this repository. It is part of issue 25.

## What it looks like to use

```ts
import { readFlows } from '@flow-wing/visualizer/read'; // needs TypeScript, runs in Node.js
import { drawFlow } from '@flow-wing/visualizer'; // needs nothing, also runs in a browser

const [checkout] = readFlows(['src/checkout.ts']);
const svg = drawFlow(checkout, { theme: { border: '#0f766e', corner: 0 } });
```

The same as a command: `npx @flow-wing/visualizer src/checkout.ts --theme ./theme.js`

## Words

- **Picture:** the plain data that describes a flow: its steps, choices, loops, what runs together, inner flows, undos and gaps. Reading makes it, and drawing takes it. It can be saved as JSON.
- **Gap:** a marked place in the picture where the code alone doesn't tell which step runs.
- **Run:** the events that flow-wing's hooks report while a flow runs, in their order.
- **Box:** one step, one closed inner flow, or one closed rest of a long flow.

## Decisions

Milton approved all of these on 2 January 2027.

- **Three separate parts:** reading the code, drawing, and the state of a run. They share only the picture. Reason: a website loads the drawing without the TypeScript compiler.
- **Written anew.** `website/tools/pictures/read.ts` and `website/src/browser/draw.js` show the behavior that we want, not the structure. The package has small functions with one job each, strict types, and a test for each rule. Don't copy those files and then tidy them up.
- **Our own drawing code.** Stately's free library draws nothing, and its editor gets the flows sent to it. Mermaid can't play a run, so it is only an export.
- **A theme is plain data.** It sets colors, a font with the width of its letters, the corners of boxes, the weight of lines, and icons. What a theme leaves out comes from the default. Reason: it is typed, can be shared as a file, and needs no plugin system.
- **A theme can't replace drawing code.** Functions that draw boxes would break with each change of the layout.
- **Runs stay readable in every theme.** A failed step has a thick border and an undone step a dashed one, and both say so in words.
- **A theme can bring its own icons, one for each state of a step:** running, done, failed, undone, stopped, not needed, saved and cut off. An icon is the path of an SVG shape, not markup. It sits on the corner of the box, and the word stays in the box. The default theme has no icons.
- **Light and dark are one theme.** Each color has one value, or one for light and one for dark.
- **The default looks as the website does today.** The package also brings the themes Fine and Paper.
- **The package stays private until it can draw** (`"private": true` in its `package.json`). Reason: `scripts/release.sh` publishes every package that isn't private, and slice 1 alone isn't what the package promises.
- **TypeScript is a peer dependency,** so that the reader understands the code as the project's own compiler does.

## Rules

| Rule | Test that proves it | Slice |
| --- | --- | --- |
| Every recorded run is a way through the picture | The runs in `website/src/data/examples.json`, and those of the order example's failure tests in `examples/test/orders` | 1 |
| A step that can't be found in the code shows as a gap | A file with a step that is picked while running | 1 |
| Steps are followed through variables, lists, helpers and other files | `test/flows/variables/tricky.ts` | 1 |
| A flow split across files is one picture, and each step has the file and the place where it is called | `test/flows/shop/order.ts`: 8 flows in 7 files, 29 steps that aren't flows, 7 undos, no gap. And two steps at the same place in two files | 1 |
| Steps that start together and are awaited later are in the picture once, as running together | `test/flows/together.ts`: two steps in the first three flows. In the last one, the loop says that its items run at once | 1 |
| A flow used in several places is read in full once. The other places refer to it | 19 flows, where each calls the next one twice, give 19 flows and not 786,430 boxes | 1 |
| A flow that calls itself, or two that call each other, end in a reference to the flow | One file with both | 1 |
| An undo made with `named` is in the picture | A flow with a named undo and its run | 1 |
| A file without flows, or one that is missing, gets a clear message and a failed exit code | Run the command with both | 1 |
| A name can't break the Mermaid text | Names with quotes, brackets, `<img src=x onerror=…>`, a line break, emoji, and an empty name. Mermaid's own parser accepts the text, and shows each name | 1 |
| A theme with only one color works | Draw with it, and compare the rest with the default | 2 |
| A wrong name in a theme is a mistake | A type error, and a clear message from the command | 2 |
| A value in a theme can't add markup to the SVG | A color that holds a tag comes out as text or is refused | 2 |
| The default theme draws the same as the live website | Compare shapes, text and styles of each recorded run with the live site, on a phone and a computer, in light and dark | 2 and 3 |
| Text fits its box in every theme that we ship, in any script | Measure in a browser, in light and dark: Japanese, Arabic, capitals, emoji, a very long name, and one with markup | 2 |
| Text in our themes has a contrast of at least 4.5 to 1 | Calculate it for each pair of colors | 2 |
| Two pictures on a page don't affect each other or the page | A page with two themes and its own class names | 2 |
| A picture starts with 200 boxes at most. The rest is one box with its number of steps, which can be opened | 1,000 steps in a row, 150 flows inside each other, and a choice with 100 ways | 2 |
| If a theme has icons, those that it leaves out come from our set | Draw a run with a theme that has only one icon | 3 |
| An icon that isn't a path is refused | Themes with a tag, a link and an empty text as icon | 3 |
| An icon never covers text or leaves its box | Measure a theme with an icon that is too large, in each state | 3 |
| The height stays the same while a run plays | Compare the height at each event | 3 |
| A run is always shown. A step without a place is named below the picture, and the rest is drawn | The same step called twice behind a lock, a flow that calls itself, an empty name, and a name such as `[0]` | 3 |
| A long run opens within a second | A run of 1,000 steps, and one over a list of 20,000 items. Twice the events take about twice the time | 3 |
| A step that a plugin answered itself shows as skipped, not as never reached | A cache in front of a step, with a later step that runs | 3 |
| Each run has its own picture, also if several run at once or share an id | Three runs at once and the same id twice, all with one hook | 3 |
| A thrown value that isn't an error still says something | Throw null, a symbol, an empty error and `{ code: 500 }` | 3 |
| An odd end is shown as it happened | Cancelled, hanging, timed out, an undo that fails, and a crash after each event | 3 |

## Out of scope

- Editing a flow in the picture
- Themes that change the shape of boxes or the layout
- Icons for single steps, such as a card for a payment
- A list or a shop of themes
- Watching a live run from a running app
- Several runs on top of each other in one picture

## Slices

Each one is a pull request.

| | What works after it | Left out | Done when |
| --- | --- | --- | --- |
| 1 | The command reads a file and prints Mermaid text, which GitHub shows as a picture | SVG, themes, icons, runs | The rules of slice 1 pass |
| 2 | The command makes an SVG, with a default theme and your own | Runs and their icons | The rules of slice 2 pass, and Milton likes the pictures |
| 3 | A hook records a run, and the picture shows it, with icons if the theme has them, also after a crash | Play buttons | The rules of slice 3 pass |
| 4 | The website uses the package, and its own copies of the reader and the drawing are gone | New features on the website | The website looks the same, Milton has seen before and after screenshots, and its checks pass |

Slice 1 comes first because reading ordinary code is the riskiest part. Slices 1 to 3 change nothing on the website. Slice 4 is optional.

### Slice 1 in detail

- `node packages/visualizer/dist/cli.js <file…>` prints one Mermaid flowchart for each flow that the files export, each under the name of its flow. The package has it as its command, `bin`.
- Inner flows are Mermaid subgraphs. A choice, a loop, an undo and a gap each look different and say in words what they are.
- `readFlows(files)` finds the nearest `tsconfig.json` by itself. Nothing from the files runs.
- Set the package up as `packages/cloudflare` is: build, `exports`, `test:package`, README, and its entry in the root `package.json`, `tsconfig.json` and `vitest.config.js`.
- CI refuses functions above a complexity score of 8 (`pnpm check:complexity`) and repeated code (`pnpm check:repeats`).

## How we'll know

- **Now:** the website has its own copy of the reader (974 lines) and the drawing (611 lines). With slice 4 it has none.
- **Afterwards:** whether somebody uses it outside our website. If nobody does, it stays an internal tool and isn't promoted.

## Sources

- A trial with five themes, and a stress test of it with large and odd flows, on 2 January 2027
- This repository on the same day
- **Not checked:** how well it works on large code bases outside this repository

## Open questions

- **Whether the website's red gets a little darker** (Milton, blocks slice 2). Red text on the lilac background has a contrast of 4.48 to 1. Recommended: `#d32020` instead of `#dc2626`, on the website and in the default theme.
