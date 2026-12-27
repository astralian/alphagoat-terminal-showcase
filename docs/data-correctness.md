# Data correctness: ownership, precision, and completeness

[Overview](../README.md) · [Trading engine](trading-engine.md) · [Entry-sizing example](../examples/README.md)

A financial number can be wrong in three ways. It can be calculated imprecisely, it can belong to a different trade, or it can be correct for the records at hand while some records are missing. Each needs its own defense.

## What each source can prove

| Data | Authority | Consequence |
| --- | --- | --- |
| Balances, positions, orders, exchange settings | The exchange, as accepted by the account runtime | A failed read never turns into "no position". |
| Plans and the commands that wrote them | PostgreSQL | A restart knows what was asked for. |
| Orders the server sent | The action log in PostgreSQL | Ownership of an order is a stored fact, not a guess. |
| Fills, income, and unread intervals | PostgreSQL, after validated reads | History can say what it does not know. |
| The terminal view | Computed in memory | It is never stored and never authorizes a trade. |
| Drafts, selected tabs, unsent input | The client | Kept for the user, never mistaken for state. |

## Decimal strings at every boundary

Prices, quantities, and amounts travel as decimal strings in JSON, in the database contract, and between packages. Arithmetic uses explicit decimals. Formatting is the last step and never feeds back into a calculation.

A decimal library alone does not settle precision. In the [runnable sizing example](../examples/risk-based-entry/README.md#decisions-that-matter), risk allocations must sum to exactly 100%, and an order's notional is an exact product of quantity, price, and contract size. The helpers there derive enough precision for sums and finite products. Division and rounding to an exchange's quantity step are separate policies.

Exchange rules matter as much as arithmetic. Market and limit orders can have different steps, minimums, and contract sizes. A client estimate is useful while typing, and the server validates again against current rules.

## The history ledger

History is a plane of its own. It reads the stored facts, writes its own tables in its own transactions, and cannot delay or fail a trade.

- **Fills are append-only** and identified by the exchange's own execution ID, so reading the same interval twice changes nothing.
- **A trade is a segment**: from the moment exposure leaves zero to the moment it returns to zero, per account, market, and side. Reopening the same market starts a new segment.
- **A segment belongs to a plan** through the orders that opened it. Two trades are never joined because their times or symbols look alike.
- **Income has its own lane.** Fees, funding, and realized results arrive later than fills. A segment shows its known facts and marks its result as pending until they are in. An exchange that publishes no funding history is a different case: the values that depend on it are marked as unavailable, because waiting would never end. If the exchange later corrects a record, its version replaces the earlier one.
- **A note belongs to the fill that closed the trade.** Segments are derived and can be derived again. What the trader wrote about one, a text and tags, is therefore stored beside the facts and finds its trade again.

The server counts results by coin, side, weekday, and tag over every trade of the chosen period, not over the rows a page has loaded. The CSV export reads the same rows and writes the booked amounts without rounding.

## Rows do not prove complete history

A table with fills does not say whether any are missing. A private stream can drop an event while the server is restarting, and nothing in the remaining rows reveals it.

The ledger therefore stores the opposite fact as well: **intervals it has not read**. An interval is opened before the events of a new private connection are accepted, so a crash at any point leaves it open. Only a completed re-read from the exchange closes it.

Some intervals can never be read again, because exchanges keep executions for a limited time. The ledger remembers those too. A trade that lived through one is shown as having incomplete executions, not with a total that silently leaves something out.

## What the price did around a trade

The chart of a closed trade also says how far the price went against it, how far for it, and how far it would have gone after the exit, all in R. The last one is followed only until the price touches the original stop, because a trade held longer would have ended there.

These numbers describe the market and not the trade, so they are kept apart: no statistic and no result includes them. A price that the exchange does not deliver in time stays empty.

## Say "unknown" when it is unknown

Unavailable is not zero, in the contracts as well as on the screen. Types distinguish a confirmed amount, a pending one, and one that cannot be determined, and the interface shows a dash where there is no number to show.

Results in different settlement currencies are never added together. Statistics and the balance curve are kept per currency.

## Two kinds of R

Traders measure results in units of the initial risk, R. A live position and a closed trade answer different questions, so they use different definitions, and both are written down:

- **Live R** measures price movement: the distance from the average entry, divided by the distance from the average entry to the stop the position was sized with. Closing a part, moving the stop, or moving it to entry changes nothing. Only an increase does, because it is a new risk decision with a stop of its own: once the exchange has taken that order, its stop becomes the measure, unless it would close the position in profit.
- **Realized R** measures money: the net result divided by the amount that was at risk when the trade was opened. That amount is fixed at entry and never recalculated.

## Migrations

Applied migrations must form an exact prefix of the checked-in list, including their checksums. One transaction under an advisory lock verifies and applies them. A changed file or a partially applied list stops the process before it starts.

A release refuses to run on a database written by a newer data version. Going back to older code is therefore a new release that can read the current data, not a switch to an old image.

## What it costs

Tracking unread intervals, keeping identities exact, and modeling "pending" separately from "zero" all take more design than storing the latest JSON. In return, the question "can I trust this number?" has an answer in the data.
