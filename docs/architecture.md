# Architecture: ownership before infrastructure

[Overview](../README.md) · [Trading engine](trading-engine.md) · [Backend architecture](backend-architecture.md)

The application coordinates several asynchronous systems: a browser, a phone, or a Mac app, a server, PostgreSQL, and exchange APIs and streams. They disagree for moments at a time even when nothing is broken. The design starts with a precise answer to one question: who may decide each kind of fact?

| Fact | Owner |
| --- | --- |
| Positions, orders, fills, balances | The exchange |
| What the user wants, and what the server has sent | PostgreSQL: plans and the action log |
| Which exchange facts are current for an account | `AccountSession`, one per account |
| What to send next | The plan reconciler of that account |
| Public prices and candles | `MarketHub`, one per process |
| Drafts, selected tabs, unsent input | The client |

## Private accounts and public markets are separate

One `AccountSession` owns everything private about an account: its connection, its accepted facts, and the permission to publish a view as ready. Collaborators acquire data, prepare commits, and build projections, but none of them can declare the account ready by itself.

Prices and candles belong to the shared `MarketHub`, grouped by exchange, environment, and market type. Adding an account does not open another copy of every public stream.

The split also defines what a failure means. A price outage makes the affected numbers unavailable. It is not evidence that an account lost its connection, and one account's recovery does not touch another account.

## Reading is concurrent, accepting is not

Network reads overlap. Accepting their results is serialized and checked against the current connection, the scope of the read, and the actions sent since it started. A snapshot that began before a new stop was placed cannot report that stop as missing.

The cost is explicit scheduling and fencing. Serializing every request would be easier to explain, but a slow history read would then block an urgent close. Letting every response update the state as it arrives would lose the ordering altogether.

## One path for every change

User commands, server rules, and changes found on the exchange all become a new version of a position's plan, and one reconciler carries every plan out. The engine has no per-command workflows and no separate recovery code. [The trading engine](trading-engine.md) describes this in detail.

## Code is shared where behavior is shared

| Package or app | Responsibility |
| --- | --- |
| `packages/shared` | Strict transport schemas and pure financial logic. |
| `packages/client` | Portable transport, stores, command completion, and feature calculations. No React, no app dependency. |
| `packages/chart-renderer` | Lightweight Charts primitives for the web terminal and the Expo DOM chart. |
| `packages/design-tokens` | Semantic visual constants and generated platform output. |
| `apps/web` | Web rendering, browser lifecycle, routing, and interaction. |
| `apps/mobile` | Native rendering, device lifecycle, routing, and interaction. |
| `apps/macos` | A native Swift app: balances in the menu bar, drawn as the server prepared them, and windows for the pages of the terminal. It calculates nothing. |
| `apps/server` | Exchange integration, account runtimes, persistence, and APIs. |
| `apps/admin` | Administrative access and read-only runtime views. |
| `apps/landing` | Static product pages that reuse real components with fixtures. |

Not every client needs the shared code. [The macOS app](macos-app.md) shares no TypeScript with the others. It reads a narrow stream of finished texts and shows the terminal itself as a page, so there is no formula in it that could drift from the terminal's.

Features own their functions and state. There are no controller, service, and repository layers whose only job is to forward a call. Code moves into a shared package when two platforms already use it, not when they might.

## Why one active process?

The trading runtime runs in a single process with planned maintenance. Ownership of an exchange account stays simple: no leader election, no broker, no competing workers.

Database locks and generation checks guard against a second owner. They do not replace proof that the first one has stopped, because a process that lost its lock can still have a request in flight. A successor therefore starts only after its predecessor has physically ended.

The trade-off is real. A release that replaces the server pauses the server-run rules, such as Soft Stops, for the length of a restart. Orders already resting on the exchange, including Hard Stops, keep working. Capacity is bounded by one process.

Splitting the runtime would need a partitioning model with its own recovery and its own answer for requests in flight. That is worth building when measurements demand it, and so far they do not.
