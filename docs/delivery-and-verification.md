# Delivery and operations

[Overview](../README.md) · [Testing strategy](testing-strategy.md) · [Architecture](architecture.md)

A trading server cannot be replaced like a stateless website. Two copies must never act on one account, work in progress must not be cut in half, and "the container is running" is not the same as "the account is under control".

## Where it runs

```mermaid
flowchart TB
    Clients[Web, iPhone, and Mac clients] --> Edge[Cloudflare: DNS, TLS, proxy]
    Edge <-->|outbound tunnel| Tunnel
    subgraph Host[Ubuntu VPS]
        Tunnel[Tunnel client] --> Nginx[Nginx, loopback only]
        Nginx --> Static[Static releases: terminal, admin, landing]
        Nginx --> Live
        Nginx --> Demo
        subgraph Live[Production project]
            Server[Server container] --> Database[(PostgreSQL)]
            Monitoring[Logs, metrics, alerts]
        end
        subgraph Demo[Demo project]
            DemoServer[Server container] --> DemoDatabase[(PostgreSQL)]
        end
        Entry[Deployment entry point]
        Entry -->|one operation at a time| Live
        Entry -->|one operation at a time| Demo
    end
```

| Part | Responsibility |
| --- | --- |
| Cloudflare | DNS, TLS, and proxying. Cloudflare Access adds a boundary in front of the administrator console and its API. |
| Cloudflare Tunnel | The only public entrance. The host connects out to Cloudflare, so the application has no port open to the internet. |
| Nginx | Serves static releases and forwards API and WebSocket traffic. It listens on the loopback interface only. |
| Docker Compose | One project for production, with its monitoring, and one for the demo. Each has its own configuration and lifecycle. |
| PostgreSQL | One database per target, on a volume that outlives its container. |
| Deployment entry point | The single command a release key may run on the host. It serializes deployment and recovery. |

Running on one host is a deliberate, visible limit: if the host fails, the terminal is unavailable until it returns. Hard Stops and targets keep working meanwhile, because they rest on the exchange.

## The demo is the first production

The public demo runs the same server image and the same web bundle as production. It has its own database, sessions, and credentials. Prices are live public Binance data, and trades execute on a persistent simulated exchange with three virtual accounts.

The demo serves anonymous visitors, so the two servers share no container network. Every release reaches the demo first. If that deployment fails, production is not touched.

## A release is one command

There used to be a pipeline of hosted workflows with a fast path, a slow path, and rules for reusing earlier results. It was replaced by one command that runs one sequence and records each completed step against the commit:

```mermaid
flowchart LR
    Pre[Check the commit and the host] --> Certify
    subgraph Certify[Certify in a clean checkout]
        direction TB
        Archive[Static archive] --> Source[Source checks and builds]
        Image[Server image] --> Fresh[Install on an empty database]
        Image --> Browser[Browser suite against that image]
        Source --> Browser
        Simulation[Simulation seeds<br/>if the server changed]
    end
    Certify --> Publish[Publish image, tag, and commit]
    Publish --> Demo[Deploy demo] --> DemoCheck[Check from outside]
    DemoCheck --> Live[Deploy production] --> LiveCheck[Check from outside]
```

1. **Certify.** A temporary checkout of the commit is installed from the lockfile, checked, and built. The browser suite runs against the certified server image. The web bundle it uses is built from the same commit with extra chart diagnostics, because a test cannot read a canvas. When the server changed, the [simulation](simulation.md) runs beside the other steps, and a failing seed stops the release. Browser lanes and seeds take their work from a queue, and more of them join while the machine has room. Only the browser suite waits for the source checks, because both fill the machine and hold time limits.
2. **Publish.** The image is identified by its digest, and the registry must report the certified one. The version tag and the commit are pushed together or not at all.
3. **Deploy and read back.** After each target, the public health endpoint and the served page must answer with the new version, and the WebSocket must answer at all. The check also downloads every file of the page, which proves that all of them arrived and leaves them warm at the edge for the first visitor. The [service worker's script](realtime-clients.md#opening-the-page) must not be cacheable, or a browser could stay on an old release.
4. **Clean up.** Images, builds, and checkouts that earlier releases left on the machine are removed.

Without an explicit publish flag, the command stops after certification and prints what it would do.

Certification covers what a change can reach. A step is skipped only when nothing it reads has changed since the commit that last passed it. When that cannot be shown, it runs.

A failure lets the steps beside it finish and leaves the record of what passed. Running the same command again continues from there. A code fix is a new commit and gets a new certification. No step can be skipped by hand.

### The apps

Every release carries the [update of the iPhone app](realtime-clients.md#updating-an-installed-app). Its unit, render, and type checks run with the others, the update is signed on the releasing machine, and the check from outside downloads every file that it names and compares the signed hashes. The command also says when the native part has changed, because then phones need a new installation.

The native binaries of both apps are built and installed on their own. The Mac app shows the terminal as a page, so a release of the web reaches it without a new build.

### Frontend-only releases

When nothing that affects the server has changed, the previous server image is reused. The host then sees a digest it already runs, switches the static files atomically, and leaves the trading process alone. Anything else is a server release.

### A release that changes only the look

A new margin should not wait for a hundred browser journeys, but "only the look" has to be proven and not claimed. The command compares the syntax trees of both versions. They may differ in comments, formatting, and a list of classes that space, size, align, and paint. A class that hides, covers, or disables something, and any class the list does not know, make it an ordinary release.

Such a release is certified with a short set of journeys that operates every screen. The whole suite runs right after publication, and the next release waits for its result. At most one release is ever ahead of its proof. The price is stated openly: a layout that the short set does not operate can be broken in production for as long as the whole suite takes.

## Replacing the trading server

The host does not trust a container's status. Each phase proves the one before it:

| Phase | What happens |
| --- | --- |
| Preflight | The new image inspects the database and refuses if it cannot read it. Nothing has changed yet. |
| Maintenance | New commands are refused. |
| Drain | Accepted work and sends in progress finish. |
| Stop | The old process must provably have exited. |
| Migrate | Only if needed, and only after a dump of the stopped database. A new major version of PostgreSQL gets a copy in a directory of its own, whose rows, sequences, and schema are compared with the original before it is used. The original is never written. |
| Start | Exactly one successor starts. |
| Ready | The accounts that were active before must be read from the exchange and ready again. One whose key the exchange now refuses shows the refusal and holds nobody up. |
| Open | Static files switch, maintenance ends, and the public check runs. |

If something fails before a successor exists, the old version returns. Once a successor has started it may already have traded, so the only way from there is forward: the operation stays open and resumes.

A rollback is a new release. An old image is admitted only if it can read the current data.

## When the server stops on its own

The container has no automatic restart policy. A blind restart could start a second owner while the first one is still finishing a request.

Instead, a check on the host runs every fifteen seconds. It restarts the same release only when the previous container has provably exited and no other owner exists. It stops after three attempts within an hour and raises an alert, because a process that keeps dying needs a person.

## Observability

A slow action can be slow in many places: waiting for a request slot, at the exchange, in the database, on the socket, or in the browser. Structured logs follow one command through all of these stages with its identifiers, so "it felt slow" can be answered with a number per stage.

Pino writes the logs, Loki stores them, Prometheus collects metrics, and Grafana shows both. Alerts go to Telegram. The most valuable ones are about the product rather than the machine: an account that has not been ready for five minutes, or a [published position that differs from the exchange](trading-engine.md#what-must-always-hold) twice in a row.

Logs and metrics never contain prices, quantities, balances, results, or credentials. Monitoring observes only. No dashboard can place or authorize an order.

## What it costs

A release that changes the server takes about 20 minutes, one of the web alone about 15, and both need a developer's machine. In exchange, the whole path can be read in one place, a failure has one place to look, and what reaches production is the artifact that was tested.
