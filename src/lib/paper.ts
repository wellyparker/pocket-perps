// Pocket Perps — PAPER trading engine (simulation, no real money, no on-chain tx).
// Trades fill instantly at the live Drift mainnet oracle price (see lib/drift.ts),
// positions track live unrealized P&L, and closes settle against the paper balance.
// Everything is local state, persisted in localStorage. Honest by design: the UI,
// README and video all label this as simulated paper trading.
import { estimateLiqPrice, type MarketInfo } from './drift';

export const PAPER_START_BALANCE = 1000; // virtual USDC
const STORAGE_KEY = 'pocket-perps-paper-v1';

export type PaperPosition = {
  id: string;
  marketIndex: number;
  symbol: string;
  direction: 'long' | 'short';
  baseAmount: number; // base units (e.g. SOL)
  entryPrice: number; // USD, live mark at fill
  margin: number; // USDC locked
  leverage: number;
  openedAt: number; // epoch ms
};

export type PaperTrade = {
  id: string;
  symbol: string;
  direction: 'long' | 'short';
  baseAmount: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number; // realized, USDC
  liquidated: boolean;
  openedAt: number;
  closedAt: number;
};

export type PaperAccount = {
  cash: number; // free virtual USDC (margin for open positions is locked, not in cash)
  positions: PaperPosition[];
  trades: PaperTrade[]; // closed, newest first
  createdAt: number;
};

export type PaperPositionView = PaperPosition & {
  markPrice: number;
  unrealizedPnl: number; // USDC
  liqPrice: number | null;
  value: number; // margin + unrealizedPnl
};

export function freshPaperAccount(): PaperAccount {
  return { cash: PAPER_START_BALANCE, positions: [], trades: [], createdAt: Date.now() };
}

export function loadPaper(): PaperAccount {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return freshPaperAccount();
    const parsed = JSON.parse(raw) as PaperAccount;
    if (typeof parsed.cash !== 'number' || !Array.isArray(parsed.positions) || !Array.isArray(parsed.trades)) {
      return freshPaperAccount();
    }
    return parsed;
  } catch {
    return freshPaperAccount();
  }
}

export function savePaper(account: PaperAccount): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(account));
  } catch {
    // storage full/blocked — paper state stays in memory for the session
  }
}

export function paperLockedMargin(account: PaperAccount): number {
  return account.positions.reduce((sum, p) => sum + p.margin, 0);
}

export function paperUnrealizedPnl(account: PaperAccount, markets: MarketInfo[]): number {
  return paperPositionViews(account, markets).reduce((sum, p) => sum + p.unrealizedPnl, 0);
}

export function paperEquity(account: PaperAccount, markets: MarketInfo[]): number {
  return account.cash + paperLockedMargin(account) + paperUnrealizedPnl(account, markets);
}

export function paperPositionViews(account: PaperAccount, markets: MarketInfo[]): PaperPositionView[] {
  return account.positions.map((p) => {
    const m = markets.find((x) => x.index === p.marketIndex);
    const markPrice = m?.price ?? p.entryPrice;
    const maintMargin = m?.maintMargin ?? 0.05;
    const pnl = p.direction === 'long'
      ? (markPrice - p.entryPrice) * p.baseAmount
      : (p.entryPrice - markPrice) * p.baseAmount;
    return {
      ...p,
      markPrice,
      unrealizedPnl: pnl,
      liqPrice: estimateLiqPrice(p.entryPrice, p.direction, p.leverage, maintMargin),
      value: p.margin + pnl,
    };
  });
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function openPaperPosition(
  account: PaperAccount,
  market: MarketInfo,
  direction: 'long' | 'short',
  sizeUsd: number,
  leverage: number,
): { account: PaperAccount; position?: PaperPosition; error?: string } {
  if (!market || market.price <= 0) return { account, error: 'Live price not loaded yet — try again in a few seconds.' };
  if (sizeUsd <= 0) return { account, error: 'Size must be above $0.' };
  const margin = sizeUsd / Math.max(1, leverage);
  if (margin > account.cash) {
    return { account, error: `Need $${margin.toFixed(2)} margin — you have $${account.cash.toFixed(2)} paper cash. Lower size/leverage or top up.` };
  }
  const position: PaperPosition = {
    id: newId(),
    marketIndex: market.index,
    symbol: market.symbol,
    direction,
    baseAmount: sizeUsd / market.price,
    entryPrice: market.price,
    margin,
    leverage,
    openedAt: Date.now(),
  };
  return {
    account: { ...account, cash: account.cash - margin, positions: [...account.positions, position] },
    position,
  };
}

export function closePaperPosition(
  account: PaperAccount,
  positionId: string,
  markPrice: number,
): { account: PaperAccount; trade?: PaperTrade } {
  const pos = account.positions.find((p) => p.id === positionId);
  if (!pos) return { account };
  const pnl = pos.direction === 'long'
    ? (markPrice - pos.entryPrice) * pos.baseAmount
    : (pos.entryPrice - markPrice) * pos.baseAmount;
  const trade: PaperTrade = {
    id: pos.id,
    symbol: pos.symbol,
    direction: pos.direction,
    baseAmount: pos.baseAmount,
    entryPrice: pos.entryPrice,
    exitPrice: markPrice,
    pnl,
    liquidated: false,
    openedAt: pos.openedAt,
    closedAt: Date.now(),
  };
  return {
    account: {
      ...account,
      cash: account.cash + pos.margin + pnl,
      positions: account.positions.filter((p) => p.id !== positionId),
      trades: [trade, ...account.trades].slice(0, 50),
    },
    trade,
  };
}

/** Auto-liquidate positions whose mark has crossed their estimated liquidation price.
 *  Settles at the liq price (max loss = margin). Returns liquidated trades, if any. */
export function liquidatePaperPositions(
  account: PaperAccount,
  markets: MarketInfo[],
): { account: PaperAccount; liquidated: PaperTrade[] } {
  const views = paperPositionViews(account, markets);
  const liquidated: PaperTrade[] = [];
  let next = account;
  for (const v of views) {
    if (!v.liqPrice) continue;
    const breached = v.direction === 'long' ? v.markPrice <= v.liqPrice : v.markPrice >= v.liqPrice;
    if (!breached) continue;
    const trade: PaperTrade = {
      id: v.id,
      symbol: v.symbol,
      direction: v.direction,
      baseAmount: v.baseAmount,
      entryPrice: v.entryPrice,
      exitPrice: v.liqPrice,
      pnl: -v.margin, // max loss
      liquidated: true,
      openedAt: v.openedAt,
      closedAt: Date.now(),
    };
    liquidated.push(trade);
    next = {
      ...next,
      cash: next.cash + 0, // margin lost entirely; nothing returns
      positions: next.positions.filter((p) => p.id !== v.id),
      trades: [trade, ...next.trades].slice(0, 50),
    };
  }
  return { account: next, liquidated };
}

export function topUpPaper(account: PaperAccount, amount = PAPER_START_BALANCE): PaperAccount {
  return { ...account, cash: account.cash + amount };
}
