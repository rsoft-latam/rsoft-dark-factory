# How the code is organised

Node runs the TypeScript directly; there is no build step and no runtime dependency. Imports
point downwards in this list, never up.

| Folder | What it holds |
|---|---|
| `src/main.ts` | Reads the environment and starts the service. |
| `src/http/` | The interface to other programs. `server.ts` sends and receives, `app.ts` takes a request through the checks in the order of spec §4, `routes.ts` lists every endpoint with its callers, `bodies.ts`, `queries.ts` and `fields.ts` validate input. No rule of the domain is here. |
| `src/service/service.ts` | One request at a time: repeated key, decision, journal, change. Also reset, export and import. |
| `src/storage/` | `journal.ts` is the file that survives a kill, `snapshot.ts` turns the whole state into text and back, `document.ts` seals that text as the export. |
| `src/domain/` | The rules. `decide.ts` says whether a command is allowed and what it changes, `effects.ts` makes the change, `exposures.ts` opens and closes exposures and weighs them, `plan-rules.ts` checks rules 3 and 4, `ledger.ts` remembers completed requests. |
| `src/planner/` | Chooses the day's upgrades. A pure function of `PlanInput` (`types.ts`); `starting.ts` is the policy of spec §14. |
| `src/version.ts` | Versions and ranges, used by the domain and the planner. |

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

`domain/planning.ts` calls the planner, checks what comes back, and uses the starting policy if
the planner throws or breaks a rule. A planner cannot make the service answer with a bad plan.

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
