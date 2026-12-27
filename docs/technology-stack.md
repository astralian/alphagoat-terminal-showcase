# Technology stack

[Overview](../README.md) · [Architecture](architecture.md) · [Design decisions](design-decisions.md)

The stack is divided by responsibility: rendering, portable client behavior, financial contracts, execution, persistence, and operations. Most of the interesting decisions are about where one tool stops and the next one starts.

## TypeScript and the monorepo

All applications and packages live in one pnpm workspace with strict TypeScript. Explicit package exports define what can be imported. Consumers import the feature they need, not a broad root object.

Types describe what the code expects. They prove nothing about data from outside, so every transport message passes a Zod schema first. The schemas spell out states such as "unavailable" and "pending" instead of leaving them to a missing field.

## React, Vite, and routing

The terminal is a static single-page application built with Vite. Nginx serves its files, and no rendering server is involved. TanStack Router provides file-based routes and splits the code along them. React Compiler handles memoization, which leaves the code free to focus on who owns a piece of state.

The product website has a different job, so it uses TanStack Start to prerender its pages to HTML. It shows the terminal's real components with fixtures, without any trading transport.

## Three kinds of client state

| Owner | Examples | How it changes |
| --- | --- | --- |
| TanStack Query | Accounts, settings, presets, history, goal plan | Requests and invalidation |
| Zustand vanilla stores | Terminal views, prices, account summaries | Server publications, checked against revisions |
| React Hook Form and local drafts | Entry inputs, stops, targets, allocations | The user |

A live value is not copied into a query cache, and a draft is not written into the current position. Each value has one owner, so an edit, an old response, and a live update cannot compete for it.

The stores use vanilla interfaces, which lets web and native share them without a React dependency.

## Interface

Tailwind CSS is the styling vocabulary. Radix provides dialogs, popovers, and tabs. Semantic tokens live in their own package, so the platforms share intent without sharing markup.

Framer Motion handles coordinated transitions, and CSS handles the small ones. Reduced motion is respected everywhere. The end of an animation never means that a trade is done.

Level lists for targets and additional entries can be reordered with a pointer, by touch, or from the keyboard. Storybook shows the production components in fixed states and with numbers of very different widths.

## Charts

Web and native draw candles, price labels, order lines, and comparison lines with the same Lightweight Charts primitives. Each app owns its subscriptions, gestures, and cleanup. On native they run inside an Expo DOM surface.

## Expo and native

Expo Router owns navigation. SecureStore keeps the session. Reanimated and the gesture handler run interactions off the JavaScript thread. The server keeps all trading intent, so an app that was suspended for an hour has nothing to recover locally. It verifies its session and receives the current state.

Expo Updates replaces the JavaScript of an installed app, but not through a hosted service: the files lie beside the web terminal, are signed, and are [part of the same release](realtime-clients.md#updating-an-installed-app). A change of native code still needs a new binary. The server names the protocol version it speaks, so an old app is asked to update instead of misreading a message.

## Swift on the Mac

[The macOS app](macos-app.md) is written in Swift 6 with SwiftUI for its views, AppKit for the menu bar and the windows, and WebKit for the pages of the terminal. It has no third-party packages and runs in the App Sandbox.

A plain wrapper around the web terminal could not keep a line of text in the menu bar or a panel above other windows, and a native terminal would be a second one to maintain. So the menu bar and the balance cards are native and depend on no page, while the terminal and the trade form are pages that the app holds ready.

## Fastify and Node.js

Fastify hosts the routes, the WebSocket, and authentication, and keeps request handling away from domain code. `buildApp` receives its dependencies explicitly, so a test can compose the same application with a fake exchange.

There is no dependency-injection framework and no internal message bus. Features call each other's functions.

## PostgreSQL, Drizzle, and decimal.js

PostgreSQL stores users, plans, the action log, fills, income, and notifications. It also does more than store: row locks order the writes of one account, expected-version updates detect conflicts, unique constraints make a duplicate order ID impossible, and advisory locks guard migrations.

Drizzle gives typed queries over `pg`. Features keep direct control of their transactions, and a transaction never waits for an exchange.

Financial arithmetic uses decimal.js, with decimal strings at the boundaries.

## CCXT and the exchanges

CCXT is used inside the adapters and nowhere else. It saves a lot of protocol work. It does not decide anything: request scheduling, order identity, retries, and stop semantics belong to the application.

Real differences between exchanges stay visible as capabilities of an adapter. A common method name cannot make two exchanges treat a stop order the same way.

## Authentication and signal parsing

Better Auth runs on PostgreSQL and is the authority for sessions, with passkeys and TOTP. The backend separates who someone is from how recently they proved it, and asks again before sensitive actions.

The signal parser uses the OpenAI SDK with a strict output schema. Input is normalized first, results are cached by version, and equal requests in flight are shared. A parsed signal fills in the form. It cannot place a trade.

## Quality tools

Vitest runs the pure, process, database, and simulation suites. Playwright runs the browser journeys. Swift Testing covers the logic of the Mac app. Biome formats and lints, Oxlint adds targeted rules, and Fallow finds unused code, duplication, and complexity. The rule is one tool per job.

## Operations

The application runs on a Vultr VPS with Ubuntu, behind Cloudflare Tunnel and Nginx, in Docker Compose projects. A release is one local command, not a hosted pipeline. [Delivery and operations](delivery-and-verification.md) explains why.
