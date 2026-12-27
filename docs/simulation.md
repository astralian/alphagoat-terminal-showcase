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
    Server <--> Adapter[Exchange adapter]
    Adapter <--> Venue[Simulated exchange]
    Faults --> Venue
    Faults --> DB
    Faults -->|restart| Server
    Server --> Check[Invariant checks]
    Venue --> Check
    DB --> Check
```

The server and the database are the real ones. The exchange is simulated. It matches orders, reports fills, triggers stops, and keeps its own record of everything it received, so the checks can compare what the server believes with what actually happened.

The scenario acts as a user would, through the public API. It has no access to the server's internals.

## Five exchanges

A scenario runs on one exchange, and there are two ways to simulate one:

- **Binance** is a simulated venue behind the adapter contract. Its seeds are also the ones that [past defects are checked against](#testing-the-test).
- **Bybit, BloFin, Bitunix, and Hyperliquid** run through their **production adapters**. Those adapters send real HTTP requests and open real sockets, to a local server that answers as the exchange's documentation says it does. Symbol formats, contract sizes, pagination, error codes, and event order are therefore part of the test.

The second way needs no account and no money, and it finds the defects that sit between a correct engine and a correct request. An unknown request fails the seed at once, so an adapter cannot start to rely on something the model does not know. Where the documentation is silent, each seed picks one of the possible behaviors and prints its choice. The engine has to work with all of them.

## What a scenario does

Each seed produces a sequence of actions drawn from seventeen families: entries, linked entries on several accounts, edits of stops and targets, additional entries, position increases, partial closes, Close All, pending setups that are edited, converted, or cancelled, positions and orders changed directly on the exchange, and commands delivered twice. Prices move between the steps.

A second, independent random stream decides what goes wrong:

| Fault | How often |
| --- | --- |
| A request that changes something at the exchange gets lost, takes effect and loses its reply, waits, or meets a rate limit, a broken connection, or a refusal | 12% of these requests |
| The exchange refuses a stop, a target, an edit, or a cancel | 10% of these requests |
| A private stream event is dropped, delivered twice, or delivered out of order | 5% of events |
| An order fills in parts | 25% of fills |
| The server is stopped at that moment and started again | 10% of faulted requests |
| The commit of a plan loses its reply, and in a quarter of these cases the commit itself is lost | 8% of these commits |
| The exchange withholds the events of applied requests | Half of the runs |
| The order, the fill, and the position of one execution arrive at different times, and reads lag behind | Half of the runs |

## What is checked

When a scenario settles, it must satisfy the [engine's invariants](trading-engine.md#what-must-always-hold): no client order ID was created twice, no order was sent before its intent was stored, nothing unknown was sent again, the displayed state equals the exchange, every open position with a stop has exactly one protection owner, no protective order is left behind, and every command ended in a state the user can see. The history and the notifications are checked against the exchange's record as well.

Each run also replays every [recorded decision](trading-engine.md#a-decision-can-be-replayed) of the planner. An answer that comes out differently means that the planner reads something that the record does not hold.

## A failure replays

Every random choice comes from the seed, so a failing run is a command:

```text
pnpm sim --venue bybit --seed 181 --log
```

The log names each injected fault and the request it hit. Reading it usually takes longer than fixing the defect, but it can be read at all, which is not true of a race that happened once in production.

Faults are keyed by the request they apply to, not by the order in which requests happen to arrive. Two unrelated requests can change places without changing which of them fails.

## Testing the test

A simulation that always passes might be checking nothing. For that reason the fixed set of 200 Binance seeds has a second duty: it must still catch defects that were fixed earlier. After a change to the engine or the simulator, past fixes are removed one at a time, and the set has to fail on the known seeds.

When a seed finds a defect that cannot be fixed at once, the defect is listed with its symptoms and seeds. A listed seed must keep failing in exactly that way, and nothing else may hide behind it. The list is empty today.

## Limits

The simulated exchange is only as truthful as its model. For four of the five exchanges the model is their documentation, and documentation can be wrong. Adapter contract tests and qualification runs against real venues cover the rest.

Timing is real rather than virtual, so a run takes minutes, not seconds. The simulation is therefore not part of every commit. [A release](delivery-and-verification.md#a-release-is-one-command) runs it whenever the server has changed: 200 fixed seeds for each exchange the change can reach, and 50 for each of the others.
