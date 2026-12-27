# Backend architecture

[Overview](../README.md) · [Trading engine](trading-engine.md) · [System boundaries](architecture.md)

The backend combines an ordinary API with long-lived account runtimes. A request lasts milliseconds. Exchange subscriptions, Soft Stops, unfinished plans, and history collection continue whether or not a browser is open.

Both live in one Node.js process, with a clear line between handling requests and owning lifecycles.

## Organized by feature

```text
apps/server/src/
  accounts/       Metadata, credentials, and connection changes
  account-state/  Reading account sources, fill coverage, refresh scheduling
  admin/          Console overview, read-only runtime views, user administration
  auth/ access/   Sessions, assurance, connected apps, socket admission, plans, and roles
  registration/   Invitations and sign-up admission
  balance/        Account valuation and balance presentation
  communities/    The communities a P&L flyer can show
  db/             Schema, migrations, and database composition
  demo/           Public demo workspace and its admission
  exchanges/      Normalized interfaces, venue adapters, the simulated venue
  goal-plans/     Daily goal plans
  health/ http/   Health checks and HTTP error responses
  history/        The history ledger, performance summaries, notes, and trade sources
  invariants/     Comparison of published state with the exchange
  market/         Catalogs, tickers, favorites, candles, and subscriptions
  monitoring/ diagnostics/ logging/
                  Metrics, runtime diagnostics, and structured logs
  notifications/  Outbox, inbox, and live delivery
  orders/ positions/ protection/
                  Commands and calculations for orders, positions, and stops
  presets/        Reusable allocation presets
  runtime/        Account ownership, connections, acceptance, and publication
  signals/        Signal parsing, caching, and cooldown
  trading-plan/   Versioned plans, the planner, and the reconciler
  app.ts          Fastify composition
```

These are product boundaries. A feature can keep its queries, calculations, and command preparation in one place.

## Composition and ownership

```mermaid
flowchart TB
    App[Application composition] --> Runtime[Runtime: account registry]
    App --> Persistence[PositionPersistence]
    App --> Market[MarketHub]
    App --> Outbox[Notification outbox]
    Runtime --> Session[AccountSession per account]
    Session --> Source[AccountSourceSync]
    Session --> Commit[AccountSessionSourceRefreshCommit]
    Session --> Reconciler[AccountReconciler]
    Session --> Mutations[AccountSessionExchangeMutations]
    Session --> Income[AccountIncomeRefresh]
    Session --> Transport[AccountTransportLifecycle]
    Session --> Projection[AccountTerminalProjection]
```

| Owner | Responsibility |
| --- | --- |
| `Runtime` | Map accounts to sessions, start and retire them. |
| `AccountSession` | Hold the accepted state of one account and decide when it is ready. |
| `AccountSourceSync` | Read the needed scope: a full account, the open state, or one entry. Balance has its own lane. |
| `AccountSessionSourceRefreshCommit` | Prepare a candidate state and commit it under the account's fences. |
| `AccountReconciler` | Run the [planner](trading-engine.md) for each symbol and carry out its actions. |
| `AccountSessionExchangeMutations` | The only way to change anything on the exchange. Every call is fenced by the current authority and connection. |
| `AccountIncomeRefresh` | Collect fees, funding, and realized results in an independent lane. |
| `AccountTransportLifecycle` | Own private connections and clean up the ones they replace. |
| `AccountTerminalProjection` | Build the view that clients render and give it a revision. |
| `PositionPersistence` | Own position transactions across the process. |
| `MarketHub` | Share normalized public data and route it to its consumers. |

A session runs only as much as its account needs. An account with open exposure keeps its streams and rules running with no browser attached. An empty account that nobody is looking at holds no connection at all.

## Follow an entry through the server

1. **Authenticate and decode.** The route checks the session, the account's owner, and a strict request shape.
2. **Validate.** The feature checks the setup against the current instrument, the account's margin, and the exchange's order rules, and calculates the quantities.
3. **Write the plan.** One transaction stores version 1 of the plan together with the command's ID. The HTTP reply goes out here.
4. **Plan.** The reconciler sees a plan with an entry and an exchange without one, and returns a create.
5. **Send.** The action row is committed, then the order goes out.
6. **Observe.** A private event or a read shows the order and its fill. The planner now finds the stop and the targets missing and creates them, the stop first.
7. **Publish.** A new view revision shows the position, its protection, and the command as applied.

For an entry on several accounts, step 3 writes every plan in one transaction, and steps 4 to 7 run per account.

## Reading without blocking

A full account read takes several requests. If everything waited in one queue, a background read would delay a close. `AccountSourceSync` keeps separate lanes by urgency and scope, and results go through one acceptance step that checks whether they are still valid.

A result is discarded when its connection has been replaced, or when an order was sent or cancelled after the read began. Cancellation frees resources where a provider supports it, but a late callback must still fail its own check when a provider ignores cancellation.

A partial re-read marks only its own symbols as reconciling. The rest of the account stays usable.

## The exchange boundary

Adapters translate provider payloads into one normalized contract. Symbols, endpoint quirks, and wire formats stay inside. Differences that matter to the product stay visible as declared capabilities: whether a position stop covers later fills, whether a limit order can be amended in place, and how long a signed request stays valid.

Binance has one request scheduler for the whole process. It separates control, interactive, and background work, keeps capacity in reserve for control requests such as closes and stops, and tightens its limits when the exchange reports pressure. Provider feedback can only lower the limits. A caller's timeout does not release a slot while the request is still running.

Reads that any user can multiply, such as candles, share only half of each allowance, so their number cannot delay the reads of an account. The candles of a Soft Stop are protection and keep all of it.

The scheduler decides when a request goes out. It never decides to send one again.

## Public data

Public streams belong to shared scopes without credentials. The hub normalizes each batch once and looks up interested consumers by symbol. Streams open on demand: the symbols somebody holds or looks at, not the whole market. The favorite tickers of a user have room of their own in a subscription, so a long list of them never takes the live price away from a card.

One user cannot make this expensive for the others. A client that changes its markets and charts too quickly is slowed down, and only its latest choice is carried out. Nothing is refused, and trading commands never pass through that limit.

Exchanges do not agree on where a long candle begins. Binance counts the 3-day candles of each market from a different day, and even the Mark price and the traded candles of one market can differ. The terminal begins them at every multiple of three days since the Unix epoch and builds those of Binance and Bybit from daily candles. Otherwise a Soft Stop on that timeframe would wait for a close that never comes.

Some of the lines that a chart can [draw over its candles](realtime-clients.md#charts) are listed by no exchange, so the server works them out:

- **The shares of BTC and USDT in the crypto market** come from the prices of the exchange and from the supply of coins that CoinGecko and DefiLlama report. They are an estimate.
- **The US Dollar Index** follows its published formula. The large currencies come from contracts that trade around the clock, the others and all earlier days from the daily reference rates of the European Central Bank.
- **The S&P 500** is its licensed contract on Hyperliquid, so its line begins with that contract. A coin that happens to be called SPX on another exchange is never taken for it.

They are read only while a chart shows them, at the lowest priority of the request budget, and they never reach a financial calculation. If a source fails, the chart goes on without the line.

When updates arrive faster than they are useful, the newest value wins. [Real-time clients](realtime-clients.md#delivering-prices-without-waiting-or-flooding) describes how prices are paced.

## The view is computed, never stored

The terminal view is a projection of the account's accepted state, held in memory. Its revision combines the generation of the current runtime with a counter, so every view published after a restart is newer than any view from before, and no stored snapshot is needed to keep the order.

Ready means that positions, orders, and balances are current. It does not wait for old trades or past fees to be collected, which can take much longer and are shown with their own state.

## A second, narrower stream

The macOS app does not read the terminal view. It follows the **account monitor**, a socket of its own with its own protocol version. Every message holds the whole list of the user's accounts, each with its balance card as finished texts and tones, and the trading events that no open terminal shows.

The card's rules live in the shared domain package, so the web, the phone, and this stream apply the same ones. A change of the terminal's protocol does not touch an app that somebody installed months ago.

## Notifications come from facts

A trading notification is never sent from the code that performed an action. Plan writes and order outcomes insert a change record in the same transaction as the change itself. One outbox reads those records in commit order, derives the notification, and advances its cursor in the transaction that writes the inbox entry.

Each cause is therefore reported exactly once, a restart replays nothing, and a delivery failure cannot affect a trade.

Several open terminals do not all announce one event. The server lets a single one show it, the one the user is working in. While none does, the important events also go to the user's connected apps.

## Startup, reconnect, and shutdown

**Startup** loads open plans and reads the exchange. Unfinished work needs no special recovery: the reconciler runs, compares, and continues.

An account whose key the exchange no longer accepts counts as settled. It shows the refusal, and one revoked key does not keep the service closed for everybody else.

**Reconnect** retires the old connection, closes its resources, and reads the account again. Streams resume from a fresh snapshot, because a missed event cannot be detected from the stream alone.

**Shutdown** stops accepting commands, lets sends in progress finish, and proves that every resource has closed. Deployment relies on that proof before a successor starts.

A failure in one account stays in that account. The process ends itself only when it can no longer prove who owns the exchange.

## Authentication, administration, and parsing

HTTP uses database-backed sessions. The terminal's socket is admitted by a one-time ticket, and revoking a session closes its sockets. [The macOS app](macos-app.md) has a key of its own instead. The key reads the account monitor and opens one session for the terminal's pages, and the user can see the app and disconnect it among the connected apps. Connecting an app and other sensitive actions require a fresh proof, such as a passkey or a TOTP code, on top of the session.

The terminal needs an exchange key that can trade and nothing more. Binance and Bybit show what a key may do, so one that can also withdraw is refused there before it is stored. BloFin and Bitunix do not show it, and the user is asked to keep that permission off. A key that was stored earlier is asked the same question again, and the terminal warns if it may withdraw or is not bound to an address.

Administrative views are read-only towards trading. They show current and last-known state as different things and offer no second way to place an order. The console opens on an overview of the product and of what needs a look, and an audit log keeps what administrators changed, with the name of the user, invite, or community it was about.

Signal parsing is isolated from all of the above. It has its own cache, request history, and per-user cooldown. Its short admission transaction ends before the provider is called, and a parser outage stops nothing but parsing.
