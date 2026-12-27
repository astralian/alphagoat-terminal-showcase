# Case study: recovering a trade after a lost response

[Overview](../README.md) · [Trading engine](trading-engine.md) · [Data correctness](data-correctness.md)

A trader presses **Long**. Somewhere on the way back, a response disappears. From the outside every version of this failure looks the same: a spinner, then a timeout. Pressing the button again might open the position twice.

A response can be lost in two places, and they need different answers.

## The exchange's reply is lost

The server sent the order. The exchange accepted it, but the connection dropped before the answer arrived.

```mermaid
sequenceDiagram
    participant W as Client
    participant S as Server
    participant D as PostgreSQL
    participant E as Exchange

    W->>S: Open LONG (command ID)
    S->>D: Commit plan version 1
    S-->>W: Stored, version 1
    S->>D: Commit the action row (client order ID)
    S->>E: Create order
    Note over S,E: Accepted, but the reply is lost
    S->>D: Record: sent, no reply
    loop Until found, or the deadline
        S->>E: Look up the client order ID
    end
    E-->>S: The order and its fill
    S->>D: Record: observed
    S->>E: Place the stop, then the targets
    S-->>W: Plan status: applied
```

The order ID was computed and stored before the send, so there is something exact to ask about. The server asks until the order appears or a deadline passes. It never sends that ID again.

The diagram shows the slow way. Often a private event reports the fill before any lookup does, and the first stop goes out on that report, whichever way it arrives.

### When does "not found" mean "never happened"?

A lookup that finds nothing proves nothing by itself: the request may still be on its way. Whether it can ever prove something depends on the exchange.

Every connected exchange rejects a signed request that arrives after its validity window. There is therefore a moment after which the original request can no longer take effect, and if the order is still missing then, its absence is a fact. The wait counts from the creation of the action row: two seconds for the send, the window itself, one second for a clock that runs ahead, and 17 seconds as a margin for the exchange's own delays.

| Exchange | Validity window | A missing order is a fact after |
| --- | --- | --- |
| Bybit | 5 s | 25 s |
| Binance, Hyperliquid | 10 s | 30 s |
| BloFin, Bitunix | 60 s | 80 s |

An exchange without such a promise would never give that certainty. The engine still has an answer for it: the leg stays **unknown**, is shown as unknown, and only an explicit retry by the user creates a new order under a new ID.

| What the server knows | What it does |
| --- | --- |
| The exchange refused the order | Records the refusal and shows the reason. An entry ends there. A Hard Stop is [placed again until it stands](trading-engine.md#a-stop-has-to-stand). |
| The request provably had no effect: it never left the server, or the exchange was busy | Tries again by itself, with growing pauses, for five minutes at most. After a rate limit it tries three times at most. |
| No reply, and the order is found | Continues as if the reply had arrived. |
| No reply, not found, and the request can no longer take effect | An entry ends as not executed and is never repeated by the server. A Hard Stop is placed again under a new ID. A target is shown as not placed and waits for the user. |
| No reply, not found, and the exchange gives no such guarantee | Keeps the order unknown and visible, and keeps watching for a late appearance. |

In none of these cases does the server repeat an order whose outcome it cannot prove.

## The server's reply is lost

Now the other side: the command reached the server, or perhaps it did not, and the phone lost its connection in a lift. The client does not know whether the plan was written.

Every command carries an ID chosen by the client. A plan remembers the commands that wrote it, so delivering the same command twice writes it once. That solves duplicates, but not the question the user has: did it happen?

Asking "do you know command X?" has a race. The answer may be "no" while the original request is still travelling, and it can arrive a second later. So the client does not ask. It **seals** the ID.

```mermaid
sequenceDiagram
    participant W as Client
    participant S as Server
    participant D as PostgreSQL

    W-xS: Move the stop (command 7f3…)
    Note over W: No reply
    W->>S: Seal command 7f3…
    S->>D: Lock the account
    alt The command was written
        D-->>S: Plan version 8
        S-->>W: Written, follow version 8
    else It was not
        S->>D: Store the seal
        S-->>W: Not written, and it never will be
        Note over S,D: A late copy of the command is refused
    end
```

The seal takes the same lock as every plan write, so there is no moment in between. Either the command is already there, or it can never be written. Both answers are final. After "not written", the user can safely try again.

There is one honest exception. A plan remembers the last 32 commands that wrote it. If that memory is full, the absence of an ID proves nothing, and the answer is "unresolved" instead of a guess. The ID is sealed all the same.

## Showing the result

Neither reply tells the user that the trade is done. Completion comes only from the plan's status in the published view, which names each recent command:

| Status | Meaning |
| --- | --- |
| Applying | The plan holds the change, and the exchange does not match it yet. |
| Applied | The exchange's facts match what the command asked for. |
| Failed | The exchange refused it, or it provably did not happen. |
| Unresolved | The outcome could not be proven either way. |

The status is computed from stored plans, the action log, and current facts. A restart of the server, a reload of the page, or a second device all arrive at the same answer, and no client keeps a private journal of what it was waiting for.

## Scope: Close All

Closing everything shows why the target matters. The command writes a close into the plan of every position that is open at that moment and removes the legs of every pending setup, in one transaction.

If a pending order fills while its cancel is on the way, the new position belongs to that same plan, whose desired state is "nothing", so it is closed too. A position the user opens on the same market a minute later has a plan of its own, and the old command has no hold on it.

## What this costs

Every send waits for a database commit, every uncertain order costs a bounded series of lookups, and every command needs a status the user can read. The alternative is a terminal that is fast until the day it opens a position twice.
