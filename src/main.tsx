// Pocket Perps — trade Drift perpetuals from your phone. Risk shown first.
// LIVE prices from Drift MAINNET (Pyth Lazer oracles, read-only, no wallet needed).
// Trades are PAPER trades: simulated fills at the live price, tracked in local state.
// No real money moves in this demo. Real execution is an optional link-out to
// drift.trade for users who connect their own wallet.
import './polyfills';
import './index.css';
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PublicKey } from '@solana/web3.js';
import {
  ConnectionProvider,
  WalletProvider,
  useConnection,
  useWallet,
} from '@solana/wallet-adapter-react';
import { WalletModalProvider, WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { PhantomWalletAdapter } from '@solana/wallet-adapter-phantom';
import { SolflareWalletAdapter } from '@solana/wallet-adapter-solflare';
import '@solana/wallet-adapter-react-ui/styles.css';
import {
  MAINNET_RPC,
  TRADE_MARKETS,
  fetchMarkets,
  fetchWalletBalances,
  formatNum,
  formatUsd,
  previewTrade,
  type MarketInfo,
} from './lib/drift';
import {
  closePaperPosition,
  freshPaperAccount,
  liquidatePaperPositions,
  loadPaper,
  openPaperPosition,
  paperEquity,
  paperLockedMargin,
  paperPositionViews,
  paperUnrealizedPnl,
  savePaper,
  topUpPaper,
  type PaperAccount,
  type PaperPositionView,
} from './lib/paper';

const SIZE_PRESETS = [10, 25, 50, 100];
const LEV_PRESETS = [1, 2, 3, 5, 10];

function shortAddr(pk: PublicKey | null): string {
  if (!pk) return '';
  const s = pk.toBase58();
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

export default function App() {
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);
  return (
    <ConnectionProvider endpoint={MAINNET_RPC}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <Shell />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

function Shell() {
  const { connection } = useConnection();
  const wallet = useWallet();
  const [markets, setMarkets] = useState<MarketInfo[]>([]);
  const [marketsErr, setMarketsErr] = useState('');
  const [paper, setPaper] = useState<PaperAccount>(() => loadPaper());
  const [selected, setSelected] = useState(0);
  const [direction, setDirection] = useState<'long' | 'short'>('long');
  const [sizeUsd, setSizeUsd] = useState(25);
  const [leverage, setLeverage] = useState(3);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [showPaper, setShowPaper] = useState(false);
  const [showWallet, setShowWallet] = useState(false);
  const [walletBal, setWalletBal] = useState<{ solBalance: number; usdcBalance: number } | null>(null);
  const refreshTimer = useRef<number | undefined>(undefined);

  const selectedMarket = markets.find((m) => m.index === selected) ?? markets[0];
  const preview = useMemo(() => {
    if (!selectedMarket || selectedMarket.price <= 0) return null;
    return previewTrade(selectedMarket.price, sizeUsd, leverage, direction, selectedMarket.maintMargin);
  }, [selectedMarket, sizeUsd, leverage, direction]);

  const positionViews: PaperPositionView[] = useMemo(
    () => paperPositionViews(paper, markets),
    [paper, markets],
  );
  const equity = useMemo(() => paperEquity(paper, markets), [paper, markets]);
  const lockedMargin = useMemo(() => paperLockedMargin(paper), [paper]);
  const unrealizedPnl = useMemo(() => paperUnrealizedPnl(paper, markets), [paper, markets]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 8000);
  }, []);

  // Persist paper account.
  useEffect(() => { savePaper(paper); }, [paper]);

  const paperRef = useRef(paper);
  paperRef.current = paper;

  // Poll live mainnet prices (no wallet needed) + auto-liquidate breached positions.
  // fetchMarkets manages its own RPC fallback chain (see lib/drift.ts).
  const refresh = useCallback(async () => {
    if (document.hidden) return;
    try {
      const ms = await fetchMarkets();
      setMarkets(ms);
      setMarketsErr('');
      const { account, liquidated } = liquidatePaperPositions(paperRef.current, ms);
      if (liquidated.length > 0) {
        setPaper(account);
        for (const t of liquidated) {
          showToast(`Liquidated: ${t.symbol} ${t.direction} — lost ${formatUsd(-t.pnl)} margin.`);
        }
      }
    } catch {
      setMarketsErr('Could not reach Solana mainnet — retrying…');
    }
  }, [showToast]);

  useEffect(() => {
    refresh();
    refreshTimer.current = window.setInterval(refresh, 15000);
    return () => window.clearInterval(refreshTimer.current);
  }, [refresh]);

  // Optional wallet: read-only mainnet balances when connected.
  useEffect(() => {
    let cancelled = false;
    setWalletBal(null);
    if (!wallet.connected || !wallet.publicKey) return;
    (async () => {
      const bal = await fetchWalletBalances(connection, wallet.publicKey as PublicKey);
      if (!cancelled) setWalletBal(bal);
    })();
    return () => { cancelled = true; };
  }, [wallet.connected, wallet.publicKey, connection]);

  const doTrade = () => {
    if (!selectedMarket || !preview || preview.baseAmount <= 0) return;
    setBusy('trade');
    try {
      const { account, position, error } = openPaperPosition(paper, selectedMarket, direction, sizeUsd, leverage);
      if (error) { showToast(error); return; }
      setPaper(account);
      if (position) {
        showToast(
          `Paper ${direction} ${formatNum(position.baseAmount, 4)} ${selectedMarket.symbol} @ ${formatUsd(position.entryPrice)} — simulated fill at the live price. No real money moved.`,
        );
      }
    } finally { setBusy(''); }
  };

  const doClose = (p: PaperPositionView) => {
    setBusy(`close-${p.id}`);
    try {
      const { account, trade } = closePaperPosition(paper, p.id, p.markPrice);
      setPaper(account);
      if (trade) {
        showToast(
          `Closed ${trade.symbol} ${trade.direction} @ ${formatUsd(trade.exitPrice)} — realized P&L ${trade.pnl >= 0 ? '+' : ''}${formatUsd(trade.pnl)} (paper).`,
        );
      }
    } finally { setBusy(''); }
  };

  const doTopUp = () => {
    setPaper((prev) => topUpPaper(prev));
    showToast('Added $1,000 paper funds (virtual — no real money).');
  };

  const doReset = () => {
    if (!window.confirm('Reset the paper account? Positions and history are cleared, balance goes back to $1,000 virtual.')) return;
    setPaper(freshPaperAccount());
    showToast('Paper account reset to $1,000 virtual.');
  };

  const driftTradeUrl = selectedMarket
    ? `https://drift.trade/?market=${selectedMarket.symbol}-PERP`
    : 'https://drift.trade/';

  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col bg-zinc-950 px-4 pb-10 text-zinc-50">
      {/* Header */}
      <header className="flex items-start justify-between gap-2 pt-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-black tracking-tight">Pocket Perps</h1>
          <p className="text-[11px] text-zinc-400">
            Drift perps, made for your phone · <span className="text-emerald-400">Mainnet · live prices</span> ·{' '}
            <span className="font-bold text-amber-400">PAPER TRADING</span>
          </p>
        </div>
        <WalletMultiButton className="!shrink-0 !whitespace-nowrap !rounded-xl !bg-zinc-800 !px-3 !py-2 !text-xs" />
      </header>

      {/* What this is */}
      <div className="mt-4 rounded-2xl border border-amber-900/60 bg-amber-950/40 p-4 text-sm text-amber-100/90">
        <b>Paper trading on live prices.</b> Prices stream from Drift mainnet (Pyth Lazer oracles).
        Trades fill instantly at the live price and are tracked here — <b>simulated, no real money
        moves, no on-chain transaction.</b> No wallet needed to try it. Connect a wallet below
        only to see your own mainnet balances, or to trade for real on Drift.
      </div>
      {marketsErr && (
        <div className="mt-4 rounded-2xl border border-red-900 bg-red-950 p-4 text-sm text-red-200">{marketsErr}</div>
      )}

      {/* Markets */}
      <section className="mt-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-400">Markets — live from Drift mainnet</h2>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {TRADE_MARKETS.map((tm) => {
            const m = markets.find((x) => x.index === tm.index);
            const active = selected === tm.index;
            return (
              <button
                key={tm.index}
                onClick={() => setSelected(tm.index)}
                className={`rounded-2xl border p-3 text-left transition active:scale-[0.98] ${active ? 'border-emerald-500 bg-emerald-950/40' : 'border-zinc-800 bg-zinc-900'}`}
              >
                <div className="text-sm font-bold">{tm.symbol}-PERP</div>
                <div className="mt-1 text-base font-black tabular-nums">
                  {m && m.price > 0 ? formatUsd(m.price, m.price < 100 ? 2 : 0) : '…'}
                </div>
                <div className="text-[10px] text-zinc-400">{m?.active === false ? 'loading…' : 'oracle · mainnet'}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Trade ticket */}
      {selectedMarket && (
        <section className="mt-4 rounded-3xl border border-zinc-800 bg-zinc-900 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold">Paper trade {selectedMarket.symbol}-PERP</h2>
            <span className="text-lg font-black tabular-nums">{selectedMarket.price > 0 ? formatUsd(selectedMarket.price) : '…'}</span>
          </div>

          {/* Direction */}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button onClick={() => setDirection('long')} className={`btn ${direction === 'long' ? '!bg-emerald-500 !text-zinc-950' : '!bg-zinc-800'}`}>Long</button>
            <button onClick={() => setDirection('short')} className={`btn ${direction === 'short' ? '!bg-rose-500 !text-white' : '!bg-zinc-800'}`}>Short</button>
          </div>

          {/* Size */}
          <label className="mt-4 block text-xs font-bold uppercase tracking-wider text-zinc-400">Size (USD notional)</label>
          <div className="mt-2 grid grid-cols-4 gap-2">
            {SIZE_PRESETS.map((s) => (
              <button key={s} onClick={() => setSizeUsd(s)} className={`rounded-xl py-3 text-sm font-bold ${sizeUsd === s ? 'bg-zinc-100 text-zinc-950' : 'bg-zinc-800'}`}>${s}</button>
            ))}
          </div>
          <input
            type="range" min={5} max={500} step={5} value={sizeUsd}
            onChange={(e) => setSizeUsd(Number(e.target.value))}
            className="mt-3 w-full accent-emerald-500"
            aria-label="Size in USD"
          />
          <div className="text-center text-sm font-bold tabular-nums">${sizeUsd}</div>

          {/* Leverage */}
          <label className="mt-3 block text-xs font-bold uppercase tracking-wider text-zinc-400">Leverage</label>
          <div className="mt-2 grid grid-cols-5 gap-2">
            {LEV_PRESETS.map((l) => (
              <button key={l} onClick={() => setLeverage(l)} className={`rounded-xl py-2.5 text-sm font-bold ${leverage === l ? 'bg-zinc-100 text-zinc-950' : 'bg-zinc-800'}`}>{l}x</button>
            ))}
          </div>

          {/* Risk first */}
          {preview && (
            <div className="mt-4 rounded-2xl bg-zinc-950 p-3 text-sm">
              <div className="flex justify-between"><span className="text-zinc-400">Entry (live mark)</span><b className="tabular-nums">{formatUsd(selectedMarket.price)}</b></div>
              <div className="mt-1 flex justify-between"><span className="text-zinc-400">Size</span><b className="tabular-nums">{formatNum(preview.baseAmount, 4)} {selectedMarket.symbol} · {formatUsd(preview.notional)}</b></div>
              <div className="mt-1 flex justify-between"><span className="text-zinc-400">Margin required</span><b className="tabular-nums">{formatUsd(preview.margin)}</b></div>
              <div className="mt-1 flex justify-between"><span className="text-rose-300">Max loss (your margin)</span><b className="tabular-nums text-rose-300">{formatUsd(preview.maxLoss)}</b></div>
              <div className="mt-1 flex justify-between"><span className="text-zinc-400">Est. liquidation price</span><b className="tabular-nums">{preview.liqPrice ? formatUsd(preview.liqPrice) : '—'}</b></div>
              <p className="mt-2 text-[11px] leading-snug text-zinc-500">
                Simulated fill at the live price — no real money moves. Cross-margin: in the worst
                case you can lose more than the margin shown if the market gaps. Liquidation price
                is an estimate from maintenance margin ({(selectedMarket.maintMargin * 100).toFixed(0)}%).
              </p>
            </div>
          )}

          <button
            onClick={doTrade}
            disabled={busy === 'trade' || !preview}
            className={`btn mt-4 ${direction === 'long' ? 'bg-emerald-500 text-zinc-950' : 'bg-rose-500 text-white'}`}
          >
            {busy === 'trade' ? 'Filling…' : `Paper ${direction === 'long' ? 'Long' : 'Short'} ${selectedMarket.symbol} · ${formatUsd(sizeUsd)} @ ${leverage}x`}
          </button>
          <p className="mt-2 text-center text-[11px] text-zinc-500">
            Paper trade — simulated at the live price. Your paper cash: {formatUsd(paper.cash)}
          </p>
        </section>
      )}

      {/* Positions */}
      <section className="mt-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-400">Paper positions</h2>
        {positionViews.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-500">No open paper positions. Your first trade shows up here with live P&amp;L.</p>
        ) : (
          <div className="mt-2 space-y-2">
            {positionViews.map((p) => (
              <div key={p.id} className="rounded-2xl border border-zinc-800 bg-zinc-900 p-3">
                <div className="flex items-center justify-between">
                  <b>{p.symbol}-PERP · <span className={p.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'}>{p.direction.toUpperCase()}</span></b>
                  <b className={`tabular-nums ${p.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {p.unrealizedPnl >= 0 ? '+' : ''}{formatUsd(p.unrealizedPnl)}
                  </b>
                </div>
                <div className="mt-1 grid grid-cols-3 gap-2 text-xs text-zinc-400">
                  <div>Size<br /><b className="text-zinc-100 tabular-nums">{formatNum(Math.abs(p.baseAmount), 4)}</b></div>
                  <div>Entry<br /><b className="text-zinc-100 tabular-nums">{formatUsd(p.entryPrice)}</b></div>
                  <div>Mark<br /><b className="text-zinc-100 tabular-nums">{formatUsd(p.markPrice)}</b></div>
                </div>
                <div className="mt-1 text-xs text-zinc-400">
                  Margin <b className="text-zinc-100 tabular-nums">{formatUsd(p.margin)}</b> · {p.leverage}x · Est. liq.{' '}
                  <b className="text-zinc-100 tabular-nums">{p.liqPrice ? formatUsd(p.liqPrice) : '—'}</b>
                </div>
                <button
                  onClick={() => doClose(p)}
                  disabled={busy === `close-${p.id}`}
                  className="btn mt-3 !bg-zinc-800 !py-3 text-sm"
                >
                  {busy === `close-${p.id}` ? 'Closing…' : `Close ${p.symbol} position`}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Paper account */}
      <section className="mt-4 rounded-3xl border border-zinc-800 bg-zinc-900 p-4">
        <button onClick={() => setShowPaper((v) => !v)} className="flex w-full items-center justify-between text-left">
          <h2 className="text-sm font-bold">Paper account</h2>
          <span className="text-zinc-400">{showPaper ? '▲' : '▼'}</span>
        </button>
        <div className="mt-2 grid grid-cols-3 gap-2 text-center text-sm">
          <div className="rounded-xl bg-zinc-950 p-2"><div className="text-[10px] text-zinc-400">Cash (paper)</div><b className="tabular-nums">{formatUsd(paper.cash)}</b></div>
          <div className="rounded-xl bg-zinc-950 p-2"><div className="text-[10px] text-zinc-400">Locked margin</div><b className="tabular-nums">{formatUsd(lockedMargin)}</b></div>
          <div className="rounded-xl bg-zinc-950 p-2"><div className="text-[10px] text-zinc-400">Equity</div><b className="tabular-nums">{formatUsd(equity)}</b></div>
        </div>
        <div className="mt-2 flex justify-between text-sm text-zinc-400">
          <span>Unrealized P&amp;L</span>
          <b className={`tabular-nums ${unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {unrealizedPnl >= 0 ? '+' : ''}{formatUsd(unrealizedPnl)}
          </b>
        </div>
        {showPaper && (
          <div className="mt-3 text-sm">
            <div className="flex gap-2">
              <button onClick={doTopUp} className="btn !w-auto flex-1 !bg-emerald-500 !text-zinc-950">+ $1,000 paper funds</button>
              <button onClick={doReset} className="btn !w-auto flex-1 !bg-zinc-800">Reset account</button>
            </div>
            <p className="mt-2 text-[11px] leading-snug text-zinc-500">
              Paper funds are virtual — topping up costs nothing and moves no real money.
              Positions auto-liquidate at their estimated liquidation price.
            </p>
            <h3 className="mt-4 text-xs font-bold uppercase tracking-wider text-zinc-400">Trade history</h3>
            {paper.trades.length === 0 ? (
              <p className="mt-1 text-xs text-zinc-500">No closed trades yet.</p>
            ) : (
              <div className="mt-2 space-y-1.5">
                {paper.trades.slice(0, 8).map((t) => (
                  <div key={t.id} className="flex items-center justify-between rounded-xl bg-zinc-950 px-3 py-2 text-xs">
                    <span>
                      <b>{t.symbol}</b> {t.direction.toUpperCase()} · {formatNum(Math.abs(t.baseAmount), 4)} @ {formatUsd(t.entryPrice)} → {formatUsd(t.exitPrice)}
                      {t.liquidated && <span className="ml-1 rounded bg-rose-900 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">LIQUIDATED</span>}
                    </span>
                    <b className={`tabular-nums ${t.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {t.pnl >= 0 ? '+' : ''}{formatUsd(t.pnl)}
                    </b>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Wallet — optional */}
      <section className="mt-4 rounded-3xl border border-zinc-800 bg-zinc-900 p-4">
        <button onClick={() => setShowWallet((v) => !v)} className="flex w-full items-center justify-between text-left">
          <h2 className="text-sm font-bold">Wallet — optional</h2>
          <span className="text-zinc-400">{showWallet ? '▲' : '▼'}</span>
        </button>
        {showWallet && (
          <div className="mt-2 text-sm">
            {!wallet.connected ? (
              <p className="text-zinc-400">
                Connecting a wallet is <b className="text-zinc-100">optional</b> — paper trading works
                without one. Connect only to see your own mainnet balances, or to trade for real on Drift.
              </p>
            ) : (
              <div>
                <div className="flex justify-between text-zinc-400">
                  <span>Connected</span><b className="text-zinc-100">{shortAddr(wallet.publicKey)}</b>
                </div>
                <div className="mt-1 flex justify-between text-zinc-400">
                  <span>SOL (mainnet)</span><b className="text-zinc-100 tabular-nums">{walletBal ? formatNum(walletBal.solBalance, 4) : '…'}</b>
                </div>
                <div className="mt-1 flex justify-between text-zinc-400">
                  <span>USDC (mainnet)</span><b className="text-zinc-100 tabular-nums">{walletBal ? formatUsd(walletBal.usdcBalance) : '…'}</b>
                </div>
                <a
                  href={driftTradeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn mt-3 block !bg-emerald-500 text-center !text-zinc-950"
                >
                  Trade for real on Drift ↗
                </a>
                <p className="mt-2 text-[11px] leading-snug text-zinc-500">
                  Real trading happens on drift.trade with your own wallet and your own funds.
                  Pocket Perps never touches your funds — paper trades here are only a simulation.
                </p>
              </div>
            )}
          </div>
        )}
      </section>

      <footer className="mt-6 text-center text-[11px] leading-snug text-zinc-500">
        Pocket Perps — Solana Perps &amp; Prediction Markets hackathon entry.<br />
        Live prices from Drift mainnet (Pyth Lazer oracles). Trades are simulated paper trades
        at live prices — no real money moves in this demo.<br />
        Not financial advice. Never trade with money you cannot afford to lose.
      </footer>

      {/* Toast */}
      {toast && (
        <div className="fixed inset-x-4 bottom-4 z-50 rounded-2xl border border-zinc-700 bg-zinc-900 p-3 text-sm shadow-2xl">
          {toast}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
