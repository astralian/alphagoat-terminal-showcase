# Real-time clients: current views without a second trading engine

[Overview](../README.md) · [Command recovery](command-recovery.md) · [Code example](../examples/README.md)

The interface must stay responsive while it shows state that changes on its own. A user trades in the exchange's app, loses the connection, switches accounts, or takes a phone out of a pocket after an hour. Drawing whichever message arrived last is not enough.

## One connection, many narrow readers

Each platform creates one HTTP transport and one socket owner from the same portable code. The socket carries demand: which accounts and markets are visible, and which candles the chart needs. The server sends only that.

Components subscribe to the few values they draw. A price change in one market does not re-render another market's card.

Every session and account selection has a generation. A response from a retired generation is dropped, so switching accounts is a correctness boundary and not only a change of route.

## Structure and prices must agree

The server publishes two kinds of updates. A **terminal view** describes the structure: positions, orders, plans, and balances at one revision. A **valuation** carries numbers that move with prices, calculated for one exact revision.

A valuation for revision 7 cannot be applied to revision 8, because a position may have closed in between.

## Walkthrough: a late valuation after a position change

The terminal shows an open position at revision 7, and a price update calculates balances for it. Before the browser applies the update, the position closes and revision 8 arrives. Applying the queued valuation would combine the new list of positions with balances that still include the old one.

| Event | Terminal state | Required behavior |
| --- | --- | --- |
| A valuation for revision 7 arrives | Revision 7, READY | Queue the renderer callback. |
| A newer view arrives | Revision 8, READY | Adopt the new positions. |
| The queued callback runs | Revision 8, READY | Discard the valuation before either store changes. |

The check has to happen when the callback **runs**, not when it is queued. This is the core of `commitValuationBatch` in `packages/client`:

```ts
const terminalState = terminalStore.getState();
const view = terminalState.views[batch.accountId];
if (
  !selectTerminalValuationCurrent(terminalState, batch.accountId) ||
  view?.status !== "READY" ||
  view.revision !== batch.revision
)
  return;
const accepted = marketStore
  .getState()
  .applyReadyValuationFrames(batch.accountId, batch.marketFrames, batch.revision);
// Renderer batching does not hide vanilla subscribers. A reentrant readiness change or
// market invalidation must prevent the old coordinated balance from advancing.
if (!accepted || terminalStore.getState() !== terminalState) return;
terminalState.applyValuationBalance(batch.balanceFrame);
```

The last check covers a second ordering problem. Updating the market store notifies its subscribers synchronously, and one of them may change the terminal's readiness. The captured state is then no longer current, and the balance must not advance.

The regression test queues the callback, advances the revision, and only then runs it, and expects both stores to be untouched. A related case changes readiness from inside a subscriber. Neither test depends on a frame or a delay.

## Delivering prices without waiting or flooding

Prices arrive in uneven bursts: nothing for a moment, then several symbols within a few milliseconds. A publisher has to limit how often it sends without letting a fresh price sit in a buffer.

The first version published on a fixed cadence of about a second. The load was predictable, but a price that arrived just after a tick waited for the next one.

The current version reacts to arrival. The first price of a burst starts a 50 ms window that gathers its neighbours, and everything gathered goes out together. Each symbol then has to let most of the cadence pass before it is sent again, so the number of messages stays the same.

Both versions were run side by side on 150 seconds of live prices for seven markets:

| | Fixed cadence | On arrival |
| --- | --- | --- |
| Wait before sending, 95th percentile | 973 ms | 51 ms |
| Publications per second | same | same |

The improvement came from moving the wait, not from sending more.

## Knowing whether the connection is alive

An open socket says little. A phone that changes networks can hold a socket that looks connected and delivers nothing.

The client sends a probe every five seconds and treats an answer as proof for ten. While proof is fresh, commands are allowed. When it expires, the client first verifies the same socket, which is cheaper than replacing it, and opens a new one only if that fails. Streams then resume from a fresh snapshot.

During all this the last view stays on screen. Values that can no longer be confirmed are held back, commands are disabled, and drafts are kept. The loading skeleton appears only when there is nothing valid to show.

## Completion follows the plan

A command is done when the plan's status says so, not when its request returns. The client remembers the command ID, shows the action as applying, and follows the published status. If the request itself gets no answer, the client [seals the ID](command-recovery.md#the-servers-reply-is-lost) and learns for certain whether it was written.

Clients keep no journal of pending commands. After a reload, the status is in the first view they receive.

## Charts

The chart of a selected market is drawn from a cached window when there is one and confirmed against the server right after. The first load brings 1,000 candles, and scrolling back fetches more in pages. Once the visible chart is current, the client prepares the other timeframes of that market in idle moments, so changing the timeframe usually needs no wait.

Web and native draw with the same Lightweight Charts primitives from `packages/chart-renderer`. Native hosts them in an isolated DOM surface and keeps scrolling, gestures, and navigation on its own side.

## What is shared and what is not

Web and native share transport, stores, command completion, the goal plan, and financial presentation. Each app owns navigation, storage, gestures, and its lifecycle: a browser tab that goes to the background and a phone that suspends an app are different events with different rules.

Sharing logic removes duplicated behavior. It does not prove identical rendering, so each platform is still qualified on its own.
