# Backend architecture

[Overview](../README.md) · [Trading engine](trading-engine.md) · [System boundaries](architecture.md)

The backend combines an ordinary API with long-lived account runtimes. A request lasts milliseconds. Exchange subscriptions, Soft Stops, unfinished plans, and history collection continue whether or not a browser is open.

Both live in one Node.js process, with a clear line between handling requests and owning lifecycles.

## Organized by feature

```text
apps/server/src/
  accounts/       Metadata, credentials, and connection changes
  account-state/  Reading account sources, fill coverage, refresh scheduling
  auth/ access/   Sessions, assurance, socket admission, plans, and roles
  registration/   Invitations and sign-up admission
  balance/        Account valuation and balance presentation
  db/             Schema, migrations, and database composition
  demo/           Public demo workspace and its admission
  exchanges/      Normalized interfaces, venue adapters, the simulated venue
  goal-plans/     Daily goal plans
  history/        The history ledger and performance summaries
  invariants/     Comparison of published state with the exchange
  market/         Catalogs, tickers, candles, and subscriptions
  monitoring/     Metrics and runtime diagnostics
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
    Session --> Commit[AccountCommitOrchestrator]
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
| `AccountCommitOrchestrator` | Prepare a candidate state and commit it under the account's fences. |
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

Adapters translate provider payloads into one normalized contract. Symbols, endpoint quirks, and wire formats stay inside. Differences that matter to the product stay visible as declared capabilities: whether a position stop covers later fills, whether a limit order can be amended in place, how long a signed request stays valid, and whether a conditional order accepts a client ID.

Binance has one request scheduler for the whole process. It separates control, interactive, and background work, keeps capacity in reserve for control requests such as closes and stops, and tightens its limits when the exchange reports pressure. Provider feedback can only lower the limits. A caller's timeout does not release a slot while the request is still running.

The scheduler decides when a request goes out. It never decides to send one again.

## Public data

Public streams belong to shared scopes without credentials. The hub normalizes each batch once and looks up interested consumers by symbol. Streams open on demand: the symbols somebody holds or looks at, not the whole market.

When updates arrive faster than they are useful, the newest value wins. [Real-time clients](realtime-clients.md#delivering-prices-without-waiting-or-flooding) describes how prices are paced.

## The view is computed, never stored

The terminal view is a projection of the account's accepted state, held in memory. Its revision combines the generation of the current runtime with a counter, so every view published after a restart is newer than any view from before, and no stored snapshot is needed to keep the order.

Ready means that positions, orders, and balances are current. It does not wait for old trades or past fees to be collected, which can take much longer and are shown with their own state.

## Notifications come from facts

A trading notification is never sent from the code that performed an action. Plan writes and order outcomes insert a change record in the same transaction as the change itself. One outbox reads those records in commit order, derives the notification, and advances its cursor in the transaction that writes the inbox entry.

Each cause is therefore reported exactly once, a restart replays nothing, and a delivery failure cannot affect a trade.

## Startup, reconnect, and shutdown

**Startup** loads open plans and reads the exchange. Unfinished work needs no special recovery: the reconciler runs, compares, and continues.

**Reconnect** retires the old connection, closes its resources, and reads the account again. Streams resume from a fresh snapshot, because a missed event cannot be detected from the stream alone.

**Shutdown** stops accepting commands, lets sends in progress finish, and proves that every resource has closed. Deployment relies on that proof before a successor starts.

A failure in one account stays in that account. The process ends itself only when it can no longer prove who owns the exchange.

## Authentication, administration, and parsing

HTTP uses database-backed sessions. A socket is admitted by a one-time ticket, and revoking a session closes its sockets. Sensitive actions require a fresh passkey or TOTP check on top of the session.

Administrative views are read-only towards trading. They show current and last-known state as different things and offer no second way to place an order.

Signal parsing is isolated from all of the above. It has its own cache, request history, and per-user cooldown. Its short admission transaction ends before the provider is called, and a parser outage stops nothing but parsing.
