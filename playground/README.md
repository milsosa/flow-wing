# Playground

Runs the same two flows on platforms that carry on after a crash, and checks that they do. It isn't part of the npm package.

```sh
pnpm install          # at the top of the repository. It also builds the library, which the playground uses
cd playground
pnpm install          # its own packages, which the library doesn't need
pnpm test:sqlite      # or dbos, inngest, restate, cloudflare, aws
pnpm test             # all of them, which takes several minutes
```

DBOS needs Postgres. It is expected at `postgresql://postgres:postgres@127.0.0.1:5432/postgres`, or at `POSTGRES_URL`:

```sh
docker run --rm -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:16
```

The others bring what they need with `pnpm install`. After a change of the library, run `pnpm build:library`. `SHOW_LOGS=1`
shows what the platform and the app write.

## What is tested

The flows are in `shared/flows.ts`, and the tests in `shared/tests.ts`. The services that a flow calls live in the process of the tests.
They kill the app in the middle of a call, and it starts again.

- **Crashes:** before and after every step and every undo, with one step after the other and with two flows at once.
- **A failed step that would work after the crash:** the run has to stay failed, because other steps were undone.
- **Changed code:** six changes while a run is open.
- **Two at once:** a run that is started twice, and two apps that find the same open run.
- **Cancelling:** while the app is down, and with the platform's own way.

A platform lists its known limits in its test file. When one of them changes, its test fails.

## How real it is

| Platform   | What runs                                        | The crash                   |
| ---------- | ------------------------------------------------ | --------------------------- |
| SQLite     | the store in `platforms/sqlite`                  | the process is killed       |
| DBOS       | DBOS with a real Postgres                        | the process is killed       |
| Inngest    | its dev server                                   | the process is killed       |
| Restate    | its server                                       | the process is killed       |
| Cloudflare | its local runtime, which has to be woken up      | the process is killed       |
| AWS        | its local simulator, in the process of the tests | imitated, nothing is killed |

Cloudflare and AWS have not been tried with a real account.

## What they found

- **Two flows at once** only carry on after a crash where the order of the steps doesn't count. DBOS and AWS stop such a run. Restate
  needs a journal that waits for several steps at once (`platforms/restate/journal.ts`).
- **Changed code:** Cloudflare and Inngest find a step by its name only. If you rename a done step while a run is open, it runs again.
  DBOS, Restate and AWS notice it. A journal of your own that compares the names at each position misses some changes, because an
  undo takes a position too. So let open runs end before you change their flow.
- **A cancel that comes while the app is down** undoes nothing: the run stops before it knows again what it has done.
- **The platform's own cancel** undoes nothing either, except on Restate. So cancel with the signal.
