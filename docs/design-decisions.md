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

**Why.** After a crash the server knows exactly which orders might exist and can ask for each of them. A second attempt at the same intent produces the same ID, and the database refuses a second row for it. Trying again on purpose is a new revision of the intent, with an ID of its own, and is possible only once the first order is proven refused or absent.

**Cost.** One commit per send.

## Never repeat an uncertain order

**Decision.** If the outcome is unknown, look it up. If it stays unknown, show that.

**Why.** Repeating an order that did arrive opens a second position with real money. Looking it up costs seconds. Protection is where those seconds matter most, so a stop that is proven absent [is placed again by the server](trading-engine.md#a-stop-has-to-stand) and does not wait for the user.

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

**Decision.** Maintain simulated exchanges with injected faults, driven by seeds. The adapters of four exchanges run in front of them unchanged.

**Why.** Hand-written tests cover the orderings someone thought of. The defects that hurt are the others. [How it works](simulation.md).

**Cost.** The simulated exchanges are real software that needs its own care, and the suite has to prove that it can still fail.

## HTTP for commands, WebSocket for state

**Decision.** Commands are requests with explicit results. State arrives as a stream of publications.

**Why.** A request has a clear beginning, end, and error. A stream has an order. The command ID connects the two.

**Cost.** The protocol has to say openly that a connected socket is not a ready account, and that a successful request is not a finished trade.

## No optimistic completion

**Decision.** Pressing a button shows progress at once, but a position disappears or a stop appears only when that is true.

**Why.** An optimistic "closed" that turns out to be wrong hides real exposure.

**Cost.** The path from the exchange to the screen has to be fast, because nothing hides its latency. There is one exception: right after an entry, the editor of the new position shows the stop from its plan until the exchange confirms it. An empty field there would invite the user to enter the stop a second time.

## Server-run Soft Stops next to exchange Hard Stops

**Decision.** Offer both and say clearly which one a position has.

**Why.** Traders who wait for a candle to close do not want to be stopped out by a wick, and most exchanges do not offer that condition. A Hard Stop keeps working when the server is down.

**Cost.** A Soft Stop depends on the server, so its candles, timers, and recovery are part of the trading engine.

## A narrow stream for the Mac app

**Decision.** The menu bar and the balance cards of [the Mac app](macos-app.md) read a stream of their own with finished texts. The terminal and the trade form are pages of the site in windows of the app.

**Why.** The native part shows a few numbers and stays installed for months. On the terminal's stream it would need the terminal's rules in a second language, and every protocol change would break it. A form written again in Swift would be a second place that decides the size of a position.

**Cost.** One more contract to keep, and the native part can only show what the server prepared for it.

## One release for the server, the web, and the phone

**Decision.** The iPhone app takes its updates from the terminal's own address, and every release carries one.

**Before.** Each change reached the phone as a new installation, so a protocol change meant that the phone could not trade until somebody had connected it to a computer.

**Why.** A client and a server that are released together can change together. The update appears and disappears with the server version that it belongs to.

**Cost.** A signing key that must never get lost: without it, installed apps accept no further update. The files must also arrive byte for byte, so the network in front of the server may not rewrite them.

## Real components on the website

**Decision.** The landing page shows the product's own components with fixture data.

**Why.** Pictures of an interface go stale. Components cannot drift from themselves.

**Cost.** Presentation and trading code need a strict border. The build of the site guards it: a page that mentions the API or a socket address fails.

## One release command

**Decision.** Certification, publication, and deployment are one resumable sequence, run from a developer's machine.

**Before.** Hosted workflows with several paths, and rules for when an earlier result could be reused.

**Why.** The rules had become harder to reason about than the product they protected. One command with one order of steps is easier to trust, and it leaves out only what is proven unchanged.

**Cost.** A release occupies a machine for 15 to 25 minutes, and nobody can release from a phone.
