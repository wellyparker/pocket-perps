# Pocket Perps — Drift perpetuals, made for your phone

**Solana Perps & Prediction Markets hackathon entry (Solana Foundation, Dec 2026).**
Live demo: **https://wellyparker.github.io/pocket-perps/** (Solana devnet, test money only).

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
- **Real on-chain trading.** Every action is a real Drift transaction on Solana
  devnet: deposit USDC, market orders, live positions with unrealized P&L,
  one-tap close, withdraw. No mocks, no simulation.
- **Made for a phone.** Bottom-sheet trade ticket, thumb-sized buttons, dark
  theme, live prices that refresh while you watch.

## How to try it (2 minutes, free)

1. Open the demo and connect Phantom or Solflare — **switch the wallet to Devnet**.
2. Get free test funds (devnet money, no real value):
   - SOL (fees): https://faucet.solana.com — Devnet, paste your address.
   - USDC (collateral): https://faucet.circle.com — USDC on Solana Devnet.
3. Deposit USDC in the app (Account & funds), then trade.

Every transaction links out to Solscan (devnet) so you can verify it on-chain.

## How it works (tech)

- **Protocol:** [Drift](https://drift.trade) v2 perpetuals on Solana devnet
  (`@drift-labs/sdk` **2.156.0 stable** — the `latest` beta fails to decode
  devnet market accounts, so we pin stable).
- **App:** Vite + React 18 + TypeScript + Tailwind CSS, Solana wallet-adapter
  (Phantom / Solflare). Polls oracle prices every 15 s, pauses when the tab is hidden.
- **Risk math:** margin = notional / leverage; max loss = margin put up;
  estimated liquidation price from the market's maintenance margin
  (on-chain `marginRatioMaintenance` / 10_000). Labelled as an estimate —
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

- [x] Live oracle prices (SOL / BTC / ETH-PERP, devnet)
- [x] Deposit / withdraw USDC, market orders, positions + live P&L, one-tap close
- [x] Risk-first trade ticket (margin, max loss, est. liquidation price)
- [ ] Mainnet (after audit-grade review of the flow — devnet only for the hackathon)
- [ ] More markets, limit orders, take-profit / stop-loss

## Disclaimer

Devnet only. All funds are test funds with no real value. This is a hackathon
entry, not financial advice. Never trade with money you cannot afford to lose.
