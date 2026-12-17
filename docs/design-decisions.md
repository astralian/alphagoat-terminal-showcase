# Design decisions

[Overview](../README.md) · [Trading engine](trading-engine.md)

The choices that shaped the project, what each one costs, and what it replaced.

## Desired state instead of command workflows

**Decision.** Every change becomes a new version of a position's plan, and one reconciler carries it out.

**Before.** Each command had its own workflow with its own recovery. Opening, editing protection, increasing, and closing all solved lost replies and restarts separately, and differently.

**Why.** Failures multiply with the number of workflows. With a plan, a restart, a lost reply, and an edit made elsewhere are the same situation: the plan and the facts differ.

**Cost.** A command's reply no longer means that the trade is done. Every client has to follow the plan's status.

## Deterministic order IDs, stored before the send

**Decision.** An order's ID is derived from what it is for, and it is committed before the order leaves.

**Why.** After a crash the server knows exactly which orders might exist and can ask for each of them. A second attempt at the same intent produces the same ID, and the database refuses a second row for it.

**Cost.** One commit per send.

## Never repeat an uncertain order

**Decision.** If the outcome is unknown, look it up. If it stays unknown, show that.

**Why.** Guessing wrong in one direction leaves a missing order, which the user can see and repeat. Guessing wrong in the other opens a second position with real money.

**Cost.** An honest "unresolved" state, which needs careful wording and a manual way out.

## Seal a command instead of asking about it

**Decision.** A client without a reply closes its command ID for good, and the answer tells it whether the command had been written.

**Why.** A plain question has a race with the original request, which may still be on its way. [The case study](command-recovery.md#the-servers-reply-is-lost) shows it.

**Cost.** One more table and one more endpoint.

## One transaction for several accounts

**Decision.** A trade on several accounts writes all plans together or none of them. Execution is then independent.

**Before.** A coordinator tracked the group and the outcome of each member.

**Why.** Separate exchanges cannot share a transaction, but the decision to trade can. Once every plan is stored, there is nothing left to coordinate.

**Cost.** Partial results remain possible and are shown as they are.

## A view that is never stored

**Decision.** The terminal view exists only in memory.

**Before.** A snapshot was stored with every change, to restore the revision and the last known state after a restart.

**Why.** A stored view is a second version of the truth that can be old. Making revisions grow with each runtime generation removed the only reason to keep it.

**Cost.** After a restart, an account is shown once it has been read from the exchange, not instantly from a copy.

## One active server process

**Decision.** One process owns all accounts, with short planned maintenance.

**Why.** Ownership stays provable without leader election or a broker.

**Cost.** Server-run rules pause during a restart, and capacity has a limit. [Architecture](architecture.md#why-one-active-process) discusses both.

## A simulation as well as tests

**Decision.** Maintain a simulated exchange with injected faults, driven by seeds.

**Why.** Hand-written tests cover the orderings someone thought of. The defects that hurt are the others. [How it works](simulation.md).

**Cost.** The simulated exchange is real software that needs its own care, and the suite has to prove that it can still fail.

## HTTP for commands, WebSocket for state

**Decision.** Commands are requests with explicit results. State arrives as a stream of publications.

**Why.** A request has a clear beginning, end, and error. A stream has an order. The command ID connects the two.

**Cost.** The protocol has to say openly that a connected socket is not a ready account, and that a successful request is not a finished trade.

## No optimistic completion

**Decision.** Pressing a button shows progress at once, but a position disappears or a stop appears only when that is true.

**Why.** An optimistic "closed" that turns out to be wrong hides real exposure.

**Cost.** The path from the exchange to the screen has to be fast, because nothing hides its latency.

## Server-run Soft Stops next to exchange Hard Stops

**Decision.** Offer both and say clearly which one a position has.

**Why.** Traders who wait for a candle to close do not want to be stopped out by a wick, and most exchanges do not offer that condition. A Hard Stop keeps working when the server is down.

**Cost.** A Soft Stop depends on the server, so its candles, timers, and recovery are part of the trading engine.

## Real components on the website

**Decision.** The landing page shows the product's own components with fixture data.

**Why.** Pictures of an interface go stale. Components cannot drift from themselves.

**Cost.** Presentation and trading code need a strict border. A policy test guards it.

## One release command

**Decision.** Certification, publication, and deployment are one resumable sequence, run from a developer's machine.

**Before.** Hosted workflows with several paths, and rules for when an earlier result could be reused.

**Why.** The rules had become harder to reason about than the product they protected. One path that always runs is easier to trust.

**Cost.** A release occupies a machine for about twenty minutes, and nobody can release from a phone.
