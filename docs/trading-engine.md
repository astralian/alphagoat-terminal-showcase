# The trading engine: a plan, the facts, and a reconciler

[Overview](../README.md) · [Command recovery](command-recovery.md) · [Simulation](simulation.md)

A position in the terminal is more than a quantity. It has an entry, perhaps additional entries, a stop, several targets, and rules such as "move the stop to entry after the second target". Most of these exist as separate orders on an exchange that can accept, reject, fill, or expire each one independently.

The obvious design is a workflow per command: open, then place the stop, then place the targets, and handle the failure of every step. Each new feature adds another workflow, each workflow needs its own recovery after a crash, and two workflows can disagree about the same position.

AlphaGoat replaced that design with **desired state and reconciliation**, the approach Kubernetes uses for containers.

## A position is a versioned plan

A plan describes what should exist. It holds a set of legs and two rules:

```text
Plan for BTCUSDT LONG, version 7
  entry        LIMIT 68,420   0.089
  stop         67,300                      revision 3
  tp:1         69,600   50%                revision 1
  tp:2         70,400   30%                revision 7
  tp:3         71,500   20%                revision 1
  rule         move the stop to entry after tp:2
```

Every change writes the next version in one database transaction with an expected-version check. If two changes to the same part race, one of them commits and the other is told about the conflict. A server rule that changed something else in the meantime does not get in the user's way. A leg's revision is the version that last changed it, so editing one target does not touch the others.

Writing a plan sends nothing. The HTTP reply to a command means "the intent is stored", and nothing more.

## One loop moves the exchange towards the plan

```mermaid
flowchart TB
    Trigger[Plan write, private event, account read, or timer] --> Load
    Load[Load plans and their action log] --> Plan["planActions(plan, facts, log)"]
    Plan -->|nothing to do| Wait[Wait for the next trigger]
    Plan -->|actions| Record[Commit each action to the log]
    Record --> Send[Send to the exchange]
    Send --> Outcome[Record the reply, or that there was none]
    Outcome --> Wait
    Wait --> Trigger
```

There is one loop per account and symbol, and at most one pass at a time. Triggers that arrive during a pass merge into the next one.

The planner is a pure function. It gets the plan, the exchange facts, and the log of earlier actions, and returns the next actions. Its only clock is the timestamp in the facts. Given the same inputs after its actions were recorded, it plans nothing new. This is the end of it, as it stands in the product:

```ts
const revised = revision(planned.context);
if (revised) return [...planned.observations, revised];
const ending = isEnding(planned.context);
const creates = ending ? [] : creations(planned.context);
const kind = (action: Action) => (action.type === "CREATE" ? action.leg.kind : null);
// A close goes out before the cancels its exit also needs: the position is flat sooner. New
// protection goes out before the other creates, the Hard Stop first: the position is never
// protected later than it is taken profit on, and neither waits for a DCA order.
const protection = (action: Action) =>
  kind(action) === "HARD_STOP" ? 0 : kind(action) === "TAKE_PROFIT" ? 1 : 2;
return [
  ...planned.observations,
  ...creates.filter((action) => kind(action) === "CLOSE"),
  ...cancellations(planned.context, ending),
  ...creates
    .filter((action) => kind(action) !== "CLOSE")
    .sort((a, b) => protection(a) - protection(b)),
];
```

Because the decision is pure, hundreds of situations can be written as plain tests: these legs, these facts, this log, these actions.

## Every order has an identity before it exists

The client order ID is computed from the plan, the leg, and the leg's revision. The same intent always produces the same ID, and a changed leg always produces a new one.

Before an order is sent, a row with that ID is committed to the action log. The row is the only proof that the terminal owns the order. An order on the exchange that merely looks like one of ours is never adopted by its price, its size, or its name.

```mermaid
stateDiagram-v2
    [*] --> PendingSend: row committed
    PendingSend --> Acknowledged: accepted
    PendingSend --> Rejected: definite refusal
    PendingSend --> Sent: no reply
    Acknowledged --> Observed: seen in exchange facts
    Sent --> Observed: seen in exchange facts
    Acknowledged --> Unknown: deadline passed
    Sent --> Unknown: deadline passed
    Unknown --> Observed: seen later
    Observed --> [*]
    Rejected --> [*]
```

A crash between the commit and the send leaves a row in `PendingSend`. The server cannot know whether the order left the process, so it treats the row like a lost reply: it looks the order up and never sends that ID again.

An acknowledgement is useful, but it does not finish anything. Only the order's appearance in exchange facts does.

## Server rules write plans too

Some changes come from the market rather than the user. They use the same path:

| Rule | Trigger | What it writes |
| --- | --- | --- |
| Soft Stop | A Mark price candle closes beyond the level | A full close, repeated with growing pauses until the position is flat |
| Stop to entry | The chosen target fills | A new stop price |
| Target size | The position grows or shrinks | Amended target quantities, in place where the exchange allows it |
| Stop coverage | The open quantity changes | A stop that covers the whole position |
| Restored target | The exchange expires a target order | The same target with a new revision |
| Adopted edit | The user moves an order in the exchange's app | The plan takes over the new value |

A rule writes with the same expected-version check as a user. If the user edits the plan at the same moment, the user's write wins and the rule looks again on the next pass.

## Replacing a stop without a gap

Moving a stop by cancelling it and placing a new one leaves the position unprotected in between, and for good if the second step fails. The engine places the new stop first and cancels the old one only after the new one is accepted.

Exchanges make this harder than it sounds. Binance admits only one "close the whole position" stop per side, so a new one is refused while the old one rests. The adapter bridges that gap with a stop for a fixed quantity while the two are exchanged. The planner asks for a replacement; how to do it safely on one exchange stays in that exchange's adapter.

## Several accounts, one decision

Opening a trade on several accounts writes every member's plan in **one** database transaction, or none of them. From then on each account executes alone. One account can be rejected while another fills, and the terminal reports exactly that. It never sends a reverse trade to hide a partial result.

Closing everything works the same way: one transaction writes the close into every plan, and each position then closes by itself.

## Positions opened elsewhere

A position opened in the exchange's app gets a plan as well, so it can be managed like any other. Its existing stop and targets stay external until the user edits them, at which point the edit takes the orders over.

## What must always hold

The project keeps a short list of invariants that bind every change:

| Invariant | Simulation | Production |
| --- | --- | --- |
| At most one create is sent per client order ID | ✓ | |
| An order is sent only after its intent is durable | ✓ | |
| An unknown outcome is resolved by observation, never by sending again | ✓ | |
| Once quiet, every displayed position and order equals the exchange | ✓ | ✓ |
| Once quiet, an open position with a stop has exactly one protection owner | ✓ | ✓ |
| No protective order outlives its position | ✓ | ✓ |
| Every accepted intent converges, or ends in a visible failure within a bounded time | ✓ | |
| A restart at any point preserves all of the above | ✓ | |

[The simulation](simulation.md) checks them after every scenario. In production, a background check compares the terminal with the exchange every few minutes. It reports a difference only after seeing it twice in a row, and it never repairs anything: a disagreement is a defect to fix, not a state to paper over.

## What it costs

- **Commands finish later than their reply.** The client has to show "applying" and follow the plan's status. An HTTP success is not the end.
- **Every venue difference has to become a fact or a capability.** The planner can only reason about what adapters report truthfully.
- **Each send costs a commit.** The log row is written before the order leaves. Protection is worth a few milliseconds.

In return, there is one place that decides what to send, one recovery path, and one description of a position that a person can read.
