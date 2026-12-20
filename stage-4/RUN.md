# Exposure, stage 4

Tracks what an organization's deployments run, which advisories that exposes them to, and which
upgrades to make each day. It is an HTTP API with a dashboard for the operations team.

## Build and start

You need Docker. From this folder:

```sh
docker build -t exposure-4 . && docker run -d --name exposure-4 -e PORT=8080 -p 8080:8080 exposure-4
```

It takes about 2 seconds to start, because it warms up before it opens its port, and longer when it has
a lot of state to read back. Until then this prints an error; it is ready when this prints `200`:

```sh
docker exec exposure-4 node -e "fetch('http://127.0.0.1:8080/health').then(r => console.log(r.status))"
```

The service starts empty: it has no teams, deployments or tokens until `POST /_test/reset` gives it
some. Nothing is downloaded at run time.

## Try it

```sh
curl -i localhost:8080/_test/reset -H 'content-type: application/json' -d '{
  "teams": [{"team_id": "t1", "token": "team-token"}],
  "deployments": [{"deployment_id": "d1", "team_id": "t1", "criticality": 3, "windows": [0, 3]}],
  "feed_token": "feed-token", "scanner_token": "scanner-token", "ops_token": "ops-token"}'

curl localhost:8080/releases -H 'authorization: Bearer feed-token' -H 'idempotency-key: 1' \
  -d '{"ecosystem": "heron", "package": "libz", "version": "2.0", "day": 0}'

curl localhost:8080/summary -H 'authorization: Bearer ops-token'
```

The reset answers `204`. It replaces all state, so never send it to a service whose state matters.

## The dashboard

Open <http://localhost:8080/dashboard>, enter the ops token (`ops-token` in the example above) and choose
"Open fleet". It shows how many exposures are exploited and overdue, in all and in each ecosystem, which
ones to fix first, and the first 50 open exposures, of every ecosystem or of the one you choose. Where a
vulnerable package was brought in by others, its row names the top-level ones. An exposure whose risk is
accepted stays in the list with the day until which it is accepted, and is not among those to fix first. "Refresh" reads the fleet again; the page does
not do so by itself. The token stays in the page and is gone when you reload it.

"Look at an earlier day" shows the fleet as it stood at the end of that day. The page turns violet and
keeps a bar in sight while it shows the past; "Back to the present" ends it. Scans and exploits can be
reported late, so a past day can be shown in two ways: with what we know now, or with what was known at
the end of that day.

## Reading an earlier day

`GET /exposures`, `GET /summary` and `GET /deployments/{id}` take `as_of`, a day up to the present one, and
show that day as it is known now. The first two also take `known` beside it, a day from `as_of` on, and
then show the day as it was known at the end of that other day:

```sh
curl 'localhost:8080/summary?as_of=0' -H 'authorization: Bearer ops-token'
curl 'localhost:8080/summary?as_of=0&known=0' -H 'authorization: Bearer ops-token'
```

## Taking over a service of an earlier stage

Export from the earlier service, of stage 1, 2 or 3, and import into this one. The quarter goes on where
it was. Some things are closed from before the day of the export:

- After stage 1 or 2, earlier days cannot be read, because the exported file has no history. After stage 3
  they can.
- What was known on an earlier day cannot be read, and scans of an earlier day are refused as too late.

Packages of a stage-1 service are in the `plain` ecosystem, and releases of stages 1 and 2 require nothing.

```sh
curl -o state.json localhost:8081/_test/export      # the earlier service, here on port 8081
curl -i localhost:8080/_test/import -H 'content-type: application/json' --data-binary @state.json
```

The import answers `204` and replaces all state. Both paths need no token, so keep them, and the
exported file, away from people who should not see the fleet.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | The port the service listens on, inside the container. Use the same number on the right of `-p`. |
| `DATA_DIR` | `/data` | The folder the state is kept in. |
| `PLANNER` | not set | `starting` makes plans with the starting policy of the specification instead of the service's own planner. |

## Where the state lives

In `/data` inside the container. It survives `docker restart` and `docker kill` followed by
`docker start`. Removing the container removes it; to keep it longer, put it in a volume by adding
`-v exposure-4-data:/data` to `docker run`.

```sh
docker logs exposure-4                                # what the service printed
docker stop exposure-4 && docker start exposure-4     # stop and continue with the same state
docker rm -f exposure-4                               # remove it, and the state with it
```

## When a request fails inside the service

None is known that does. If one did, its caller gets a `500`, nothing changes, and the log says which:

```
POST /advisories/A1/exploited failed: <error>
```

The service undoes such a request by reading its whole state from the disk again. With a very large state
that takes some seconds, and other requests wait for it.

If the container died at that very moment, the next start drops the request, which nobody got an answer to:

```
the last request of the journal cannot be carried out and is dropped: <error>
```

Any other request on the disk that cannot be carried out was answered once. The service then refuses to
start, prints the error and leaves the data as it is, because going on without it would lose something a
caller relies on.

## When the planner fails

The service checks every plan against the rules before it answers. If its own planner fails or breaks a
rule, that day's plan comes from the starting policy instead. The caller still gets a valid plan, and
the log gets one line saying why:

```
plan for day 3: using the starting policy, because the planner gave: <what went wrong>
```

Such a line means a defect in the planner. To look for them:

```sh
docker logs exposure-4 2>&1 | grep 'using the starting policy'
```

No output means that it has not happened since the container was created.

Another line is possible when requirements are very entangled: whether an unused slot could still close
an exposure takes a search, and the search of a deployment stops after a fixed number of steps. Every
upgrade of that plan is still allowed, but a slot may have been left unused that could have helped one of
those deployments:

```
plan for day 3: the search for rule 4 was cut off for 2 deployments
```

## When plans take too long

Every request must be answered within a second, so the planner does not get all the time it might use.
Some plans then come from a quicker planner. They keep the same rules, but may choose less well. Each one
leaves a line that says why.

**Many plans at once.** Requests are handled one after another. When more than 100 ms went into planning
while other requests were waiting, the next plans come from the quicker planner, until nothing waits any
more. This is normal when many plans are asked for together. A client that sends one request at a time
does not normally cause it, but on a slow machine a plan right after another one can be such a plan:

```
plan for day 38: using the quick planner, because planning took 105 ms while other requests were waiting
```

**One plan that takes too long.** The usual planner gives up after 400 ms, or a little later on a slow
machine. On a machine with time to spare this should not happen. If it does often, the machine is overloaded or the fleet is unusually hard
to plan:

```
plan for day 12: using the quick planner, because the full one had no answer after 412 ms
```

To look for both:

```sh
docker logs exposure-4 2>&1 | grep 'using the quick planner'
```

## Tests

They need Node 24 on your machine and nothing to install. From this folder:

```sh
npm test                                                                        # unit tests
BASE_URL=http://127.0.0.1:8080 node --test test/contract/contract.test.ts      # the API, against a running service
```

The second one checks the running service against the specification, section by section. It resets
the service many times: point it at one you started for this.

The dashboard has tests of its own in a real browser. They need Python with Playwright and its Chromium
(`pip install playwright && playwright install chromium`), and reset the service too:

```sh
BASE_URL=http://127.0.0.1:8080 python test/browser/dashboard_test.py
```

To run the service without Docker: `DATA_DIR=./data PORT=8080 node src/main.ts`.
