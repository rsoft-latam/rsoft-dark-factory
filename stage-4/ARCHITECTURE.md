# How the code is organised

Node runs the TypeScript directly; there is no build step and no runtime dependency. Imports
point downwards in this list, never up.

| Folder | What it holds |
|---|---|
| `src/main.ts` | Reads the environment and starts the service. |
| `src/http/` | The interface to other programs. `server.ts` sends and receives, `app.ts` takes a request through the checks in the order of spec §4, `routes.ts` lists every endpoint with its callers, `bodies.ts`, `queries.ts` and `fields.ts` validate input. No rule of the domain is here. |
| `src/service/service.ts` | One request at a time: repeated key, decision, journal, change. Also reset, export and import. |
| `src/storage/` | `journal.ts` is the file that survives a kill, `snapshot.ts` turns the whole state into rows and back, `document.ts` seals them as the export, `stage-one.ts` and `stage-two.ts` read what the earlier services exported. |
| `src/domain/` | The rules. `decide.ts` says whether a command is allowed and what it changes, `effects.ts` makes the change, `exposures.ts` opens and closes exposures and weighs them, `plan-rules.ts` checks rule 3, `requirements.ts` knows which requirements hold and what brings a package in, `history.ts` shows earlier days, `risk-sums.ts` adds up the summary, `upgrade-groups.ts` keeps the upgrades that share a slot together, `ledger.ts` remembers completed requests. |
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

## Reading the past

`domain/history.ts` keeps a record of each deployment for every scan and change. Those are the
same objects the answers for retries refer to, so they cost little. An exposure of an earlier day
is worked out when somebody asks: the record of that day says what ran, the advisories say what
was affected, and walking back through the versions gives the day it opened. Closed exposures are
therefore not stored.

The summary comes from sums by fix-by day (`domain/risk-sums.ts`), which change with every exposure
that opens or closes. When a day ends, its sums are noted. They also give the summary of later days
on which nothing happened.

## State from earlier stages

A document of stage 1 is turned into one of stage 2, and one of stage 2 into the rows of this
stage. Those services kept no history, so the past begins on the last day of the document, with
the opening days of the exposures that were open then. Answers given by the stage-1 service are
marked, and are repeated without ecosystems, as they were.

## The life of a change

1. `app.ts` checks token, caller, path and body, and reads the body into a `Command`.
2. `Service.submit` gives the first answer again if the key is known.
3. `decide` returns an `Effect`, or throws a `Refusal`. Nothing has changed yet.
4. The effect or the refusal is written to the journal as one line.
5. `applyEffect` changes the state in memory and gives the answer, which is kept for retries.

Steps 2 to 5 run without giving way to another request, so requests cannot interleave. An effect
holds everything that was decided (a plan's upgrades, for example), so a restart applies the
same lines again and needs neither the planner nor the checks.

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
says so. A client that sends one request at a time always gets the full planner, however slow the
machine is.

Before the port opens, `service/warm-up.ts` plans for a made-up fleet for 1.5 seconds, so that
the first real burst does not meet code that has never run. That fleet has no journal and is
dropped afterwards.
