# RSoft Factory on Band — Exposure

Submission to the Dark Factory Hackathon (Starfield Labs + Band, December 2026).

- **Team:** RSoft Latam — Ricardo Pari, La Paz, Bolivia (one person).
- **Track:** Exposure.
- **Factory:** five Claude Code seats on `claude-opus-5-5` in one Band Desktop room:
  `lead`, `builder`, `optimizer`, `designer`, `reviewer`.
- **Result:** all four stages built, reviewed and frozen in one run of 4 hours 31 minutes,
  with one human message in the room: the dispatch.
- **Video (3 min):** https://www.youtube.com/watch?v=r_nA2NcBvXk — the room, a handoff,
  the stage 3 rejection, the final report and the dashboard in use.

![The operations dashboard of stage 4](docs/dashboard-stage-4.png)

*The dashboard of `stage-4/`, built by the `designer` seat. Screenshot taken by the
operator after the run, with the service loaded with 60 days of a sample quarter from the
kit's simulator. The same page looking at an earlier day:
[docs/dashboard-stage-4-earlier-day.png](docs/dashboard-stage-4-earlier-day.png).*

## How to read this repository

| Path | What it is | Written by |
|---|---|---|
| `FACTORY.md` | How the factory works, how to stand it up, design choices and their cost, what failed, measured time and tokens, known gaps | The operator |
| `mandates/` | The standing instructions of each seat, exactly as the seats ran them | The operator, before the run |
| `room.json` | The whole room of the submitted run, as downloaded from Band. Names of unrelated projects that were running on the same machine are replaced by `[REDACTED]` | Band; redaction by the operator |
| `usage.json` | Models and token counts of the five seat sessions of the submitted run | `python -m harness usage` |
| `checks/` | The `reviewer` seat's own scripts, logs and results, copied unedited from its scratch folder | The `reviewer` seat; copied in by the operator |
| `docs/` | Two screenshots of the stage 4 dashboard, for this README | The operator, after the run |
| `stage-1/` … `stage-4/` | One complete service per stage, each with its `Dockerfile`, `RUN.md` and `ARCHITECTURE.md` | The `builder`, `optimizer` and `designer` seats only |

Nothing under `stage-N/` was written or edited by a person. The history up to `162dc54`
is the band's, untouched: 95 commits, 37 by `builder`, 31 by `designer` and 27 by
`optimizer`. The commits after it add only the files in the first six rows of the table.

## The run

Room "Exposure Run 02", 20 December 2026, times in UTC.

| Stage | Frozen revision | Frozen at | Verdict |
|---|---|---|---|
| 1 | `028caac` | 15:07 | PASS |
| 2 | `f403534` | 15:47 | PASS |
| 3 | `45fb1bf` | 17:00 | PASS after one REJECT |
| 4 | `162dc54` | 18:46 | PASS |

Each `stage-N/` folder holds that stage as it stands at the end of the run; no frozen
folder was changed after its revision.

After the band stopped, the operator ran the event harness on the finished repository in
isolated mode. Each folder claims its own stage on the shipped checks:

```sh
python -m harness run --repo <this repository> --track exposure --all --mode isolated
```

That covers the shipped checks only. What the band itself found short of the
specification is listed in `FACTORY.md`, section 7, and in the lead's final report at the
end of `room.json`. The main one: a single burst of fifty requests can still take longer
than one second at the largest fleet sizes (2 of 30 in the builder's last series, none in
the reviewer's).

This is the second full run of the factory. `FACTORY.md` says what the first one got
wrong, what we changed because of it, and that the decision module of this run does not
score better than the first one's.

## Run a stage

Each stage folder has its own `RUN.md`. In short, from `stage-4/`:

```sh
docker build -t exposure-stage-4 . && docker run -d --name exposure -e PORT=8080 -p 8080:8080 exposure-stage-4
```

The service is ready when `GET /health` answers. The dashboard is at
`http://localhost:8080/dashboard` once the service has been given its teams and tokens;
`RUN.md` shows how.

## Where to look in the room

- 14:15 — the dispatch, the only human message.
- 14:18 — the lead hands stage 1 to four seats, with the whole specification.
- 14:43 — the reviewer finds 50 plans in flight taking 22 s, at a revision the shipped
  checks pass. Three seats fix it before stage 1 is frozen.
- 14:51 — the optimizer reports a defect in its own module and asks not to freeze.
- 15:24 — an early finding on the interface, with screenshots.
- 16:46 — REJECT of stage 3 for one clause; PASS at 17:00.
- 18:15 — an early finding in stage 4: the plan after a burst is five times slower.
- 18:46 — the lead's final report, with seven open risks.
