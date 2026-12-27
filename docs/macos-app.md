# The macOS app: native where a page is not enough

[Overview](../README.md) · [Real-time clients](realtime-clients.md) · [Backend architecture](backend-architecture.md)

A trader with open positions looks at the same few numbers all day. A browser tab is a poor place for them: it hides behind other windows, and a tab in the background is slowed down by the browser.

AlphaGoat for Mac keeps those numbers in the menu bar and gives the terminal a window of its own. It is a small native app, and its surfaces divide the work:

| Surface | What it shows |
| --- | --- |
| Terminal window | The whole terminal, with an icon in the Dock and a menu of its own. It opens with the app, and closing it leaves the rest running. |
| Menu bar text | Every account with the logo of its exchange, its name, and a badge with the numbers of its positions and pending setups. With open positions it adds the unrealized result in percent, the same result in days of the [daily goal](../README.md#product-and-workflows), and the margin ratio, in the colors of the card. |
| Panel | The balance card of every account with the number of its positions and pending setups: the compact card, or the same card with more rows. With its pin set, the panel stays on top of other windows. |
| Trade form | The form of one account, beside the panel: an entry, or the position that is open. A click on the account's card opens and closes it. |
| Settings | The choices that belong to the app: which accounts the menu bar and the panel show, each chosen apart, the pin, hidden amounts, and opening at login. |

[![AlphaGoat for Mac: the terminal in its own window under a menu bar with the results of three accounts](../assets/macos-terminal.png)](../assets/macos-terminal.png)

[<img src="../assets/macos-app.png" alt="AlphaGoat for Mac: account results in the menu bar, the panel with three balance cards, and the trade form of one account" width="760">](../assets/macos-app.png)

## Two kinds of windows

The menu bar and the panel are native. They have to be there all day, cost almost nothing, and never wait for a page.

The terminal and the trade form are pages of the site, and the app only gives them windows. Sizing, exchange rules, charts, additional entries, several accounts, and all of their messages exist once. An entry made in this app is an ordinary entry of the terminal, with the same checks and the same [plan](trading-engine.md) behind it.

```mermaid
flowchart LR
    Session[AccountSession] --> Summary[Account summaries]
    Rules[Balance card rules<br/>shared domain package] --> Monitor
    Rules --> Terminal[Web and native terminal]
    Summary --> Monitor[Account monitor]
    Monitor -->|finished texts and tones| App[Mac app]
    App --> Bar[Menu bar]
    App --> Panel[Balance panel]
    App -->|address of the page| Windows[Terminal window<br/>and trade form]
    Site[Pages of the terminal] --> Windows
```

## The server prepares, the app draws

The app contains no financial calculation. That is a rule, not an omission: a formula in Swift would be a second version of one that already exists in TypeScript, and two versions agree only until one of them changes.

A message holds texts such as `+1.21%` and a tone such as `POSITIVE`. The only thing the app works out is the countdown to the next funding, which moves with its own clock.

Every message contains the whole list of accounts. There are no differences to apply and no order to restore, so the latest message is all there is to know.

One example message is stored next to the contract. A server test validates it against the schema, and the Swift tests decode the same file. Neither side can change the contract alone.

## Signing in without a password

The app never sees a password. It opens the site in the system's web authentication window, where the user signs in as always and confirms the connection. The site answers with a code that works once, and only the app that started the sign-in holds the secret needed to exchange it for a key.

The key belongs to this app on this Mac. It lies in the login keychain, and a key that the server refuses is deleted at once.

One sign-in serves the whole app. The key can do two things: read the balances, and open one ordinary session for the app's pages. Every other route refuses it. Two rules follow from that:

- **The key can trade.** Whoever holds it can open the form and act as the user. The site says this and asks for a fresh proof of identity before it connects the app.
- **The session proves nothing new.** It counts as signed in, but never as freshly verified. A sensitive change, such as new credentials, asks for a proof as it does anywhere else.

The app appears among the connected apps in the security settings. Disconnecting it there ends its key and its session at once, and so does ending all other sessions. Signing out inside the terminal window signs out the whole app.

## Pages that are already there

A page takes a moment to load, and a click on a card should not. The app therefore loads two pages when it starts, the terminal and the trade form, and keeps both connected while their windows are closed. A window opens with its content, and a hidden page draws nothing.

One page of the form serves every account. The first version kept a page per account, which was simple and used a web engine for each of them. Now the page holds what the form of every account needs, and the app moves it to another account through the page's own history, as a click inside the terminal would. Nothing loads again.

A page tells the app very little. The form reports that it is loading, its height, so that the window fits it, and the moment when an accepted entry has been reported, so that the window can close. The terminal reports a change of the hidden amounts and a sign-out. The app listens only to pages of the terminal's own address, and any other link opens in the browser.

The terminal draws its desktop form only on a page as wide as a desktop, and the form's window is much narrower. The app lays the page out at that width, keeps its content in a column in the middle, and shows only the column. The form looks as it does in the browser, and the site needs no second version of it.

## A page that is never closed grows old

A browser tab gets a new release when somebody reloads it. These pages stay open for weeks, so the app looks for a new release itself, every minute and after a lost connection:

| Page | What happens on a new release |
| --- | --- |
| Its window is closed | It loads the new release at once. |
| The open trade form | It stays as it is and follows once it is closed. |
| The open terminal | It offers a button, because loading it again would end the user's drafts. |

## Events nobody has seen

A filled order or a triggered stop is news only once. The server knows whether an open terminal is showing the event. If none is, it leaves the event to the connected apps, and the Mac shows it as a notification of the system with the sound of the terminal. A click on it opens the account in the terminal window.

The texts come from the server here as well. Each event arrives in two forms, with the amounts of the account and without them, so an app that hides amounts has nothing to cut out of a sentence. A message repeats an event for thirty seconds, so a short interruption loses nothing, and the app shows each one once. What happened while the app was away for longer waits in the terminal's inbox and is not replayed as if it were new.

## An old number must not look current

A menu bar text has no room for an explanation, so its states have to be plain:

| Situation | Menu bar and panel |
| --- | --- |
| Connected | Current numbers. |
| Connection lost | The last numbers, dimmed. |
| Lost for 30 seconds | No numbers. The menu bar shows the icon alone. |
| The app is too old for the stream | A request to install the new version. |

A network that disappears closes no socket. The app sends a ping every few seconds and ends a connection that leaves one unanswered. It then tries again after one second, then two, four, and so on up to thirty. When the Mac wakes up or a lost network returns, it does not wait for the next attempt and connects at once.

## Small rules of the platform

- **The text has to fit.** macOS hides a menu bar item that is too wide, without a word. The app measures its text for the narrowest screen and shows the fullest version that fits. It gives up accounts without positions first, then the goal days, then the margin ratios, then the counts, then the names. The settings also let the user leave an account out of the menu bar or the panel. A new account is always shown.
- **Nothing moves with a number.** A result changes all day and gains or loses a digit and a sign. Every value in the menu bar keeps room for a sign and two digits before the point, and the badge always shows both counts, zeros too. So the values beside it and the icons of other apps stay where they are.
- **The panel never takes the focus.** It floats on every desktop and accepts a click without making the app active, so a glance at a balance does not interrupt typing elsewhere. Only the trade form takes the keyboard.
- **Amounts can be hidden.** One switch covers the amounts on the cards, on both pages, and in notifications. Percents, R, and goal days stay, so the app remains useful with someone looking at the screen.
- **The form stands beside the balances.** It follows the panel and stays whole on the screen. Where it has no room left, it slides behind the panel to the other side.
- **Nothing is drawn for nobody.** A closed panel has no views.
- **It is there after a restart.** The app opens at login. The system keeps that choice, and the settings change it.
- **A card never changes its height.** An account without positions shows zeros, and a value that is not known yet leaves its place empty.
- **It may do little.** The app runs in the App Sandbox. It may open outgoing connections and touch the files the user picks in a dialog of the system, such as the place for a saved picture, and nothing else.

## What it costs

The menu bar and the panel can show only what the server prepared. A new number on the card means a change on the server, in the contract, and in the app. The two pages keep a web engine running for as long as the app does. In return, the numbers in the menu bar and in the terminal come from the same calculation, a feature of the terminal is on the Mac the moment it is released, and the native part stays small enough to be read in one sitting.
