// Pocket Perps — Drift MAINNET live data, read-only.
// Why this approach (read RESEARCH.md for the full story):
// - Every devnet venue is dead: Drift devnet can't load its own spot markets
//   (program uses an 808-byte SpotMarket struct, on-chain state is still 776),
//   Adrena devnet has 0 pools / 0 custodies / 0 oracles, Zeta shut down May 2025.
// - Drift MAINNET is live, but neither SDK 2.156.0-stable nor 2.163.0-beta.13 can
//   Borsh-decode its perp-market accounts (the deployed program's layout differs
//   from both SDKs' IDLs), and DriftClient.subscribe() 429s the public RPC.
// - So we read mainnet LIGHT: 6 getAccountInfo calls per poll, no subscribe,
//   no program-account scan, no decode of the full market struct:
//     * perp-market PDA -> raw bytes: oracle pubkey @40, maintenance margin
//       u32 LE @1140, name @1000, market index u16 @1160 (all verified live
//       against mainnet on 4 Dec 2026: SOL 3%, BTC 2%, ETH 2%).
//     * PythLazerClient (from @drift-labs/sdk) reads Drift's actual Pyth Lazer
//       oracle account -> live price. Same oracle Drift itself uses.
// - No writes, no wallet needed for prices. Trades in this app are PAPER trades
//   (see lib/paper.ts) simulated at these live prices — stated honestly in the
//   UI, README and video. Real execution is an optional link-out to drift.trade.
import { Buffer } from 'buffer';
import {
  initialize,
  PythLazerClient,
  getPerpMarketPublicKeySync,
  convertToNumber,
  PRICE_PRECISION,
} from '@drift-labs/sdk';
import { Connection, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddress } from '@solana/spl-token';

export const MAINNET_RPC = 'https://api.mainnet-beta.solana.com';

// Public RPC fallback chain for the market read. api.mainnet-beta.solana.com
// rate-limits aggressively (429, and 403 for browser requests once limited) —
// a single IP doing our PoCs + warm daemons hit the limit on 4 Dec 2026.
// The light read only needs getAccountInfo, which publicnode and GenesysGo
// both serve without a key (publicnode blocks getProgramAccounts, which we
// never call). No private keys here: these are public endpoints, safe to
// ship in a client-side demo.
export const RPC_ENDPOINTS = [
  MAINNET_RPC,
  'https://solana-rpc.publicnode.com',
  'https://ssc-dao.genesysgo.net',
];

const connectionCache = new Map<string, Connection>();
let healthyEndpointIdx = 0;

function getConnection(endpoint: string): Connection {
  let conn = connectionCache.get(endpoint);
  if (!conn) {
    conn = new Connection(endpoint, 'confirmed');
    connectionCache.set(endpoint, conn);
  }
  return conn;
}

/** Try each RPC endpoint in turn (starting from the last healthy one) and
 *  return the first that yields at least one live price. Throws if all fail. */
async function fetchMarketsFromEndpoints(): Promise<MarketInfo[]> {
  const order = RPC_ENDPOINTS.map((_, i) => (healthyEndpointIdx + i) % RPC_ENDPOINTS.length);
  let lastError: unknown = null;
  for (const idx of order) {
    try {
      const markets = await readMarkets(getConnection(RPC_ENDPOINTS[idx]));
      if (markets.some((m) => m.price > 0)) {
        healthyEndpointIdx = idx;
        return markets;
      }
      lastError = new Error(`no live price from ${RPC_ENDPOINTS[idx]}`);
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError ?? new Error('all RPC endpoints failed');
}

export async function fetchMarkets(_connection?: Connection): Promise<MarketInfo[]> {
  return fetchMarketsFromEndpoints();
}

async function readMarkets(connection: Connection): Promise<MarketInfo[]> {
  const programId = getProgramId();
  const lazer = new PythLazerClient(connection);
  const out: MarketInfo[] = [];
  for (let i = 0; i < TRADE_MARKETS.length; i++) {
    const tm = TRADE_MARKETS[i];
    let price = 0;
    let maintMargin = 0.05;
    let active = false;
    try {
      const pda = getPerpMarketPublicKeySync(programId, tm.index);
      const info = await connection.getAccountInfo(pda);
      let oracle: PublicKey | null = null;
      if (info && info.data && info.data.length >= OFF_MARKET_INDEX + 2) {
        const data = Buffer.from(info.data);
        const idx = data.readUInt16LE(OFF_MARKET_INDEX);
        if (idx === tm.index) {
          oracle = new PublicKey(data.subarray(OFF_ORACLE, OFF_ORACLE + 32));
          const mm = data.readUInt32LE(OFF_MAINT_MARGIN);
          if (mm > 0 && mm < 10000) maintMargin = mm / 10000;
        }
      }
      if (!oracle) oracle = getConfigOracle(tm.index);
      if (oracle) {
        const oracleData = await lazer.getOraclePriceData(oracle);
        price = convertToNumber(oracleData.price, PRICE_PRECISION);
        active = price > 0;
      }
    } catch (e) {
      // Fail fast on the first market: a dead/rate-limited endpoint (403/429)
      // will fail every market the same way — abort the endpoint at once so
      // the fallback chain moves on instead of burning 3 failed requests.
      // Later markets keep the per-market catch (one bad market must not
      // kill the whole read).
      if (i === 0) throw e;
    }
    out.push({ index: tm.index, symbol: tm.symbol, name: tm.name, price, maintMargin, active });
  }
  return out;
}
export const USDC_MAINNET_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');

// Perp-market account raw layout (mainnet, 1216 bytes incl. 8-byte discriminator).
// Offsets verified live 4 Dec 2026 (oracle matches SDK config, market_index 0/1/2).
const OFF_ORACLE = 40; // publicKey, 32 bytes
const OFF_NAME = 1000; // [u8; 32] ASCII, e.g. "SOL-PERP"
const OFF_MAINT_MARGIN = 1140; // u32 LE, MARGIN_PRECISION = 10000
const OFF_MARKET_INDEX = 1160; // u16 LE

// The three markets this app trades. Indices are stable on Drift mainnet.
export const TRADE_MARKETS = [
  { index: 0, symbol: 'SOL', name: 'SOL-PERP', baseDecimals: 9 },
  { index: 1, symbol: 'BTC', name: 'BTC-PERP', baseDecimals: 9 },
  { index: 2, symbol: 'ETH', name: 'ETH-PERP', baseDecimals: 9 },
] as const;

export type MarketInfo = {
  index: number;
  symbol: string;
  name: string;
  price: number; // oracle price, USD (live, Drift mainnet Pyth Lazer oracle)
  maintMargin: number; // fraction, e.g. 0.03
  active: boolean;
};

// Program ID + oracle fallback, from the SDK's own mainnet-beta config.
// Used only if the raw market-account parse fails for a market.
let cachedProgramId: PublicKey | null = null;
let cachedOracles: Map<number, PublicKey> | null = null;

function getProgramId(): PublicKey {
  if (!cachedProgramId) {
    const sdkConfig = initialize({ env: 'mainnet-beta' });
    cachedProgramId = new PublicKey(sdkConfig.DRIFT_PROGRAM_ID);
  }
  return cachedProgramId;
}

function getConfigOracle(marketIndex: number): PublicKey | null {
  if (!cachedOracles) {
    cachedOracles = new Map();
    try {
      const sdkConfig = initialize({ env: 'mainnet-beta' });
      for (const m of sdkConfig.PERP_MARKETS as Array<{ marketIndex: number; oracle: PublicKey | string }>) {
        cachedOracles.set(m.marketIndex, m.oracle instanceof PublicKey ? m.oracle : new PublicKey(m.oracle));
      }
    } catch {
      // ignore — raw parse is the primary path
    }
  }
  return cachedOracles.get(marketIndex) ?? null;
}

/** Read-only mainnet wallet balances (optional wallet section). No signing. */
export async function fetchWalletBalances(
  connection: Connection,
  walletPubkey: PublicKey,
): Promise<{ solBalance: number; usdcBalance: number }> {
  let solBalance = 0;
  let usdcBalance = 0;
  try {
    solBalance = (await connection.getBalance(walletPubkey)) / 1e9;
  } catch { /* ignore */ }
  try {
    const ata = await getAssociatedTokenAddress(USDC_MAINNET_MINT, walletPubkey);
    const bal = await connection.getTokenAccountBalance(ata);
    usdcBalance = Number(bal.value.amount) / 1e6;
  } catch { /* no ATA yet */ }
  return { solBalance, usdcBalance };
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

export function formatUsd(n: number, dp = 2): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: dp, maximumFractionDigits: dp });
}

export function formatNum(n: number, dp = 2): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
