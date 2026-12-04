# Pocket Perps — Drift perpetuals, made for your phone

**Solana Perps & Prediction Markets hackathon entry (Solana Foundation, Dec 2026).**
Live demo: **https://wellyparker.github.io/pocket-perps/**

## The problem

Perpetuals on Solana are powerful — but every terminal is built for a desktop.
Open Drift on your phone and you get a dense pro-trading screen: tiny order books,
a dozen order types, leverage buried in a dropdown. New and casual traders either
over-trade, pick the wrong leverage, or never start at all. And the number that
matters most — **how much can I lose?** — is the hardest to find.

## The product

Pocket Perps is a **mobile-first Drift terminal** that puts risk first:

- **Trade in 3 taps.** Pick a market (SOL / BTC / ETH-PERP), pick Long or Short,
  pick a size and a leverage — done. No order book, no order-type maze.
- **Risk before reward.** Every trade ticket shows, before you confirm:
  *margin required*, *max loss (your margin)*, and *estimated liquidation price*.
  You see the worst case before you see the upside.
- **Live mainnet prices.** Prices stream from Drift mainnet's own Pyth Lazer
  oracles — the same oracles Drift itself uses. No wallet needed to watch.
- **Paper trading.** Trades fill instantly at the live price and are tracked with
  live P&L, auto-liquidation at the estimated liquidation price, and a trade
  history — **simulated, in your browser only. No real money moves, no on-chain
  transaction.** Start with $1,000 virtual, top up anytime, reset anytime.
- **Real trading is an option, not a requirement.** Connect a wallet (optional)
  to see your own mainnet balances, or jump to drift.trade to trade for real
  with your own funds. Pocket Perps never touches your funds.
- **Made for a phone.** Bottom-sheet trade ticket, thumb-sized buttons, dark
  theme, live prices that refresh while you watch.

## How to try it (30 seconds, free, no wallet needed)

1. Open the demo. Prices are already live from Drift mainnet.
2. Pick Long or Short, a size, a leverage — the risk panel shows margin, max
   loss and liquidation price **before** you confirm.
3. Confirm: a paper position opens at the live price. Watch P&L move, close in
   one tap, check the trade history. Top up or reset the paper account anytime.

## Why paper trading? (honest note)

We set out to build a real on-chain terminal on Drift devnet. During the
hackathon we proved, with on-chain evidence, that **no devnet venue works**:

- **Drift devnet is broken:** the deployed program uses an 808-byte `SpotMarket`
  struct while on-chain state is still the old 776-byte layout, so the program
  cannot load its own spot markets — every deposit reverts `SpotMarketNotFound`.
  Not fixable from the client; only a state migration by the Drift team could
  fix it.
- **Adrena devnet is empty:** the program is deployed, but pool + custody +
  oracle were never initialized — 0 pools, 0 custodies, 0 oracles on devnet.
- **Zeta Markets shut down** in May 2025; Jupiter Perps is mainnet-only.

So we pivoted to what is real and verifiable: **live mainnet data + paper
trading**. Prices are genuinely live from Drift mainnet; the trading simulation
is honest about being a simulation. A beginner can learn perps risk-free on real
prices, then go live on Drift when ready. That is a real product people will
actually use — which is the question the judges ask.

## How it works (tech)

- **Live data:** Drift mainnet, read LIGHT — 6 `getAccountInfo` calls per poll,
  no program scan, no subscribe (the public RPC 429s the full DriftClient
  subscribe). Per market: the perp-market PDA gives the oracle pubkey
  (offset 40), maintenance margin (u32 LE at offset 1140) and name; the
  Pyth Lazer oracle account gives the live price (`PythLazerClient` from
  `@drift-labs/sdk` **2.156.0 stable**). Offsets were verified against live
  mainnet accounts on 4 Dec 2026 (oracle pubkeys match the SDK config;
  market indices 0/1/2; maintenance margins SOL 3%, BTC 2%, ETH 2%).
- **Paper engine:** `src/lib/paper.ts` — virtual $1,000 starting balance,
  margin locked per position, live unrealized P&L, auto-liquidation at the
  estimated liquidation price, trade history. Persisted in `localStorage`.
- **App:** Vite + React 18 + TypeScript + Tailwind CSS, Solana wallet-adapter
  (Phantom / Solflare, optional). Polls live prices every 15 s, pauses when
  the tab is hidden.
- **Risk math:** margin = notional / leverage; max loss = margin put up;
  estimated liquidation price from the market's maintenance margin
  (on-chain `margin_ratio_maintenance` / 10_000). Labelled as an estimate —
  cross-margin can lose more than the margin shown if the market gaps.
- **Deploy:** GitHub Pages (static). No server, no keys, no backend.

## Run it locally

```bash
cd app
npm install
npm run dev     # http://localhost:5173
npm run build   # production build into dist/
```

## Why Solana

Perps need fast, cheap settlement to feel instant on a phone — a market order
that confirms in ~400 ms with sub-cent fees. That is the whole product: tap,
and you are in. On a slow or expensive chain the same flow feels broken.

## Status & roadmap

- [x] Live oracle prices (SOL / BTC / ETH-PERP, Drift mainnet)
- [x] Paper trading: market orders (simulated fill), positions + live P&L, one-tap close, auto-liquidation, trade history
- [x] Risk-first trade ticket (margin, max loss, est. liquidation price)
- [x] Optional wallet connect (read-only mainnet balances + link-out to Drift for real trading)
- [ ] Real on-chain execution inside the app (post-hackathon, after audit-grade review)
- [ ] More markets, limit orders, take-profit / stop-loss

## Disclaimer

Paper trading only. All paper funds are virtual and have no real value. Live
prices are real (Drift mainnet). This is a hackathon entry, not financial
advice. Never trade with money you cannot afford to lose.
