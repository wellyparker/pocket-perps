// Pocket Perps — Drift (devnet) integration.
// SDK pinned to stable 2.156.0 (the `latest` beta 2.163.0-beta.13 fails to decode
// devnet perp-market accounts — Union decode error in findAllMarketAndOracles).
// All money here is devnet test money (mock USDC + devnet SOL), no real value.
import {
  BN,
  BulkAccountLoader,
  DriftClient,
  MarketType,
  OrderType,
  PositionDirection,
  PRICE_PRECISION,
  QUOTE_PRECISION,
  BASE_PRECISION,
  convertToNumber,
  getMarketOrderParams,
  initialize,
} from '@drift-labs/sdk';
import { Connection, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddress } from '@solana/spl-token';

export const DEVNET_RPC = 'https://api.devnet.solana.com';
export const USDC_DEVNET_MINT = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
export const USDC_SPOT_MARKET_INDEX = 0;

// The three markets this app trades. Indices are stable on Drift devnet.
export const TRADE_MARKETS = [
  { index: 0, symbol: 'SOL', name: 'SOL-PERP', baseDecimals: 9 },
  { index: 1, symbol: 'BTC', name: 'BTC-PERP', baseDecimals: 9 },
  { index: 2, symbol: 'ETH', name: 'ETH-PERP', baseDecimals: 9 },
] as const;

export type MarketInfo = {
  index: number;
  symbol: string;
  name: string;
  price: number; // oracle price, USD
  maintMargin: number; // fraction, e.g. 0.05
  active: boolean;
};

export type PositionInfo = {
  marketIndex: number;
  symbol: string;
  direction: 'long' | 'short';
  baseAmount: number; // in base units (e.g. SOL)
  entryPrice: number;
  markPrice: number;
  unrealizedPnl: number; // USDC
  liqPrice: number | null; // estimated, USD
};

export type AccountInfo = {
  hasAccount: boolean;
  totalCollateral: number; // USDC
  freeCollateral: number; // USDC
  leverage: number; // e.g. 2.5
  health: number; // 0..100 (100 = safest)
  unrealizedPnl: number; // USDC
  usdcBalance: number; // wallet USDC (devnet), USDC
  solBalance: number; // wallet SOL (devnet)
};

// Minimal wallet interface (what the wallet-adapter gives us). DriftClient only
// calls publicKey / signTransaction / signAllTransactions, so we pass the
// adapter wallet straight through — do NOT wrap it in Anchor's `Wallet`
// (that constructor expects a Keypair and would break adapter wallets).
export type AdapterWallet = {
  publicKey: PublicKey | null;
  signTransaction: <T>(tx: T) => Promise<T>;
  signAllTransactions: <T>(txs: T[]) => Promise<T[]>;
};

export async function createDriftClient(
  connection: Connection,
  wallet: AdapterWallet,
): Promise<DriftClient> {
  const sdkConfig = initialize({ env: 'devnet' });
  const client = new DriftClient({
    connection,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    wallet: wallet as any,
    programID: new PublicKey(sdkConfig.DRIFT_PROGRAM_ID),
    accountSubscription: {
      type: 'polling',
      accountLoader: new BulkAccountLoader(connection, 'confirmed', 1000),
    },
  });
  await client.subscribe();
  return client;
}

export async function fetchMarkets(client: DriftClient): Promise<MarketInfo[]> {
  const out: MarketInfo[] = [];
  for (const tm of TRADE_MARKETS) {
    try {
      const oracle = client.getOracleDataForPerpMarket(tm.index);
      const price = oracle && oracle.price ? convertToNumber(oracle.price, PRICE_PRECISION) : 0;
      let maintMargin = 0.05;
      let active = true;
      try {
        const acct = client.getPerpMarketAccount(tm.index);
        if (acct) {
          // marginRatioMaintenance is a plain number (raw, MARGIN_PRECISION=10000):
          // 400 = 4% maintenance margin.
          maintMargin = acct.marginRatioMaintenance / 10000;
          active = 'active' in (acct.status as Record<string, unknown>);
        }
      } catch {
        // keep defaults
      }
      out.push({ index: tm.index, symbol: tm.symbol, name: tm.name, price, maintMargin, active });
    } catch {
      out.push({ index: tm.index, symbol: tm.symbol, name: tm.name, price: 0, maintMargin: 0.05, active: false });
    }
  }
  return out;
}

export async function fetchAccount(
  connection: Connection,
  client: DriftClient,
  walletPubkey: PublicKey,
): Promise<AccountInfo> {
  const empty: AccountInfo = {
    hasAccount: false, totalCollateral: 0, freeCollateral: 0, leverage: 0,
    health: 100, unrealizedPnl: 0, usdcBalance: 0, solBalance: 0,
  };
  // Wallet balances (devnet)
  try {
    empty.solBalance = (await connection.getBalance(walletPubkey)) / 1e9;
  } catch { /* ignore */ }
  try {
    const ata = await getAssociatedTokenAddress(USDC_DEVNET_MINT, walletPubkey);
    const bal = await connection.getTokenAccountBalance(ata);
    empty.usdcBalance = Number(bal.value.amount) / 1e6;
  } catch { /* no ATA yet */ }

  const user = client.getUser();
  try {
    await user.subscribe();
  } catch {
    return empty; // no Drift account yet
  }
  empty.hasAccount = true;
  try { empty.totalCollateral = convertToNumber(user.getTotalCollateral(), QUOTE_PRECISION); } catch { /* ignore */ }
  try { empty.freeCollateral = convertToNumber(user.getFreeCollateral(), QUOTE_PRECISION); } catch { /* ignore */ }
  try { empty.leverage = convertToNumber(user.getLeverage(), new BN(10000)); } catch { /* ignore */ }
  try { empty.health = user.getHealth(); } catch { /* ignore */ }
  try { empty.unrealizedPnl = convertToNumber(user.getUnrealizedPNL(), QUOTE_PRECISION); } catch { /* ignore */ }
  return empty;
}

export async function fetchPositions(
  client: DriftClient,
  markets: MarketInfo[],
  accountLeverage: number,
): Promise<PositionInfo[]> {
  const user = client.getUser();
  const out: PositionInfo[] = [];
  for (const m of markets) {
    let pos;
    try { pos = user.getPerpPosition(m.index); } catch { continue; }
    if (!pos) continue;
    const baseAmount = convertToNumber(pos.baseAssetAmount, BASE_PRECISION);
    if (baseAmount === 0) continue;
    const entryPrice = pos.quoteEntryAmount && baseAmount !== 0
      ? Math.abs(convertToNumber(pos.quoteEntryAmount, QUOTE_PRECISION) / baseAmount)
      : m.price;
    const direction: 'long' | 'short' = baseAmount > 0 ? 'long' : 'short';
    // Per-position unrealized PnL
    let pnl = 0;
    try { pnl = convertToNumber(user.getUnrealizedPNL(true, m.index), QUOTE_PRECISION); } catch { /* ignore */ }
    out.push({
      marketIndex: m.index,
      symbol: m.symbol,
      direction,
      baseAmount,
      entryPrice,
      markPrice: m.price,
      unrealizedPnl: pnl,
      liqPrice: estimateLiqPrice(m.price, direction, Math.max(1, accountLeverage), m.maintMargin),
    });
  }
  return out;
}

/** Estimated liquidation price (long: below entry, short: above entry). */
export function estimateLiqPrice(
  price: number,
  direction: 'long' | 'short',
  leverage: number,
  maintMargin: number,
): number | null {
  if (!price || !leverage || leverage <= 0) return null;
  const drop = Math.max(0, 1 / leverage - maintMargin);
  if (drop <= 0) return null;
  const liq = direction === 'long' ? price * (1 - drop) : price * (1 + drop);
  return liq > 0 ? liq : null;
}

/** Pre-trade risk preview — the "risk first" panel. */
export function previewTrade(
  price: number,
  sizeUsd: number,
  leverage: number,
  direction: 'long' | 'short',
  maintMargin: number,
): { notional: number; margin: number; maxLoss: number; liqPrice: number | null; baseAmount: number } {
  const notional = sizeUsd;
  const margin = sizeUsd / Math.max(1, leverage);
  const baseAmount = price > 0 ? sizeUsd / price : 0;
  return {
    notional,
    margin,
    // Worst case you lose the margin you put up (cross-margin can lose more;
    // we state this plainly in the UI).
    maxLoss: margin,
    liqPrice: estimateLiqPrice(price, direction, leverage, maintMargin),
    baseAmount,
  };
}

export async function ensureAccountAndDeposit(
  client: DriftClient,
  walletPubkey: PublicKey,
  amountUsdc: number,
): Promise<string> {
  const ata = await getAssociatedTokenAddress(USDC_DEVNET_MINT, walletPubkey);
  const amount = new BN(Math.round(amountUsdc * 1e6)); // USDC has 6 decimals
  const user = client.getUser();
  let hasAccount = false;
  try {
    await user.subscribe();
    hasAccount = true;
  } catch { /* no account */ }
  if (!hasAccount) {
    // initializeUserAccountAndDepositCollateral returns [txSig, userAccountPubkey]
    const [sig] = await client.initializeUserAccountAndDepositCollateral(amount, ata, USDC_SPOT_MARKET_INDEX);
    return sig;
  }
  return client.deposit(amount, USDC_SPOT_MARKET_INDEX, ata);
}

export async function withdrawCollateral(
  client: DriftClient,
  walletPubkey: PublicKey,
  amountUsdc: number,
): Promise<string> {
  const ata = await getAssociatedTokenAddress(USDC_DEVNET_MINT, walletPubkey);
  const amount = new BN(Math.round(amountUsdc * 1e6));
  return client.withdraw(amount, USDC_SPOT_MARKET_INDEX, ata);
}

export async function placeMarketOrder(
  client: DriftClient,
  marketIndex: number,
  direction: 'long' | 'short',
  baseAmount: number, // in base units, e.g. 0.1 SOL
): Promise<string> {
  const params = getMarketOrderParams({
    marketIndex,
    marketType: MarketType.PERP,
    direction: direction === 'long' ? PositionDirection.LONG : PositionDirection.SHORT,
    baseAssetAmount: new BN(Math.round(baseAmount * 1e9)),
  });
  return client.placePerpOrder(params);
}

export async function closePosition(client: DriftClient, marketIndex: number): Promise<string> {
  return client.closePosition(marketIndex);
}

export function formatUsd(n: number, dp = 2): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: dp, maximumFractionDigits: dp });
}

export function formatNum(n: number, dp = 2): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
