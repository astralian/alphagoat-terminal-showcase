# Deterministic simulation

[Overview](../README.md) · [Trading engine](trading-engine.md) · [Testing strategy](testing-strategy.md)

The worst defects in a trading engine are not wrong formulas. They are orderings nobody thought of: a fill that arrives before the reply to its own order, a restart between two commits, a position report that is one second older than the order list next to it.

A hand-written test covers an ordering someone imagined. The simulation looks for the others.

## What runs

```mermaid
flowchart LR
    Seed[Seed] --> Scenario[Generated user actions]
    Seed --> Faults[Generated faults]
    Scenario -->|public HTTP and WebSocket| Server[The real server]
    Server <--> DB[(Real PostgreSQL)]
    Server <--> Venue[Simulated exchange]
    Faults --> Venue
    Faults --> DB
    Faults -->|restart| Server
    Server --> Check[Invariant checks]
    Venue --> Check
    DB --> Check
```

The server and the database are the real ones. Only the exchange is simulated, behind the same adapter contract the real exchanges use. The simulated exchange matches orders, reports fills, triggers stops, and keeps its own record of everything it received, so the checks can compare what the server believes with what actually happened.

The scenario acts as a user would, through the public API. It has no access to the server's internals.

## What a scenario does

Each seed produces a sequence of actions drawn from seventeen families: entries, linked entries on several accounts, edits of stops and targets, additional entries, position increases, partial closes, Close All, pending setups that are edited, converted, or cancelled, positions and orders changed directly on the exchange, and commands delivered twice. Prices move between the steps.

A second, independent random stream decides what goes wrong:

| Fault | How often |
| --- | --- |
| A request to the exchange fails, or takes effect and loses its reply | 12% of requests |
| A private stream event is dropped | 5% of events |
| An order fills in parts | 25% of fills |
| The server is stopped at that moment and started again | 10% of faulted requests |
| A database commit succeeds, but its reply is lost | 8% of commits |
| The exchange withholds the events of applied requests | Half of the runs |
| The order, the fill, and the position of one execution arrive at different times, and reads lag behind | Half of the runs |

## What is checked

When a scenario settles, it must satisfy the [engine's invariants](trading-engine.md#what-must-always-hold): no client order ID was created twice, no order was sent before its intent was stored, nothing unknown was sent again, the displayed state equals the exchange, every open position with a stop has exactly one protection owner, no protective order is left behind, and every command ended in a state the user can see. The history and the notifications are checked against the exchange's record as well.

## A failure replays

Every random choice comes from the seed, so a failing run is a command:

```text
pnpm sim --seed 181 --log
```

The log names each injected fault and the request it hit. Reading it usually takes longer than fixing the defect, but it can be read at all, which is not true of a race that happened once in production.

Faults are keyed by the request they apply to, not by the order in which requests happen to arrive. Two unrelated requests can change places without changing which of them fails.

## Testing the test

A simulation that always passes might be checking nothing. For that reason the fixed set of 200 seeds has a second duty: it must still catch defects that were fixed earlier. After a change to the engine or the simulator, past fixes are removed one at a time, and the set has to fail on the known seeds.

When a seed finds a defect that cannot be fixed at once, the defect is listed with its symptoms and seeds. A listed seed must keep failing in exactly that way, and nothing else may hide behind it. The list is empty today.

## Limits

The simulated exchange is only as truthful as its model. Adapter contract tests and qualification runs against real venues cover the translation between the two. Timing is real rather than virtual, so a run takes minutes, not seconds. The simulation is therefore run after changes to the engine rather than on every commit or release.
