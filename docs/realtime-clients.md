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
if (terminalState.accountReadiness[batch.accountId]?.pendingRecoveryValuation)
  completeRecoveryValuation(terminalStore, marketStore, view);
```

The check before the balance covers a second ordering problem. Updating the market store notifies its subscribers synchronously, and one of them may change the terminal's readiness. The captured state is then no longer current, and the balance must not advance. The last two lines finish a reconnect: an account that waited for its first current prices is complete once they are applied.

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

Some moments say more than a timer. After a change of network the answer has two and a half seconds to arrive before the socket is replaced. A phone that wakes up 45 seconds or more after the last answer does not ask at all and replaces it at once. Failed attempts are repeated with pauses that end at ten seconds, or at about one second while a release is being deployed.

During all this the last view stays on screen. Commands are disabled, and drafts are kept. An old number must not pass for a current one, so after 30 seconds without a message the loading skeleton takes its place.

## Completion follows the plan

A command is done when the plan's status says so, not when its request returns. The client remembers the command ID, shows the action as applying, and follows the published status. If the request itself gets no answer, the client [seals the ID](command-recovery.md#the-servers-reply-is-lost) and learns for certain whether it was written.

Clients keep no journal of pending commands. After a reload, the status is in the first view they receive.

## Charts

A chart shows the past, so it is tempting to draw a kept window at once and correct it a moment later. The terminal did that first. On a volatile market the correction was visible: the candles jumped under the reader's eyes. Now a chart is drawn only from a read that is at most two seconds old. A kept window makes that read shorter and is never shown before it. The first read brings 1,000 candles, scrolling back adds pages of 500, and a chart holds 2,000 at most.

The price line, its label, and the candle that is still forming follow the Mark price, the one that decides about stops and results on the cards. Finished candles keep their traded prices. A chart that ended a few ticks away from the card beside it would make both look wrong.

Two dotted lines mark the highest and the lowest price in view and follow the chart as it moves. Entries are marked with arrows, and filled targets and partial closes with check marks. A closed trade can be opened from the history on the candles of its own time, with the same marks.

Other markets can be drawn over the candles: BTC, the shares of BTC and USDT in the crypto market, the US Dollar Index, the S&P 500, or the open market priced in BTC. Their prices have nothing in common with the price on the axis, so every line has a scale of its own. That makes direction comparable and size meaningless. Only the last value of each line stands beside the axis, with a dotted line that carries it across the chart. A line reads its data only while it is switched on, and its candles never take the place of the ones that the chart itself needs.

Web and native draw with the same Lightweight Charts primitives from `packages/chart-renderer`. Native hosts them in an isolated DOM surface and keeps scrolling, gestures, and navigation on its own side.

## The first screen

A client that starts knows which account it is going to show, so it says so in its very first request. If the server has that account ready, the answer already holds its latest view, and the screen fills before the socket has opened.

That view is a picture and nothing more. It is shown for thirty seconds at most, no command is allowed on it, and the account is taken over from the socket exactly as after a reconnect. The shortcut saves a round trip and adds no second way for state to arrive.

## Opening the page

The web terminal opens from the browser's own storage. A service worker keeps the page and its files for one release at a time, so a repeated visit starts to draw before the network has answered. It keeps files only: no API answer, no account, and no credential is ever stored there.

The price is a known one. The first visit after a release can show the previous version once, while the new one is fetched for the next visit. The worker can also be switched off by a release, because a worker that cannot be removed is a defect that outlives its fix.

## Updating an installed app

A web page is as new as its last visit. An app on a phone is as old as its last installation, and the two have to speak the same protocol.

The iPhone app therefore takes its JavaScript and pictures over the air, from the terminal's own address, and every [release](delivery-and-verification.md#the-apps) carries the update. Three rules keep that safe:

- **Only the project can write one.** The update is signed, and the app holds the certificate. The signing key never reaches the server or the repository.
- **Only a matching app gets one.** An update names a fingerprint of the native code that it was built for. An app with other native code is never offered it and needs a new installation.
- **Never in the middle of something.** A downloaded update starts with the next launch, or when the user returns after ten minutes and no form holds input. An app that the server refuses as too old is the exception: it can no longer trade, so it updates at once.

An update that fails before its first picture is not started again, and the app returns to the one before it.

## What is shared and what is not

Web and native share transport, stores, command completion, the goal plan, and financial presentation. Each app owns navigation, storage, gestures, and its lifecycle: a browser tab that goes to the background and a phone that suspends an app are different events with different rules.

Sharing logic removes duplicated behavior. It does not prove identical rendering, so each platform is still qualified on its own.

[The macOS app](macos-app.md) takes the opposite way: it shares no code, receives texts that are ready to draw, and shows the web terminal in a window.
