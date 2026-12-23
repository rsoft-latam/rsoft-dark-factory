# RSoft Factory on Band — how this factory works

RSoft Factory is a five-seat software factory that runs in one Band Desktop room. It takes
a staged specification and returns one complete, containerised service per stage, with no
human input after the dispatch. The mandates in `mandates/` name no problem: point the
same five seats at another staged specification and they work unchanged.

It is the Band Desktop form of a factory we already run for our own products (intent →
plan → build → check → independent review → gate). The rule we carried over is the one that
has cost us most when ignored: **evidence is read from what was run, never from what a
seat says it did.**

## 1. Seats

| Seat | Harness · model · effort | Owns | Never does |
|---|---|---|---|
| `lead` | Claude Code · `claude-opus-5-5` · high | Splits the active stage into work items, assigns them, freezes each stage, writes the final report | Writes or reviews product code |
| `builder` | Claude Code · `claude-opus-5-5` · high | The service, persistence, container, run instructions and the structure of the code | Accepts its own work; edits the decision module or the interface once handed over |
| `optimizer` | Claude Code · `claude-opus-5-5` · high | The measurable objective of the product and the decision module behind a small boundary | Edits the rest of the service; tunes to known cases |
| `designer` | Claude Code · `claude-opus-5-5` · high | The interface for people behind a boundary the builder provides: what it shows, how it looks, every state and screen size | Edits the service; drops what the specification requires of the interface |
| `reviewer` | Claude Code · `claude-opus-5-5` · high | The PASS / REJECT verdict, from evidence it produced itself | Edits product code |

Each mandate has the same four sections: *Owns*, *Picks up work*, *Passes work on*,
*Says no when*.

### Why these five

- **A lead that cannot code.** A coordinator that also builds ends up doing most of the
  work and the room shows one seat. Ours only plans, routes and closes.
- **Builder and optimizer are separate.** Correctness against the specification and doing
  well on a measured objective pull in different directions and need different habits
  (read every clause vs. measure before and after). Splitting them behind a module
  boundary lets both work at the same time inside a stage.
- **A designer that owns the interface.** With four seats the builder made the
  interface as one task among many, nobody judged how it looked, and it came out working
  and plain. The designer writes a small visual system first, builds every screen from
  it, and looks at its own work in a browser at two sizes before handing over.
- **A reviewer that never touches the code.** The moment a reviewer fixes what it finds,
  nobody is checking the fix. Ours rejects with a failing clause and a reproduction and
  re-verifies the new revision from a clean build.

## 2. Stand it up

Requirements: Band Desktop 0.6.3 or newer (`band doctor` clean), Claude Code signed in,
Git, Docker, Python 3.12+ for the event harness.

```sh
W="/absolute/path/to/workspace"          # holds the challenge package and band-work/
M="/absolute/path/to/this-repo/mandates"

for seat in lead builder optimizer designer reviewer; do
  band agent create \
    --name "$seat" --handle "$seat" --session "df-$seat" \
    --cwd "$W" \
    --transport claude-code-cli \
    --runtime-model claude-opus-5-5 --runtime-effort high \
    --runtime-auth subscription \
    --claude-context-mode local_config \
    --claude-permission-mode auto \
    --claude-strict-mcp-config \
    --claude-disallowed-tool Skill \
    --git-author-name "$seat" --git-author-email "$seat@factory.local" \
    --instructions-file "$M/$seat.md"
done

ROOM=$(band chat new --as <you>/lead --with <you>/builder --with <you>/optimizer \
        --with <you>/designer --with <you>/reviewer)
band chat add --as <you>/lead "$ROOM" <you>
git -C "$W/band-work/result" init -b main      # empty; the band writes everything in it
```

Then post the dispatch once, mentioning `lead`. The dispatch names the task, the paths and
where each stage's specification lives. Nothing else is sent to the room.

What each flag is for:

- `--instructions-file` links the mandate as the seat's standing instructions, so the
  file in `mandates/` is exactly what the seat runs on.
- `--git-author-name` gives every seat its own commit identity. Do not set a repo-local
  `user.name` in the result repository: it would hide who wrote what.
  In the submitted run the commits carry `<seat>@band.local`, not the address in the
  command above: in its first handoff the lead told every seat to commit with
  `git -c user.name="<seat>" -c user.email="<seat>@band.local"`. The author names are
  the seats' either way.
- `--claude-strict-mcp-config` and `--claude-disallowed-tool Skill` keep the operator's
  personal MCP servers and skills out of the seats. `local_config` is needed to use a
  Claude subscription, and without these two flags it also brings in everything the
  operator has installed. With them a seat has the stock Claude Code tools plus Band's.
  There is no global `CLAUDE.md` on the machine that ran this factory.
- `--claude-permission-mode auto` lets seats act without asking while a safety classifier
  still stops destructive actions. We chose it over skipping permissions entirely because
  the factory ran on a developer machine, not in a sandbox.

Three things to know before a run that counts:

- **Old rooms wake up.** A seat keeps one session per room. Before restarting seats for a
  new room, detach their sessions in older rooms
  (`band detach --as <you>/<seat> --host-session default-<old room id>`), or a seat may
  resume old work there.
- **Check the room is empty before retrying a dispatch.** Sending right after adding
  members can fail with "Room membership is changing". Nothing is posted when it does.
- **`curl` may be blocked for the seats** by the operator's own Claude Code settings. Ours
  were, so the seats used other clients and said so in their verdicts.

One thing that does **not** work: denying the question tool (`AskUserQuestion`) at the
runtime level. Band needs it as a control tool and refuses to start the seat. "Never ask
the human" is therefore enforced by the mandates, and the room log is the check.

## 3. Design choices and what they cost

| Choice | Reason | Cost |
|---|---|---|
| Every handoff carries the whole task and specification | A seat woken by a mention knows only what that message says | Long messages; the lead spends tokens repeating the specification |
| One stage at a time, frozen before the next opens | Requirements arrive in order on real work; a stage designed around a later one is not that stage | No look-ahead: some early design is redone later |
| Reviewer prepares its own checks while the others build | Supplied checks cover a small part of a specification | Reviewer time is spent before there is anything to review |
| One heavy check at a time | Parallel container builds distort timings on one machine | Seats sometimes wait |
| Small commits, never rewritten | The history is the evidence of who did what | A noisier log |
| A fifth seat for the interface | With four, the interface was whatever the builder had time for | One more seat to coordinate; in a stage without an interface the lead has to find it other useful work |
| Limits of time and concurrency measured from the first stage, each request on its own new connection | In the first full run a burst of requests was first measured in stage 3, after stages 1 and 2 were frozen and could not be fixed | The first stage takes almost twice as long |
| The same model on all five seats | One subscription, one set of limits to plan around | Review is less independent than with a different model; the reviewer's own checks and clean-build runs are what compensate |
| The lead decides a rejection once, after hearing each owner | In a rehearsal the lead changed its decision three times in a minute and two seats fixed the same defect | One more round of short messages before any fix starts |
| Measure at the largest sizes the specification permits, with a wide margin under any time limit | Small random cases hid a search that never finished at full volume | Longer measurements; some speed is bought with a simpler fallback |
| Reviewer runs the supplied checks first and works to a time budget | Its own suites grew until a review took over forty minutes | A budget can end a review before every check has run; the verdict then lists what was not checked |

## 4. How the factory catches bad work

1. **Builder re-reads the specification before handing over** and lists what the supplied
   checks never asked for. It measures at the largest sizes the specification permits.
2. **Optimizer measures on fresh cases** it did not tune on, and reports before / after.
3. **Lead checks a handover is complete** before it reaches the reviewer.
4. **Reviewer runs everything itself** on the committed revision: supplied checks first,
   then a clean container build from the run instructions, no outbound network, its own
   adversarial checks, an abrupt stop and restart, concurrency and response-time limits,
   and the interface in a real browser at a wide and a narrow viewport, walked end to end
   from a script and judged from screenshots.
5. **A REJECT goes back through the room** with the failing clause and a reproduction;
   the fix is a new commit; the reviewer re-verifies from a clean build.
6. **The lead closes a stage only on a written PASS** naming the revision.
7. **If the band cannot proceed**, the lead records the blocker and the evidence as the
   stage outcome instead of asking the operator.

### What it caught in rehearsal

These are from a practice run on this track, not from the submitted run. They are here
because they show the mechanism working; the room and repository of that run are not
part of this submission.

- **A defect the supplied checks could not see.** Stage 1 passed the event harness in
  host and in isolated mode. The reviewer still rejected it: fifty plan requests in
  flight at once went over the one-second limit, and the specification makes no
  exception for plans. The lead accepted the rejection by quoting the clause. The builder
  fixed it in one commit; the reviewer re-verified on fresh containers at 2 CPUs and
  passed it with the slowest request at 600 ms on a fleet with 54,000 open exposures.
  Rejection to pass: eleven minutes.
- **A rule about repeated requests.** Stage 2 was rejected for one defect: an exact
  repeat of a request was judged again instead of getting its first answer. One commit
  fixed it. The reviewer had finished all its checks before rejecting, so one fix
  answered everything.
- **A search that never finished.** In stage 3 the builder ran the optimizer's module
  at full volume and stopped a single call after more than five minutes. The optimizer's
  own tests compared against brute force on small cases and had passed 40,000 of them.
  The optimizer bounded every search by a count of steps; the service completes any plan
  the bounded search leaves short.
- **A seat reporting its own mistake.** The builder ran eight comparison jobs outside
  the heavy-check slot while the reviewer was timing a container, then told the reviewer
  which of its timings not to count.

### What it caught in the submitted run

All of this is in `room.json`; times are UTC on 20 December 2026.

- **A burst the shipped checks never send (stage 1, 14:43).** The reviewer put 50 plan
  requests in flight on new connections at the largest fleet the specification permits:
  21,991 ms against a limit of one second. The harness passed at that revision. The
  builder added a request queue with a planning-time budget, the optimizer a quick
  planner for requests that wait, and the designer a contract test for 50 plans in
  flight. At the stage 1 verdict the slowest answer with 50 in flight was 281 ms.
- **A seat reporting a defect in its own work (stage 1, 14:51).** The optimizer wrote "I
  found a defect in my module at 6ab095c, so please don't freeze it yet": a burst that
  mixes plans with scans. The reviewer confirmed it a minute later and the optimizer
  fixed it in `8c1418d`.
- **A flaw in the interface (stage 2, 15:24).** While a list was loading, an empty blue
  button with no text stood under a table that had only its header, reachable with Tab
  and with no name for a screen reader. The reviewer posted the screenshot paths; the
  designer removed it for the loading and the failed state.
- **A formal REJECT (stage 3, 16:46) at `5554c77`.** One clause: rule 4 was broken when
  one slot was left, because a loop stopped one step early and skipped sets that cost one
  slot or none. The same verdict asked for plans to be equal after an export and import
  (3 of 139 differed). Fixed by the optimizer; PASS on `45fb1bf` at 17:00, fourteen
  minutes later.
- **A plan five times slower after a burst (stage 4, 18:15).** Posted as an early finding,
  not a verdict. The lead accepted it ("a burst that leaves the next plan five times
  slower eats the margin we just built"). After the repair the plan that follows a burst
  took 160 to 228 ms, against 445 to 640 before.
- **A service that could not start again (stage 4).** One valid request after taking over
  an older service could keep the service from ever starting again. A failed request is
  now undone completely.
- **Measurements withdrawn by their author.** The reviewer told the optimizer which of its
  timings not to trust because two containers had been running at once, and the builder
  said when a speed was "not measured" because another seat held the machine.

## 5. What we tried that failed

- **Blocking the question tool.** First rehearsal: the lead received the dispatch and
  never woke. Cause: we had denied `AskUserQuestion`; Band refuses to start a Claude Code
  seat without it. Removed the deny and restarted the seats; the queued dispatch was
  picked up without being resent.
- **Platform outage mid-run.** The same rehearsal stalled about two minutes after it
  started working: Band's API returned 500/502/503 for about forty minutes and all four
  seats sat reconnecting. After the platform came back and the seats were restarted they
  stayed idle with their messages queued; it took a message from the operator to get
  them moving. Lesson for a submitted run: if the platform drops, do not nudge the room —
  archive it and start again in a fresh room and a fresh repository.
- **One seat typing everything.** That first rehearsal finished all four practice stages,
  and every one of its nine commits was the builder's. The optimizer found a fix and
  handed it to the builder to type in. We changed three mandates: the optimizer writes
  and commits the decision module itself, the builder commits the boundary and baseline
  early, and the lead gives each building seat work it authors. In the next rehearsal
  the optimizer had its first commit three minutes in and a quarter of the commits
  overall.
- **A lead that decided too fast.** After the first rejection the lead sent three
  decisions in one minute, and later the builder and the optimizer each fixed the same
  defect; one patch was thrown away. The lead's mandate now asks each owner for a
  proposal first and decides once, naming who fixes and who waits.
- **Time limits measured on a busy machine.** Four seats, container builds and load runs
  shared one laptop. A one-second limit could not be told apart from noise, and stage 3
  spent about two hours on it without closing. The mandates now keep every heavy job
  inside one slot, discard timings taken under load, and ask for a wide margin under any
  limit instead of a design at its edge.
- **Reviews without a clock.** The reviewer's own suites grew with each stage until a
  review ran past forty minutes. It now runs the supplied checks first, orders its own by
  risk and works to a budget the lead sets.
- **The laptop ran out of battery.** The second rehearsal stopped for seven hours in the
  middle of stage 3. When power came back the seats reconnected and carried on without
  any message from the operator. A submitted run starts on mains power with sleep
  disabled and nothing else running.
- **A first full run we did not submit.** The night before, four seats (no designer)
  built all four stages in 3 h 27 min with one human message. We kept it as a fallback
  and ran again, because it had three faults the mandates could address: fifty plan
  requests at once took 3 to 5 s in stages 1 and 2 and this was found only after they
  were frozen; the interface worked but nobody had designed it; and only two seats wrote
  code (31 and 18 commits). The five mandates in this repository are the answer to those
  three. That run's room and repository are not part of this submission.
- **Old rooms waking up.** Both times the seats were restarted for a new room, a seat
  woke in an older room as well. In the submitted run it was the builder, in a rehearsal
  room, twice. The operator detached that session with the Band CLI; the builder wrote
  nothing there. Now part of the setup notes in section 2.
- **Old session logs were still on the machine.** Before the submitted run the operator
  emptied the workspace and checked that the seats' memory folder was empty, but the
  Claude Code session logs of the rehearsals and of the first full run were left on disk.
  The organizers have since said such logs count as carried-over memory. `room.json`
  shows what the seats did with them: no tool call of the run opens a session log of an
  earlier run, the archive of earlier runs, or the folder the mandates are kept in. The
  only files under the Claude Code folder that seats read are saved outputs of their own
  five sessions. The memory folder was empty when the designer listed it at 17:30; it
  then saved one note of its own. A cleaner setup deletes old session logs first.
- **A dispatch that did not send.** The first attempt to post the dispatch failed with
  "Room membership is changing". The operator checked that the room held no message and
  sent it again. The room has one human message.
- **Budgets were optimistic.** Stage 3 took 72 minutes against 60, stage 4 took 104
  against 75. Stages 1 and 2 came in under budget.
- **A seat with nothing to do.** Stage 1 has no interface. The mandate tells the designer
  to stand by in such a stage; the lead instead gave it the run guide and a contract
  test suite, which it kept writing in every stage. It was useful work (171 contract
  tests by stage 4), but it is the lead's reading of the mandate, not what we wrote.

## 6. Measured time and cost

### Rehearsals and the first full run (not the submitted run)

| Run | Outcome | Time | Commits |
|---|---|---|---|
| Practice track, four small stages | 4 of 4 stages; the operator re-ran the harness on all four folders in isolated mode and each claimed its stage | 1 h 40 min, about 40 of them lost to the platform outage | 9, all the builder's |
| This track, first rehearsal | Stage 1 and stage 2 closed, each after one rejection; stage 3 handed over but stopped by the operator before a verdict; stage 4 not started | Stage 1: 43 min. Stage 2: 53 min. Stage 3: about 2 h, not closed | 44: builder 33, optimizer 11 |

A third run, the first full one, is described in section 5: four seats, 4 of 4 stages,
3 h 27 min, 49 commits (builder 31, optimizer 18).

On the second rehearsal the operator ran the harness on the three folders in isolated
mode: each claimed its stage on the shipped checks. That says little about the held-back
checks, and stage 3 had no verdict.

The optimizer measured its own module on quarters it had not tuned on, as the share of
the starting policy's loss removed: 58.0% in stage 1 (20 quarters, worst 48.8%), 62.9% in
stage 2 (30 quarters, worst 54.6%), and 68.0%, 78.4% and 79.5% on the three profiles of
stage 3 (20 quarters each, worst 54.5%). It checked two quarters against the supplied
simulator over HTTP and got the same losses. These are the seat's figures; nobody outside
the band has reproduced them, and they are not the judges' held quarters.

### Submitted run

Hardware: one MacBook Pro, Apple M2 Pro, 12 cores, 16 GB. Docker 29.10 with 12 CPUs and
9.7 GiB. All five seats, every container build and every load run shared this machine,
and it ran on battery for part of the run. Until about 18:10 three containers of an
unrelated project were also running on it; the operator stopped them then. The seats
measured in containers limited to 2 CPUs and said when the machine was loaded.

Billing: Claude subscription (Max); no pay-per-token spend. `usage.json` (written by
`python -m harness usage`) covers the five seat sessions of the submitted run and nothing
else: 1,842,453 output tokens, 5,449,889 cache-write tokens and 778,653,893 cache-read
tokens on `claude-opus-5-5`, from 14:15 to 18:47 UTC. Left out: the seat sessions of the
rehearsals (1,611,080 output tokens), those of the first full run (1,296,393), and the
operator's own sessions.

Dispatch 14:15:29 UTC, final report 18:46:11 UTC: 4 hours 31 minutes. The lead counts
4 h 28 min from its first handoff.

| Stage | Frozen revision | Frozen (UTC) | Elapsed (budget) | Verdict | Harness, isolated mode |
|---|---|---|---|---|---|
| 1 | `028caac` | 15:07 | 49 min (75) | PASS | claims stage 1 |
| 2 | `f403534` | 15:47 | 39 min (60) | PASS | claims stage 2 |
| 3 | `45fb1bf` | 17:00 | 72 min (60 + 15) | PASS after one REJECT | claims stage 3 |
| 4 | `162dc54` | 18:46 | 104 min (75, extended to 95) | PASS | claims stage 4 |

The last column is the operator's own run of `python -m harness run --track exposure
--all --mode isolated` on the finished repository, after the band had stopped. The
reviewer's and the lead's runs said the same. All of them are the shipped checks only.

The reviewer played quarters nobody had tuned on, over HTTP against the supplied
simulator, and reported the share of the starting policy's loss removed: 59.6% (8 seeds)
and 55.9% (5 others) in stage 1; 67.0% (6 seeds) and 62.3% (8 others) in stage 2; 71 to
82% across the three profiles of stage 3; and 73.5 / 81.6 / 81.2 / 79.2% on the four
profiles of stage 4 (two quarters each, lowest single quarter 72.8%). On one quarter of
the largest size it was 69.4%. These are the band's figures and not the judges' held
quarters.

**How the decision module compares with the first full run.** After both runs the
operator played the same sample quarters, same seeds, against both sets of stage
folders. Total loss of this run against the earlier one: stage 1 +1.3% (2 quarters),
stage 2 -2.8% (2), stage 3 +0.2% (6), stage 4 +3.1% (12, lower in 2). So this run does
not plan better than the one we set aside; in stage 4 it is slightly worse. We submitted
it for the reasons in section 5, not for its score.

Room: "Exposure Run 02", `543db119-be6b-48d7-94e6-d117208ffb9b`. One human message, the
dispatch. First seat message 14:18:32, last 18:47:23. No human message after the
dispatch.

After submissions closed, the operator replaced the names of unrelated projects that were
running on the same machine with `[REDACTED]` in `room.json`: container names printed by
`docker ps` and one line of a process listing, 29 of 6,535 entries. No message, time or
verdict was changed. The four operator commits from the one that adds `room.json` onward
were rewritten for this, so their ids differ from those at the close; the seats' 95
commits, up to `162dc54`, are untouched.

| Seat | Room messages | Commits |
|---|---|---|
| `lead` | 82 | 0 |
| `builder` | 53 | 37 |
| `optimizer` | 45 | 27 |
| `designer` | 39 | 31 |
| `reviewer` | 40 | 0 |

The lead and the reviewer have no commits by design: neither may edit product code. Of
the designer's commits about a third are the interface and its browser tests; the rest
are the contract suite and the run guide. The reviewer's own model of the specification
and its checks were written in a scratch folder outside the result repository. The
operator copied its scripts, logs and results into `checks/` after the run, unedited;
`checks/README.md` says what was left out.

Size of what was built, lines in tracked files without lock files: 5,595 in `stage-1/`,
9,342 in `stage-2/`, 13,153 in `stage-3/`, 18,540 in `stage-4/`, tests included. Each
stage starts as a copy of the one before. Each stage folder has an `ARCHITECTURE.md` and
separate folders for domain rules, storage, HTTP, the decision module and the interface.

## 7. Limits we know about

- All five seats share one model, so a blind spot of the model is shared by author and
  reviewer.
- The factory ran on a developer machine in `auto` permission mode, not in a sandbox.
- A platform outage stops the room; the factory has no way to recover inside a run.
- It is not fast: four and a half hours for four stages, an hour more than the four-seat
  run before it. Measuring limits from the first stage and a fifth seat both cost time.
- More seats did not make the measured objective better (see section 6).
- Everything runs on one machine, so a time limit close to what that machine can do is
  hard to verify. The mandates ask for margin; they cannot add processors.
- The five mandates as submitted were written after the first full run. The submitted run
  was their first run, and the first run of the designer seat; no rehearsal came between.
- The reviewer's checks are in `checks/` as evidence, not as a suite that runs as is: they
  expect the paths of the machine they ran on.

### Known gaps in what the submitted run built

These are from the lead's final report, in the band's own measurements.

- **Single bursts of 50 requests in the densest state (180,000 open exposures) can go
  over 1 s.** 2 of 30 in the builder's last series (1,178 and 1,361 ms); none in the
  reviewer's final bursts (632 ms at most). Partly explained by a machine short of
  memory; a few earlier outliers were never explained. With much less processor time
  than the specification promises, answers can also pass 1 s.
- **Rule 4 is not proven on fleets built to be extremely hard** (stages 3 and 4): the
  search is cut off and logged.
- **Plans from the quick planner can differ after an import.** It is used only when
  requests queue up or a plan runs out of time, and its plans keep the rules.
- **Stage 3 is frozen with an older quick planner,** the one repaired in stage 4. The
  designer ran 2,158 quick plans on it without a fault.
- **50 exports at once of a 28 MB state take far over 1 s** (stage 1, measured once).
- **Requests are not forced to disk one by one.** A power failure of the host can lose
  the last moments; a kill of the container cannot.
- **Two readings of the specification are the band's choice:** a 404 or 422 does not use
  up its idempotency key, and the page forbids `eval`.
- **Not done:** the `curl` lines of the `RUN.md` files were never run as `curl`, because
  that command was blocked for the seats; the same requests work from other clients. The
  run with very little processor time was not repeated on the last commit. The interface
  was checked in Chromium only.
