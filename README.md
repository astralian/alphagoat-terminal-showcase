# AlphaGoat Terminal

[Website](https://alphagoat.app) · [Try the demo](https://demo.alphagoat.app) · [Open the terminal](https://terminal.alphagoat.app)

**A multi-exchange trading terminal built around risk, reliable execution, and a shared web and native architecture.**

AlphaGoat puts account management, charts, risk-based position sizing, multi-account execution, stop protection, staged exits, and trade history into one workspace. The project consists of a React web terminal, an Expo native client, a Fastify backend, an administrator console, and a prerendered product website.

The public demo runs the real terminal on live Binance prices with three virtual accounts. It uses virtual funds and needs no exchange API keys.

The application itself is private. This repository explains how it is built: the problems that shaped it, the decisions behind it, and a runnable piece of its domain code.

## Where to start

| If you have | Read |
| --- | --- |
| Two minutes | [How a trade works](#how-a-trade-works) on this page. |
| Ten minutes | [The trading engine](docs/trading-engine.md), then [recovering a trade after a lost response](docs/command-recovery.md). |
| An interest in testing | [The deterministic simulation](docs/simulation.md): a real server, a simulated exchange, and injected faults that replay exactly. |
| An interest in clients | [Real-time clients](docs/realtime-clients.md): revisions, reconnects, and code shared by web and native. |
| A terminal open | [The entry-sizing example](examples/risk-based-entry/README.md), which runs on its own. |

## Contents

- [Product and workflows](#product-and-workflows)
- [Interface](#interface)
- [How a trade works](#how-a-trade-works)
- [System architecture](#system-architecture)
- [Data and financial correctness](#data-and-financial-correctness)
- [Web and native clients](#web-and-native-clients)
- [Testing and delivery](#testing-and-delivery)
- [Technology stack](#technology-stack)
- [Runnable code example](#runnable-code-example)
- [Technical documentation](#technical-documentation)

## Product and workflows

Every trade starts with a risk budget. The trader picks an account and a market, sets the entry, the stop, and the targets, and the terminal works out the size. The same form handles additional entries, several take-profit levels, and the same trade on several accounts.

| Capability | What it does |
| --- | --- |
| Risk-based entry | Sizes a position from wallet risk, stop distance, contract size, and the exchange's quantity rules. |
| Market and limit orders | Plans an entry with the rules of its order type. A pending setup can be edited, or converted to a market entry that keeps its original risk budget. |
| DCA and staged exits | Splits entries and exits across price levels, with reusable presets. |
| Position management | Edits protection, increases a position against a new risk plan, moves the stop to entry, or closes any percentage. |
| Hard and Soft Stops | A Hard Stop rests on the exchange. A Soft Stop is run by the server and closes the position only when a candle closes beyond the level. |
| Multi-account execution | Opens one trade on up to ten accounts, sizes it for each, and manages the linked positions together. |
| Live synchronization | Shows and adopts changes made directly on the exchange, including positions opened outside the terminal. |
| History and analytics | Closed trades, net P&L, win rate, profit factor, drawdown, and results in units of risk (R). |
| Goal plan | Turns a starting balance and a daily goal into a compounding calendar and shows how far the account has come. |
| P&L flyers | Exports an open or closed trade as a shareable image. |
| Signal parsing | Turns free-form signal text into an editable setup. Parsing and validation run on the server. |
| Account and access management | Exchange connections, passkeys and TOTP, invitations, notifications, and administrative access. |

New accounts can be connected on Binance, Bybit, BloFin, and Bitunix. A Hyperliquid adapter is implemented behind a disabled catalog entry. Each exchange keeps its own order semantics behind the normalized contract.

## Interface

The pictures show the production components in Storybook with synthetic candles, balances, and positions.

### Desktop

The list shows two open positions and two pending setups. The BTC position has an additional entry and a Soft Stop counting down to its candle close. The SOL position has filled two of its three targets, so its stop moved to entry. The form on the right holds a setup with a 1% risk budget.

[![Desktop terminal with a BTC chart, the account summary, an entry form, two open positions, and two pending setups](assets/terminal-overview.png)](assets/terminal-overview.png)

### Mobile web

The same application in a phone layout. Chart lines carry the projected result of each level, and the position card shows the same levels in full.

[<img src="assets/terminal-mobile.png" alt="Mobile web terminal with the BTC chart, the list tabs, and a position card" width="330">](assets/terminal-mobile.png)

## How a trade works

A trading terminal sits between a user, its own database, and an exchange it does not control. Any reply can be lost, any process can stop, and the user can change the same position in the exchange's own app.

AlphaGoat handles this with one idea: **a position is a plan, and the server keeps moving the exchange towards it.**

```mermaid
flowchart LR
    User[User action] --> Plan
    Rule[Server rule<br/>Soft Stop, stop to entry] --> Plan
    Plan[("Plan version<br/>(PostgreSQL)")] --> Planner
    Facts[Exchange facts<br/>positions, orders, fills] --> Planner
    Planner[Pure planner] --> Log[("Action log<br/>(PostgreSQL)")]
    Log --> Exchange[Exchange]
    Exchange --> Facts
    Planner --> Status[Plan status]
    Status --> Clients[Web and native]
```

1. An action, such as opening a trade or moving a stop, writes the next version of the plan in one transaction. Nothing has been sent yet.
2. A planner compares the plan with what the exchange reports and returns the missing steps. It is a pure function.
3. Each step is recorded with a deterministic order ID before it is sent.
4. The exchange's own reports, not its replies, confirm the result. The client shows an action as done only when the plan says so.

The same loop covers a restart, a lost reply, a rejected order, and an edit made elsewhere, because none of them is a special case: the plan and the facts differ, so the planner has work to do. An order whose outcome is unknown is looked up and never sent again.

[The trading engine →](docs/trading-engine.md) · [Recovering a trade after a lost response →](docs/command-recovery.md)

## System architecture

The backend is one feature-oriented application with one active trading runtime. Private account state, shared market data, stored records, and client interaction each have one owner.

```mermaid
flowchart TB
    subgraph Clients[Client applications]
        Web[React web terminal]
        Native[Expo native terminal]
        Admin[Administrator console]
    end
    Portable[Portable client modules]
    Shared[Shared schemas and pure domain logic]
    API[Fastify HTTP and WebSocket]
    Session[AccountSession per account]
    Reconciler[Plan reconciler per account]
    Market[Shared MarketHub]
    DB[(PostgreSQL)]
    Private[Exchange private APIs and streams]
    Public[Exchange public market data]

    Web --> Portable
    Native --> Portable
    Portable --> API
    Admin --> API
    Shared -.-> Portable
    Shared -.-> API
    API --> Session
    API --> Market
    Session --> Reconciler
    Session <--> DB
    Reconciler <--> DB
    Session <--> Private
    Reconciler --> Private
    Public --> Market
    Market --> Session
```

```text
apps/
  server/          Fastify API, trading runtime, persistence, exchange adapters
  web/             React terminal and browser interaction
  mobile/          Expo native application
  admin/           User access and operational administration
  landing/         Prerendered product site and interactive fixture demos
packages/
  shared/          Transport schemas and pure financial logic
  client/          Portable transport, stores, command completion, and feature behavior
  chart-renderer/  Shared Lightweight Charts primitives for web and Expo DOM
  design-tokens/   Semantic tokens and generated platform output
```

Dependencies follow responsibility. Shared contracts import no application code. Portable client modules depend on neither React nor a device platform. Web and native own rendering and lifecycle. Policy tests enforce these directions.

[Architecture and package boundaries →](docs/architecture.md) · [Backend internals →](docs/backend-architecture.md)

## Data and financial correctness

The exchange owns positions, orders, fills, and balances. PostgreSQL owns what the user asked for, what the server sent, and the history collected so far. The terminal view is computed from both and never stored, so a restart cannot bring back an old picture as if it were current.

Financial values cross every boundary as decimal strings. Calculations account for contract size, price steps, quantity steps, minimum orders, and settlement currency. Rounding for display never changes an executable value.

History needs completeness as well as deduplication. A set of fills does not prove that nothing is missing, so the ledger also records the intervals it has not read. A trade with an unread interval says so instead of showing a wrong total.

[Data modeling, precision, and history →](docs/data-correctness.md)

## Web and native clients

Client state has three kinds of owner. TanStack Query holds request-based data, portable Zustand stores hold live server publications, and forms hold the user's drafts.

The server publishes views that are ready to render. Previews for an entry or a stop are calculated on the client from server facts, so typing feels immediate, but they stay drafts until a command completes.

Account generations and view revisions stop late messages from crossing an account switch or overwriting newer state. Web and native share this behavior through `packages/client`, and one chart renderer draws candles and order lines in both.

[Real-time clients and cross-platform reuse →](docs/realtime-clients.md)

## Testing and delivery

Each problem is tested at the layer that can reproduce it: pure calculations, adapter contracts, account runtime ordering, real PostgreSQL transactions, and full browser journeys on four layouts in two engines.

Above them sits a deterministic simulation. It runs the real server and a real database against a simulated exchange, drives them through the public API, and injects lost replies, dropped events, partial fills, and restarts. After each scenario settles, it checks the rules the engine must never break. A failing seed replays exactly.

A release is one command. It certifies a commit in a clean checkout, publishes an image by digest, deploys the demo first and production second, and verifies both from the public internet. If it stops halfway, the same command continues from the last completed step.

Production runs on an Ubuntu VPS. Cloudflare Tunnel is its only public entrance, so the origin has no open application ports.

[Testing strategy →](docs/testing-strategy.md) · [Simulation →](docs/simulation.md) · [Delivery and operations →](docs/delivery-and-verification.md)

## Technology stack

| Area | Technologies | Role in this project |
| --- | --- | --- |
| Language and workspace | TypeScript, ESM, pnpm workspaces | Strict boundaries across applications, portable client code, schemas, and calculations. |
| Web | React, Vite, TanStack Router, React Compiler | Static SPA, file-based routes, generated route splitting, compiled memoization. |
| Client state | TanStack Query, Zustand, React Hook Form | Separate request caches, live state, and editable drafts. |
| Interface | Tailwind CSS, Radix UI, Framer Motion, Lucide | Styling, accessible primitives, motion, and icons. |
| Charts | Lightweight Charts, shared renderer, Expo DOM | The same candles, price formatting, and order lines on web and native. |
| Native | React Native, Expo Router, Reanimated, Legend List, SecureStore | Navigation, gestures, long lists, and secure session storage. |
| Backend | Node.js, Fastify, HTTP and WebSocket | API, authenticated commands, live publications, and account runtimes. |
| Exchanges | CCXT, venue-specific adapters | One normalized contract that keeps exact order identities and venue rules. |
| Contracts and arithmetic | Zod, decimal.js | Runtime validation, explicit unknown states, and decimal arithmetic. |
| Persistence | PostgreSQL, Drizzle, pg | Plans, the action log, fills, income, history, authentication, and migrations. |
| Authentication | Better Auth, passkeys, TOTP | Database sessions and extra verification for sensitive actions. |
| Signal extraction | OpenAI SDK, strict schemas | Signal text to the existing form contract, with caching and a per-user cooldown. |
| Components | Storybook | Isolated states, number-width cases, and accessibility checks. |
| Verification | Vitest, Playwright, Biome, Oxlint, Fallow | Tests, simulation, formatting, static rules, dead code, and complexity. |
| Hosting | Cloudflare Tunnel, Vultr VPS, Ubuntu, Nginx, Docker Compose | Outbound-only ingress, static serving, and the application containers. |
| Observability | Pino, Prometheus, Grafana, Loki, Alloy | Structured logs, metrics, dashboards, and alerts. |

[Why these tools, and how they fit together →](docs/technology-stack.md)

## Runnable code example

The [risk-based entry example](examples/README.md) is a complete piece of the shared domain layer with its tests and a local demo. It starts with a 1,000 USDT wallet, a 2% risk budget, and two entries that share one stop, and follows that intent through contract sizing, rounding, and exchange limits to an order plan.

It runs without the private application. [Read the scenario and run the code →](examples/risk-based-entry/README.md)

## Technical documentation

| Document | Topics |
| --- | --- |
| [Trading engine](docs/trading-engine.md) | Versioned plans, the planner, order identity, server rules, stop replacement, and invariants. |
| [Command recovery](docs/command-recovery.md) | A case study: the reply is lost between the exchange and the server, and between the server and the client. |
| [Architecture](docs/architecture.md) | Ownership of state, package boundaries, and the single active runtime. |
| [Backend architecture](docs/backend-architecture.md) | Composition, account runtime, scheduling, adapters, notifications, startup, and shutdown. |
| [Data correctness](docs/data-correctness.md) | Decimal arithmetic, the history ledger, unread intervals, and migrations. |
| [Real-time clients](docs/realtime-clients.md) | Stores, revisions, connection proof, price delivery, and native reuse. |
| [Testing strategy](docs/testing-strategy.md) | Test layers, isolation, browser coverage, and executable architecture rules. |
| [Simulation](docs/simulation.md) | Seeded scenarios, fault injection, and what is checked after each run. |
| [Delivery and operations](docs/delivery-and-verification.md) | Hosting, the release command, recovery, the demo, and monitoring. |
| [Technology stack](docs/technology-stack.md) | Tools, their responsibilities, and integration choices. |
| [Design decisions](docs/design-decisions.md) | The main choices, what they cost, and what they replaced. |
| [Runnable code example](examples/README.md) | Entry sizing: worked inputs and outputs, domain code, and tests. |
