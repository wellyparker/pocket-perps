// Pocket Perps — trade Drift perpetuals from your phone. Risk shown first.
// Solana devnet only. All money is test money (devnet SOL + mock USDC).
import './polyfills';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Connection, PublicKey } from '@solana/web3.js';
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
import type { DriftClient } from '@drift-labs/sdk';
import {
  DEVNET_RPC,
  TRADE_MARKETS,
  closePosition,
  createDriftClient,
  ensureAccountAndDeposit,
  fetchAccount,
  fetchMarkets,
  fetchPositions,
  formatNum,
  formatUsd,
  placeMarketOrder,
  previewTrade,
  withdrawCollateral,
  type AccountInfo,
  type MarketInfo,
  type PositionInfo,
} from './lib/drift';

const SIZE_PRESETS = [10, 25, 50, 100];
const LEV_PRESETS = [1, 2, 3, 5, 10];

function shortAddr(pk: PublicKey | null): string {
  if (!pk) return '';
  const s = pk.toBase58();
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function solscanTx(sig: string): string {
  return `https://solscan.io/tx/${sig}?cluster=devnet`;
}

export default function App() {
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);
  return (
    <ConnectionProvider endpoint={DEVNET_RPC}>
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
  const [client, setClient] = useState<DriftClient | null>(null);
  const [clientErr, setClientErr] = useState('');
  const [markets, setMarkets] = useState<MarketInfo[]>([]);
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [positions, setPositions] = useState<PositionInfo[]>([]);
  const [selected, setSelected] = useState(0);
  const [direction, setDirection] = useState<'long' | 'short'>('long');
  const [sizeUsd, setSizeUsd] = useState(25);
  const [leverage, setLeverage] = useState(3);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState<{ msg: string; sig?: string } | null>(null);
  const [depositAmt, setDepositAmt] = useState('10');
  const [showAccount, setShowAccount] = useState(false);
  const refreshTimer = useRef<number | undefined>(undefined);

  const selectedMarket = markets.find((m) => m.index === selected) ?? markets[0];
  const preview = useMemo(() => {
    if (!selectedMarket || selectedMarket.price <= 0) return null;
    return previewTrade(selectedMarket.price, sizeUsd, leverage, direction, selectedMarket.maintMargin);
  }, [selectedMarket, sizeUsd, leverage, direction]);

  const showToast = useCallback((msg: string, sig?: string) => {
    setToast({ msg, sig });
    window.setTimeout(() => setToast(null), 12000);
  }, []);

  // Create Drift client when wallet connects.
  useEffect(() => {
    let cancelled = false;
    setClient(null);
    setAccount(null);
    setPositions([]);
    setClientErr('');
    if (!wallet.connected || !wallet.publicKey || !wallet.signTransaction) return;
    (async () => {
      try {
        const c = await createDriftClient(connection, {
          publicKey: wallet.publicKey,
          signTransaction: wallet.signTransaction as <T>(tx: T) => Promise<T>,
          signAllTransactions: wallet.signAllTransactions as <T>(txs: T[]) => Promise<T[]>,
        });
        if (!cancelled) setClient(c);
      } catch (e) {
        if (!cancelled) setClientErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet.connected, wallet.publicKey]);

  // Poll markets + account + positions (pause when tab hidden).
  const refresh = useCallback(async () => {
    if (document.hidden) return;
    if (!client) {
      // Still fetch public market prices even without a wallet, via a temp client.
      return;
    }
    try {
      const [ms, acc] = await Promise.all([
        fetchMarkets(client),
        wallet.publicKey ? fetchAccount(connection, client, wallet.publicKey) : Promise.resolve(null),
      ]);
      setMarkets(ms);
      if (acc) {
        setAccount(acc);
        const ps = await fetchPositions(client, ms, Math.max(1, acc.leverage || 1));
        setPositions(ps);
      }
    } catch {
      // transient RPC hiccup — next poll retries
    }
  }, [client, connection, wallet.publicKey]);

  // Public price polling without a wallet: use a lightweight read-only client.
  const refreshPublic = useCallback(async () => {
    if (document.hidden || client) return;
    try {
      const { DriftClient: DC, initialize, BulkAccountLoader } = await import('@drift-labs/sdk');
      const sdkConfig = initialize({ env: 'devnet' });
      const tmp = new DC({
        connection,
        wallet: { publicKey: PublicKey.default } as never,
        programID: new PublicKey(sdkConfig.DRIFT_PROGRAM_ID),
        accountSubscription: { type: 'polling', accountLoader: new BulkAccountLoader(connection, 'confirmed', 1000) },
      });
      await tmp.subscribe();
      setMarkets(await fetchMarkets(tmp));
      await tmp.unsubscribe();
    } catch {
      // ignore — retry next tick
    }
  }, [client, connection]);

  useEffect(() => {
    refreshPublic();
    refresh();
    refreshTimer.current = window.setInterval(() => { refresh(); refreshPublic(); }, 15000);
    return () => window.clearInterval(refreshTimer.current);
  }, [refresh, refreshPublic]);

  const doDeposit = async () => {
    if (!client || !wallet.publicKey) return;
    const amt = Number(depositAmt);
    if (!amt || amt <= 0) { showToast('Enter an amount above 0.'); return; }
    setBusy('deposit');
    try {
      const sig = await ensureAccountAndDeposit(client, wallet.publicKey, amt);
      showToast(`Deposited ${formatUsd(amt)} USDC into Drift.`, sig);
      await refresh();
    } catch (e) {
      showToast(`Deposit failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(''); }
  };

  const doWithdraw = async () => {
    if (!client || !wallet.publicKey || !account) return;
    const amt = account.freeCollateral;
    if (amt <= 0) { showToast('Nothing free to withdraw.'); return; }
    setBusy('withdraw');
    try {
      const sig = await withdrawCollateral(client, wallet.publicKey, Math.floor(amt * 100) / 100);
      showToast(`Withdrew ${formatUsd(amt)} USDC.`, sig);
      await refresh();
    } catch (e) {
      showToast(`Withdraw failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(''); }
  };

  const doTrade = async () => {
    if (!client || !selectedMarket || !preview || preview.baseAmount <= 0) return;
    if (!account?.hasAccount) { showToast('Deposit USDC first (see Account).'); setShowAccount(true); return; }
    if (preview.margin > (account?.freeCollateral ?? 0)) {
      showToast(`Need ${formatUsd(preview.margin)} margin — you have ${formatUsd(account?.freeCollateral ?? 0)} free. Deposit more or lower size/leverage.`);
      return;
    }
    setBusy('trade');
    try {
      const sig = await placeMarketOrder(client, selectedMarket.index, direction, preview.baseAmount);
      showToast(`${direction === 'long' ? 'Long' : 'Short'} ${formatNum(preview.baseAmount, 4)} ${selectedMarket.symbol} @ ~${formatUsd(selectedMarket.price)} — filled on Drift devnet.`, sig);
      await refresh();
    } catch (e) {
      showToast(`Trade failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(''); }
  };

  const doClose = async (m: PositionInfo) => {
    if (!client) return;
    setBusy(`close-${m.marketIndex}`);
    try {
      const sig = await closePosition(client, m.marketIndex);
      showToast(`Closed ${m.symbol} ${m.direction}.`, sig);
      await refresh();
    } catch (e) {
      showToast(`Close failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(''); }
  };

  const copyAddr = async () => {
    if (!wallet.publicKey) return;
    try { await navigator.clipboard.writeText(wallet.publicKey.toBase58()); showToast('Wallet address copied.'); } catch { /* ignore */ }
  };

  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col bg-zinc-950 px-4 pb-10 text-zinc-50">
      {/* Header */}
      <header className="flex items-center justify-between pt-4">
        <div>
          <h1 className="text-xl font-black tracking-tight">Pocket Perps</h1>
          <p className="text-[11px] text-zinc-400">Drift perps, made for your phone · <span className="text-emerald-400">Devnet</span> · test money only</p>
        </div>
        <WalletMultiButton className="!rounded-xl !bg-zinc-800 !text-sm" />
      </header>

      {!wallet.connected && (
        <div className="mt-4 rounded-2xl border border-zinc-800 bg-zinc-900 p-4 text-sm text-zinc-300">
          Connect a wallet (Phantom / Solflare, switched to <b className="text-zinc-100">Devnet</b>) to trade.
          Prices below are live from Drift devnet — no wallet needed to look.
        </div>
      )}
      {clientErr && (
        <div className="mt-4 rounded-2xl border border-red-900 bg-red-950 p-4 text-sm text-red-200">
          Could not start Drift client: {clientErr}
        </div>
      )}

      {/* Markets */}
      <section className="mt-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-400">Markets — live</h2>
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
                <div className="text-[10px] text-zinc-400">{m?.active === false ? 'paused' : 'oracle · devnet'}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Trade ticket */}
      {selectedMarket && (
        <section className="mt-4 rounded-3xl border border-zinc-800 bg-zinc-900 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold">Trade {selectedMarket.symbol}-PERP</h2>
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
              <div className="flex justify-between"><span className="text-zinc-400">Entry (mark)</span><b className="tabular-nums">{formatUsd(selectedMarket.price)}</b></div>
              <div className="mt-1 flex justify-between"><span className="text-zinc-400">Size</span><b className="tabular-nums">{formatNum(preview.baseAmount, 4)} {selectedMarket.symbol} · {formatUsd(preview.notional)}</b></div>
              <div className="mt-1 flex justify-between"><span className="text-zinc-400">Margin required</span><b className="tabular-nums">{formatUsd(preview.margin)}</b></div>
              <div className="mt-1 flex justify-between"><span className="text-rose-300">Max loss (your margin)</span><b className="tabular-nums text-rose-300">{formatUsd(preview.maxLoss)}</b></div>
              <div className="mt-1 flex justify-between"><span className="text-zinc-400">Est. liquidation price</span><b className="tabular-nums">{preview.liqPrice ? formatUsd(preview.liqPrice) : '—'}</b></div>
              <p className="mt-2 text-[11px] leading-snug text-zinc-500">
                Cross-margin: in the worst case you can lose more than the margin shown if the market gaps.
                Liquidation price is an estimate from maintenance margin.
              </p>
            </div>
          )}

          <button
            onClick={doTrade}
            disabled={busy === 'trade' || !wallet.connected || !client || !preview}
            className={`btn mt-4 ${direction === 'long' ? 'bg-emerald-500 text-zinc-950' : 'bg-rose-500 text-white'}`}
          >
            {busy === 'trade' ? 'Placing order…' : !wallet.connected ? 'Connect wallet to trade' : `${direction === 'long' ? 'Long' : 'Short'} ${selectedMarket.symbol} · ${formatUsd(sizeUsd)} @ ${leverage}x`}
          </button>
        </section>
      )}

      {/* Positions */}
      <section className="mt-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-400">Positions</h2>
        {!wallet.connected ? (
          <p className="mt-2 text-sm text-zinc-500">Connect a wallet to see positions.</p>
        ) : positions.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-500">No open positions. Your first trade shows up here with live P&amp;L.</p>
        ) : (
          <div className="mt-2 space-y-2">
            {positions.map((p) => (
              <div key={p.marketIndex} className="rounded-2xl border border-zinc-800 bg-zinc-900 p-3">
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
                <div className="mt-1 text-xs text-zinc-400">Est. liq. <b className="text-zinc-100 tabular-nums">{p.liqPrice ? formatUsd(p.liqPrice) : '—'}</b></div>
                <button
                  onClick={() => doClose(p)}
                  disabled={busy === `close-${p.marketIndex}`}
                  className="btn mt-3 !bg-zinc-800 !py-3 text-sm"
                >
                  {busy === `close-${p.marketIndex}` ? 'Closing…' : `Close ${p.symbol} position`}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Account */}
      <section className="mt-4 rounded-3xl border border-zinc-800 bg-zinc-900 p-4">
        <button onClick={() => setShowAccount((v) => !v)} className="flex w-full items-center justify-between text-left">
          <h2 className="text-sm font-bold">Account &amp; funds</h2>
          <span className="text-zinc-400">{showAccount ? '▲' : '▼'}</span>
        </button>
        {wallet.connected && account && (
          <div className="mt-2 grid grid-cols-3 gap-2 text-center text-sm">
            <div className="rounded-xl bg-zinc-950 p-2"><div className="text-[10px] text-zinc-400">Collateral</div><b className="tabular-nums">{formatUsd(account.totalCollateral)}</b></div>
            <div className="rounded-xl bg-zinc-950 p-2"><div className="text-[10px] text-zinc-400">Free</div><b className="tabular-nums">{formatUsd(account.freeCollateral)}</b></div>
            <div className="rounded-xl bg-zinc-950 p-2"><div className="text-[10px] text-zinc-400">Health</div><b className="tabular-nums">{account.health}%</b></div>
          </div>
        )}
        {showAccount && (
          <div className="mt-3 text-sm">
            <div className="flex justify-between text-zinc-400">
              <span>Wallet SOL (devnet)</span><b className="text-zinc-100 tabular-nums">{account ? formatNum(account.solBalance, 4) : '—'}</b>
            </div>
            <div className="mt-1 flex justify-between text-zinc-400">
              <span>Wallet USDC (devnet)</span><b className="text-zinc-100 tabular-nums">{account ? formatUsd(account.usdcBalance) : '—'}</b>
            </div>
            <div className="mt-1 flex justify-between text-zinc-400">
              <span>Leverage</span><b className="text-zinc-100 tabular-nums">{account ? `${formatNum(account.leverage, 2)}x` : '—'}</b>
            </div>
            <div className="mt-1 flex justify-between text-zinc-400">
              <span>Unrealized P&amp;L</span>
              <b className={`tabular-nums ${(account?.unrealizedPnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {account ? formatUsd(account.unrealizedPnl) : '—'}
              </b>
            </div>

            <div className="mt-3 flex gap-2">
              <input
                value={depositAmt}
                onChange={(e) => setDepositAmt(e.target.value.replace(/[^0-9.]/g, ''))}
                inputMode="decimal"
                className="w-24 rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-3 text-center font-bold"
                aria-label="Deposit amount in USDC"
              />
              <button onClick={doDeposit} disabled={busy === 'deposit' || !wallet.connected} className="btn !w-auto flex-1 !bg-emerald-500 !text-zinc-950">
                {busy === 'deposit' ? 'Depositing…' : 'Deposit USDC'}
              </button>
            </div>
            <button onClick={doWithdraw} disabled={busy === 'withdraw' || !account?.hasAccount} className="btn mt-2 !bg-zinc-800">
              {busy === 'withdraw' ? 'Withdrawing…' : 'Withdraw free collateral'}
            </button>

            <div className="mt-4 rounded-2xl bg-zinc-950 p-3">
              <b className="text-xs uppercase tracking-wider text-zinc-400">Get free test funds</b>
              <p className="mt-1 text-xs leading-snug text-zinc-400">
                Devnet money has no real value. Claim SOL, then USDC, then deposit above.
              </p>
              <div className="mt-2 flex gap-2">
                <a className="flex-1 rounded-xl bg-zinc-800 py-2.5 text-center text-sm font-bold" href="https://faucet.solana.com" target="_blank" rel="noreferrer">1 · SOL faucet</a>
                <a className="flex-1 rounded-xl bg-zinc-800 py-2.5 text-center text-sm font-bold" href="https://faucet.circle.com" target="_blank" rel="noreferrer">2 · USDC faucet</a>
              </div>
              {wallet.publicKey && (
                <button onClick={copyAddr} className="mt-2 w-full rounded-xl border border-zinc-700 py-2 text-xs text-zinc-300">
                  Copy my address: {shortAddr(wallet.publicKey)} (paste it in the faucets)
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      <footer className="mt-6 text-center text-[11px] leading-snug text-zinc-500">
        Pocket Perps — Solana Perps &amp; Prediction Markets hackathon entry.<br />
        Built on Drift (devnet). Prices are live oracle prices from Drift devnet.<br />
        Test money only — nothing here has real value.
      </footer>

      {/* Toast */}
      {toast && (
        <div className="fixed inset-x-4 bottom-4 z-50 rounded-2xl border border-zinc-700 bg-zinc-900 p-3 text-sm shadow-2xl">
          <div>{toast.msg}</div>
          {toast.sig && (
            <a href={solscanTx(toast.sig)} target="_blank" rel="noreferrer" className="mt-1 block text-xs text-emerald-400 underline">
              View transaction on Solscan (devnet) ↗
            </a>
          )}
        </div>
      )}
    </div>
  );
}
