# How the code is organised

Node runs the TypeScript directly; there is no build step and no runtime dependency. Imports
point downwards in this list, never up.

| Folder | What it holds |
|---|---|
| `src/main.ts` | Reads the environment and starts the service. |
| `src/http/` | The interface to other programs. `server.ts` sends and receives, `app.ts` takes a request through the checks in the order of spec §4, `routes.ts` lists every endpoint with its callers, `bodies.ts`, `queries.ts` and `fields.ts` validate input. No rule of the domain is here. |
| `src/service/service.ts` | One request at a time: repeated key, decision, journal, change. Also reset, export and import. |
| `src/storage/` | `journal.ts` is the file that survives a kill, `snapshot.ts` turns the whole state into rows and back, `document.ts` seals them as the export, `stage-one.ts`, `stage-two.ts` and `stage-three.ts` read what the earlier services exported, each turning it into a document of the next stage. |
| `src/domain/` | The rules. `decide.ts` says whether a command is allowed and what it changes, `effects.ts` makes the change, `exposures.ts` opens and closes exposures and weighs them, `plan-rules.ts` checks rule 3, `requirements.ts` knows which requirements hold and what brings a package in, `moments.ts` orders requests, `history.ts` keeps what ran when, `advisories.ts` what each advisory said when, `past.ts` works out earlier exposures, `risk-sums.ts` and `day-sums.ts` add up the summaries, `upgrade-groups.ts` keeps the upgrades that share a slot together, `ledger.ts` remembers completed requests. |
| `src/planner/` | Chooses the day's upgrades. A pure function of `PlanInput` (`types.ts`); `starting.ts` is the policy of spec §14. |
| `src/versions/` | A file for each ecosystem, used by the domain and the planner. |
| `src/dashboard/` | The page for the operations team. It reads the same HTTP API as everybody else. |

## Packages and versions

A package is one text inside the program, `<ecosystem>/<name>`. Requests are put together that way
in `http/fields.ts`, and answers are taken apart in `domain/answers.ts`.

Each ecosystem turns a version into a key, a text that sorts as the version does. So two writings
of one version have equal keys, and no other code knows how an ecosystem orders its versions. The
catalog finds a release by key. Rules and the planner use versions as they were released; only a
deployment's `running` list also keeps what the scan wrote, and answers show that.

## Moments

Accepted requests are ordered by day, and those of one day by when they were accepted. This order
is a `Moment`: the day, and the place among all accepted requests (`domain/moments.ts`). A late scan
has an early day and a late place. Scans and the terms of an advisory are kept in lists in this
order, and nothing is ever taken out of them.

What was known at the end of a day `known` is everything with a place before the first request of
a later day. That place is called the `cut`, and a `View` is a day together with a cut.

## Reading the past

`domain/past.ts` works out the exposures of any view when somebody asks. The last scan of that day
before the cut says what ran, and the advisories say what they covered then. Going back through the
scans and the advisory's terms, whichever changed last, gives the day an exposure opened. Closed
exposures are therefore not stored.

The exposures that are open now are kept in step with every change (`domain/exposures.ts`), because
plans and most reads need them.

Summaries come from sums by fix-by day (`domain/risk-sums.ts`). When a day ends, its sums are kept
(`domain/day-sums.ts`). Two things can change an earlier day later: a late scan, and a flag that
says since when an advisory has been exploited. Both are kept as corrections with the place of
their request, so a view takes the corrections before its cut and no history is copied. A late scan
changes at most the last 14 days. Its correction is the difference between the deployment's
summaries of those days with and without the scan.

## State from earlier stages

Documents go from stage to stage until they are one of this stage. The services of stages 1 and 2
kept no history, so the past begins on the last day of their document, with the opening days of the
exposures that were open then. A stage-3 document brings its history. In all cases no scan may be
dated before the last day of the document, and `known` starts there. Answers given by the stage-1
service are marked, and are repeated without ecosystems, as they were.

## The life of a change

1. `app.ts` checks token, caller, path and body, and reads the body into a `Command`.
2. `Service.submit` gives the first answer again if the key is known.
3. `decide` returns an `Effect`, or throws a `Refusal`. Nothing has changed yet.
4. The effect or the refusal is written to the journal as one line.
5. `applyEffect` changes the state in memory and gives the answer, which is kept for retries.

Steps 2 to 5 run without giving way to another request, so requests cannot interleave. An effect
holds everything that was decided (a plan's upgrades, for example), so a restart applies the
same lines again and needs neither the planner nor the checks.

Step 5 must not fail, and only a defect can make it fail. If it does, the request gets a 500, its
line is taken out of the journal, and the state is read from the journal again: the request counts
as never made. If the process ends in between, the next start drops that last line, with a message
in the log. Nobody got an answer to it. Any other line that cannot be applied was answered, so the
service then refuses to start and leaves the journal as it is.

The journal's first line is a complete state document, the same as an export. A reset or an
import writes a new file with only that line and renames it into place.

The write reaches the operating system before the answer is sent, so it survives the end of the
process. It is not forced to the disk for each request: a power failure of the host can lose the
last moments.

## The planner's boundary

`domain/planning.ts` calls the planner, checks rule 3 and the slots on what comes back, and uses the
starting policy if the planner throws or breaks the rule. Rule 4 needs a search for sets of upgrades,
so it is not checked again here: the planner answers for it, and its tests prove it.

The planner gets `state`, an object that is replaced whenever a release, advisory, flag, scan or
change is accepted. It may keep work for as long as `state` is the same object.

Requests are handled one after another, so when many come in together the last one waits for all
the others, and it must still be answered within a second. `http/queue.ts` puts requests in a line
and knows when none is waiting. `domain/planning-budget.ts` counts the time spent in the planner
since then. Above 100 ms, plans come from the quick planner until the line is empty, and the log
says so. A client that sends one request at a time normally does not use up this budget, because the
line is empty between its requests. If it sends a plan right after another on a slow machine, the
line may not count as empty yet, and the second plan can be a quick one.

One full plan may take 400 ms. The planner gets a question to ask, `expired`, and gives up once the
answer is yes. It asks every few milliseconds. The day's plan then comes from the quick planner,
which has no time limit but a limit on its steps, and the log says after how long. The planner
itself knows no clock. A plan is stored as it was made, so retries, a restart and an import give
the same plan again, whichever planner made it.

Before the port opens, `service/warm-up.ts` plans for a made-up fleet for 1.5 seconds, so that
the first real burst does not meet code that has never run. That fleet has no journal and is
dropped afterwards.
