# Testing strategy

[Overview](../README.md) · [Simulation](simulation.md) · [Delivery](delivery-and-verification.md)

Financial formulas, exchange protocols, stored transitions, and screens fail in different ways. The tests follow those boundaries: each behavior has one main owner, at the lowest layer that can reproduce its failure.

| Layer | Runs against | Question it answers |
| --- | --- | --- |
| Pure | Nothing | Is this calculation or decision right for every input that matters? |
| Adapter contract | Recorded provider payloads, stateful fakes | Does this exchange keep the promises the runtime relies on? |
| Account runtime | A controllable fake exchange | Can a late or stale result overwrite a newer one? |
| PostgreSQL | A disposable real database | What exactly survives a crash, a conflict, or a restart? |
| [Simulation](simulation.md) | The real server, a real database, simulated exchanges behind the production adapters | Which orderings did nobody think of? |
| Browser | The whole stack behind Nginx | Can a user actually do this, and recover when it fails? |
| Native | Render tests, and flows on a simulator or device | Does the native app behave on its own platform? |

At the end of 2026, that is roughly 820 pure test files, 95 PostgreSQL files, 100 browser files, and 110 files of native render tests.

## Pure tests

Sizing, allocation, metrics, parsers, stores, and the plan engine's planner need no environment. The [entry-sizing example](../examples/risk-based-entry/README.md) includes the product's own suite for that calculation.

The planner benefits the most. A situation such as "the second target filled while the stop was being replaced" is a plan, a set of facts, and a log, and the expected result is a list of actions. Nothing has to be timed.

Store tests check order as well as values. One of them holds a valuation back, advances the view, and lets the valuation run. [The walkthrough](realtime-clients.md#walkthrough-a-late-valuation-after-a-position-change) explains why that matters.

## Adapter contracts

One contract suite describes what every exchange integration promises. Each adapter runs it against stateful fixtures. Venue-specific tests add conditional orders, client IDs, position modes, pagination, and rate-limit feedback.

Differences between exchanges stay at this layer. Browser tests do not repeat a journey once per exchange.

## Runtime ordering

A controllable fake exchange can hold a request open, deliver a private event first, replace the connection, and then release the original answer. Examples:

- A snapshot that began before a new stop arrives after it.
- An order reply is lost, and the order is found without being sent again.
- A private event reports a fill before the reply to its order.
- Old income is still being collected when the account becomes ready.
- A connection is replaced while the previous one is still closing.

## PostgreSQL

These suites use real constraints, locks, and transactions. Every worker gets its own database, cloned from a migrated template. They cover racing plan writes, batches that must be written completely or not at all, sealed commands, history segments, and migration checks.

The useful question is often what is left after an interruption. A test commits, drops the process's memory, builds a new owner, and looks.

## Browser journeys

Playwright drives the real application through Nginx, HTTP, WebSocket, Fastify, PostgreSQL, and the fake exchange. Four layouts are covered: desktop and phone, each in Chromium and WebKit. Desktop Chromium runs every case. The other three run the cases that can differ there: touch, WebKit behavior, and the phone layout.

The suite runs in parallel lanes, each with its own stack. Most spec files share the stack of their lane and are kept apart by a user and an exchange namespace of their own. The rest get a fresh database and their own server process. A test that passes only on a retry is reported as flaky, not as passed.

A test control plane can delay an exchange reply or a publication to make a race repeatable. It cannot write a successful state into the client or fake a socket message: a test may make the world slower, but not pretend that something happened.

**Browser tests are functional only.** They check actions, data, navigation, accessibility, and recovery. They do not check colors, spacing, or pixels, and there are no screenshot baselines. Those tests fail when a design improves and pass when a button stops working.

## Architecture rules are tests

Policy tests read the source and enforce what reviews tend to miss: which package may import which, who may open a socket, and where money may be formatted. One of them reads the architecture documents and fails when they name something that no longer exists. Biome, Oxlint, TypeScript, and Fallow cover style, types, unused code, duplication, and complexity.

Storybook holds the visual side: loading, reconnecting, selected, and protected states, and numbers of three to seven digits, which is where dense financial layouts break.

## How a defect is handled

A defect starts as a failing test at the layer that owns it. The fix replaces the path that failed instead of adding a second one beside it. If the cause was a hidden dependency on timing or order, the fix makes it explicit in code or pins it with a test.

A full run continues past individual failures and reports them together, so one broken test does not hide five others. A missing dependency, such as Docker not running, is reported as an environment problem and never as a product failure.
