# Exposure, stage 1

Tracks what an organization's deployments run, which advisories that exposes them to, and which
upgrades to make each day. It is an HTTP API; there is no user interface.

## Build and start

You need Docker. From this folder:

```sh
docker build -t exposure-1 . && docker run -d --name exposure-1 -e PORT=8080 -p 8080:8080 exposure-1
```

It takes about 2 seconds to start, because it warms up before it opens its port, and longer when it has
a lot of state to read back. Until then this prints an error; it is ready when this prints `200`:

```sh
docker exec exposure-1 node -e "fetch('http://127.0.0.1:8080/health').then(r => console.log(r.status))"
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
  -d '{"package": "libz", "version": "1.2.0", "day": 0}'

curl localhost:8080/summary -H 'authorization: Bearer ops-token'
```

The reset answers `204`. It replaces all state, so never send it to a service whose state matters.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | The port the service listens on, inside the container. Use the same number on the right of `-p`. |
| `DATA_DIR` | `/data` | The folder the state is kept in. |
| `PLANNER` | not set | `starting` makes plans with the starting policy of the specification (§14) instead of the service's own planner. |

## Where the state lives

In `/data` inside the container. It survives `docker restart` and `docker kill` followed by
`docker start`. Removing the container removes it; to keep it longer, put it in a volume by adding
`-v exposure-1-data:/data` to `docker run`.

```sh
docker logs exposure-1                                # what the service printed
docker stop exposure-1 && docker start exposure-1     # stop and continue with the same state
docker rm -f exposure-1                               # remove it, and the state with it
```

## When the planner fails

The service checks every plan against the rules before it answers. If its own planner fails or breaks a
rule, that day's plan comes from the starting policy instead. The caller still gets a valid plan, and
the log gets one line saying why:

```
plan for day 3: using the starting policy, because the planner gave: <what went wrong>
```

Such a line means a defect in the planner. To look for them:

```sh
docker logs exposure-1 2>&1 | grep 'using the starting policy'
```

No output means that it has not happened since the container was created.

## Many plans at once

Every request must be answered within a second, and requests are handled one after another. When more
than 100 ms went into planning while other requests were waiting, the next plans come from a quicker
planner, until nothing waits any more. They keep the same rules, but may choose less well. Each one
leaves a line:

```
plan for day 38: using the quick planner, because planning took 105 ms while other requests were waiting
```

This is normal when many plans are asked for together. A client that sends one request at a time never
causes it. To look for it:

```sh
docker logs exposure-1 2>&1 | grep 'using the quick planner'
```

## Tests

They need Node 24 on your machine and nothing to install. From this folder:

```sh
npm test                                                                        # unit tests
BASE_URL=http://127.0.0.1:8080 node --test test/contract/contract.test.ts      # the API, against a running service
```

The second one checks the running service against the specification, section by section. It resets
the service many times: point it at one you started for this.

To run the service without Docker: `DATA_DIR=./data PORT=8080 node src/main.ts`.
