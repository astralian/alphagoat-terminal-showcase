# The trading engine: a plan, the facts, and a reconciler

[Overview](../README.md) · [Command recovery](command-recovery.md) · [Simulation](simulation.md)

A position in the terminal is more than a quantity. It has an entry, perhaps additional entries, a stop, several targets, and rules such as "move the stop to entry after the first target". Most of these exist as separate orders on an exchange that can accept, reject, fill, or expire each one independently.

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
  rule         move the stop to entry after tp:1
```

Every change writes the next version in one database transaction with an expected-version check. If two edits by the user race, one of them commits and the other is told about the conflict. A server rule never gets in the user's way: if it wrote the plan in the meantime, the edit still applies, and the user's value replaces what the rule wrote to the same part. A leg's revision is the version that last changed it, so editing one target does not touch the others.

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
const closes = (action: Action) => action.type === "CREATE" && action.leg.kind === "CLOSE";
const rank = (action: Action) => dispatchRank(action, facts.openOrders);
// A close goes out before the cancels its exit also needs: the position is flat sooner.
return [
  ...planned.observations,
  ...creates.filter(closes),
  ...cancellations(planned.context, ending),
  ...creates.filter((action) => !closes(action)).sort((a, b) => rank(a) - rank(b)),
];
```

The rank puts the Hard Stop first, so a position is never protected later than its profit is taken. Targets that shrink come next, and new targets after them: an exchange refuses an order that would close more than the position holds, so a new target fits only once the others have given up their share.

Because the decision is pure, hundreds of situations can be written as plain tests: these legs, these facts, this log, these actions.

## Every order has an identity before it exists

The client order ID is computed from the plan, the leg, and the leg's revision. The same intent always produces the same ID, and a changed leg always produces a new one.

Before an order is sent, a row with that ID is committed to the action log. The row is the only proof that the terminal owns the order. An order on the exchange that merely looks like one of ours is never adopted by its price, its size, or its name.

One exchange forces an exception. Bitunix takes no client ID for a stop, so a stop whose reply was lost there is recognized by its order number or, failing that, by its trigger price among the stops that nobody owns.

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

The same order can leave the facts again, and that is just as ambiguous. It may have filled, it may have been cancelled, or the list of open orders may simply be older than the order. Several parts of the server used to answer this question, each from what it happened to know. Now an owned order that the facts do not show is in exactly one state: resting, being asked about, ended, or never explained. Only the loop of its symbol writes that state, from the answers of lookups, and the planner, the view, and the commands all read it.

## Server rules write plans too

Some changes come from the market rather than the user. They use the same path:

| Rule | Trigger | What it writes |
| --- | --- | --- |
| Soft Stop | A Mark price candle closes at the level or beyond it | A full close, repeated with growing pauses until the position is flat |
| Stop to entry | The chosen target fills | A new stop price |
| Setup that cancels itself | The price reaches the chosen target before the entry has filled, or the chosen time passes | No entry and no additional entries. The stop stays for an entry that fills before its cancel arrives |
| End of the additional entries | The first target fills | No additional entries that were placed before that fill. One the user adds later stays |
| Target size | The position grows or shrinks | Amended target quantities, in place where the exchange allows it |
| Stop coverage | The open quantity changes | A stop that covers the whole position |
| Restored target | The exchange expires a target order | The same target with a new revision, three times at most until the position is reduced again |
| Adopted edit | The user moves an order in the exchange's app | The plan takes over the new value |

The server watches the candles of a Soft Stop itself, whether or not a terminal is open, and after a restart it judges every candle it missed. Hyperliquid publishes no Mark price candles. There the server builds them from the live Mark price and falls back to traded candles only for the time it was not watching.

A rule writes with the same expected-version check as a user. If the user edits the plan at the same moment, the user's write wins and the rule looks again on the next pass.

A rule's result can also stop being true. A position whose stop moved to entry carries no risk, until an increase moves the average entry past that stop. From then on it is no longer shown as risk-free.

## Replacing a stop without a gap

Moving a stop by cancelling it and placing a new one leaves the position unprotected in between, and for good if the second step fails. The engine places the new stop first and cancels the old one only after the new one is accepted.

Exchanges make this harder than it sounds. Binance admits only one "close the whole position" stop per side, so a new one is refused while the old one rests. The adapter bridges that gap with a stop for a fixed quantity while the two are exchanged. The other exchanges accept both stops at once and need no bridge. The planner asks for a replacement; how to do it safely on one exchange stays in that exchange's adapter.

## A stop has to stand

Protection is the one thing the engine does not give up on. Three rules follow from that:

- **It is sent early.** Where a stop covers the whole position, it goes out on the first report of a fill, before the position itself has been read. Elsewhere it has a fixed quantity that follows the open one.
- **It is sent again.** A Hard Stop that the exchange refused, or that provably never arrived, is placed again under a new ID until it stands: at once, then with pauses that grow from half a second to a minute, and without a last attempt. The user hears about it when it has been refused for three seconds, or is still missing after a minute.
- **It is carried out when it is too late to place it.** If the price has already passed the level, a stop there would be refused, so the engine closes the position at market.

A full close has no last attempt either. Its plan holds until the position is flat, and it then also cancels the orders on that side which could only have reduced the position, including those the terminal did not place.

## A decision can be replayed

A pure planner has a second use. Every answer that a pass acts on is stored with everything it was answered from: the plan version, the facts, and the log. A question such as "why was this target sent twice?" can then be put to any build, and the case becomes a planner test.

The recording never gets in the way of a trade. A pass only hands the decision over, and it is written a second later, outside every trading transaction. An answer that says nothing new is left out, and a plan keeps its latest 200 decisions for two weeks. They hold sizes and prices, so they stay in the database and never reach the logs.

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

[The simulation](simulation.md) checks them after every scenario. In production, a background check compares the terminal with the exchange every five minutes. It also looks for a planned Hard Stop that exists nowhere. It reports a difference only after seeing it twice in a row, and it never repairs anything: a disagreement is a defect to fix, not a state to paper over.

## What it costs

- **Commands finish later than their reply.** The client has to show "applying" and follow the plan's status. An HTTP success is not the end.
- **Every venue difference has to become a fact or a capability.** The planner can only reason about what adapters report truthfully.
- **Each send costs a commit.** The log row is written before the order leaves. Protection is worth a few milliseconds.

In return, there is one place that decides what to send, one recovery path, and one description of a position that a person can read.
