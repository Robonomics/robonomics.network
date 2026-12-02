// Live XRT market depth from the Uniswap pools on Ethereum, computed in the browser.
// All pool state is read in two Multicall3 calls: pool prices and tick bitmaps, then the initialized ticks.

const XRT = '0x1f752250f518e419f2f03804e25728c5c6dff73f';
const STATE_VIEW = '0x7ffe42c4a5deea5b0fec41c94c136cf115597227';
const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
const USDC_WETH_V3 = '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640';
const RPCS = ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'];
const GECKO_POOLS = `https://api.geckoterminal.com/api/v2/networks/eth/tokens/${XRT}/pools`;

const SEL = {
  slot0: '3850c7bd',
  liquidity: '1a686502',
  tickBitmap: '5339c296',
  ticks: 'f30dba93',
  getSlot0: 'c815641c',
  getTickBitmap: '1c7ccb4c',
  getTickLiquidity: 'caedab54',
  aggregate3: '82ad56cb',
};

type PoolDef = {
  name: string;
  v4: boolean;
  id: string; // v3 pool address or v4 pool id
  xrtIs0: boolean;
  decXrt: number;
  decQuote: number;
  quoteIsEth: boolean;
  spacing: number;
  fee: number; // v3 fee; v4 reads lpFee from slot0
};

// Every pool that trades the production XRT on Ethereum (GeckoTerminal, checked 2026-12-02).
const POOLS: PoolDef[] = [
  { name: 'XRT / ETH', v4: true, id: '0x2177da2e2c8548e3ce7e8b2053fd0ab0d35268c714ad2e5a916dc23d9d4d6321', xrtIs0: false, decXrt: 9, decQuote: 18, quoteIsEth: true, spacing: 200, fee: 0.01 },
  { name: 'XRT / WETH', v4: false, id: '0x8f779053601e1e7942e874f98bce604852e89fb2', xrtIs0: true, decXrt: 9, decQuote: 18, quoteIsEth: true, spacing: 200, fee: 0.01 },
  { name: 'XRT / USDT', v4: true, id: '0x1734029b75ab3d0b414ca307d52accae0b0f85c1947eb03ff2f23c14270400b9', xrtIs0: true, decXrt: 9, decQuote: 6, quoteIsEth: false, spacing: 90, fee: 0.009 },
  { name: 'XRT / USDC', v4: true, id: '0x549bc82b038bbfe711c2cfcd61e2e48d94839e734718c0639c250ef7bd822d71', xrtIs0: true, decXrt: 9, decQuote: 6, quoteIsEth: false, spacing: 90, fee: 0.009 },
  { name: 'XRT / USDG', v4: true, id: '0x60870b6a07744348ec1378f868461c4a723897fca0ea63558a3c6ce23873f4fc', xrtIs0: true, decXrt: 9, decQuote: 6, quoteIsEth: false, spacing: 90, fee: 0.009 },
  { name: 'XRT / mUSD', v4: true, id: '0x4d893535eab4841ab4870f527e8e4c1a6a8f6f8af3654580048a13186e88cc8c', xrtIs0: true, decXrt: 9, decQuote: 6, quoteIsEth: false, spacing: 90, fee: 0.009 },
  { name: 'XRT / DAI', v4: true, id: '0x933c3ce9b217f8a22a6c38654c8aaf760406aead547177614dc41573cc337f34', xrtIs0: true, decXrt: 9, decQuote: 18, quoteIsEth: false, spacing: 90, fee: 0.009 },
  { name: 'XRT / USDG v3', v4: false, id: '0x779efcdf1dc3fc894ef10076c222e1213545c5dd', xrtIs0: true, decXrt: 9, decQuote: 6, quoteIsEth: false, spacing: 200, fee: 0.01 },
];

type Call = { to: string; data: string };

const word = (v: bigint | number) => {
  let b = BigInt(v);
  if (b < 0n) b += 1n << 256n;
  return b.toString(16).padStart(64, '0');
};
const strip = (h: string) => (h.startsWith('0x') ? h.slice(2) : h);
const readWord = (h: string, byte: number) => BigInt('0x' + h.slice(byte * 2, byte * 2 + 64));
const signed = (v: bigint, bits: number) => {
  const m = 1n << BigInt(bits);
  const x = v & (m - 1n);
  return x >= m / 2n ? x - m : x;
};

function encodeAggregate3(calls: Call[]): string {
  const tuples = calls.map((c) => {
    const d = strip(c.data);
    const len = d.length / 2;
    return word(BigInt(c.to)) + word(1) + word(0x60) + word(len) + d.padEnd(Math.ceil(len / 32) * 64, '0');
  });
  let off = 32 * calls.length;
  const offsets = tuples.map((t) => {
    const o = word(off);
    off += t.length / 2;
    return o;
  });
  return '0x' + SEL.aggregate3 + word(0x20) + word(calls.length) + offsets.join('') + tuples.join('');
}

function decodeAggregate3(hex: string): (string | null)[] {
  const h = strip(hex);
  const arr = Number(readWord(h, 0));
  const n = Number(readWord(h, arr));
  const base = arr + 32;
  const out: (string | null)[] = [];
  for (let i = 0; i < n; i++) {
    const t = base + Number(readWord(h, base + 32 * i));
    const ok = readWord(h, t) !== 0n;
    const d = t + Number(readWord(h, t + 32));
    const len = Number(readWord(h, d));
    out.push(ok ? h.slice((d + 32) * 2, (d + 32 + len) * 2) : null);
  }
  return out;
}

async function rpc(url: string, method: string, params: unknown[]) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result as string;
}

async function multicall(url: string, calls: Call[], block: string) {
  const res = await rpc(url, 'eth_call', [{ to: MULTICALL3, data: encodeAggregate3(calls) }, block]);
  return decodeAggregate3(res);
}

type Seg = { lo: number; hi: number; L: number };
type PoolState = PoolDef & { tick: number; fee: number; segs: Seg[]; quoteUsd: number; price: number };

const usdAtTick = (p: PoolState, t: number) => {
  const r = Math.pow(1.0001, t);
  return p.xrtIs0 ? r * 10 ** (p.decXrt - p.decQuote) * p.quoteUsd : (1 / r) * 10 ** (p.decXrt - p.decQuote) * p.quoteUsd;
};
const tickAtUsd = (p: PoolState, usd: number) => {
  const t = Math.log(usd / p.quoteUsd / 10 ** (p.decXrt - p.decQuote)) / Math.log(1.0001);
  return p.xrtIs0 ? t : -t;
};

// XRT and quote (in USD) a pool would hold if the XRT price were `usd`.
function amounts(p: PoolState, usd: number) {
  const s = Math.pow(1.0001, tickAtUsd(p, usd) / 2);
  let x = 0;
  let q = 0;
  for (const { lo, hi, L } of p.segs) {
    if (L <= 0) continue;
    const sa = Math.pow(1.0001, lo / 2);
    const sb = Math.pow(1.0001, hi / 2);
    const sc = Math.min(Math.max(s, sa), sb);
    const a0 = L * (1 / sc - 1 / sb);
    const a1 = L * (sc - sa);
    if (p.xrtIs0) {
      x += a0 / 10 ** p.decXrt;
      q += (a1 / 10 ** p.decQuote) * p.quoteUsd;
    } else {
      x += a1 / 10 ** p.decXrt;
      q += (a0 / 10 ** p.decQuote) * p.quoteUsd;
    }
  }
  return { x, q };
}

// Pools are moved one by one to the same target price, as arbitrage would leave them.
function buyTo(pools: PoolState[], target: number) {
  let usd = 0;
  let xrt = 0;
  for (const p of pools) {
    if (p.price >= target) continue;
    const a = amounts(p, p.price);
    const b = amounts(p, target);
    usd += (b.q - a.q) / (1 - p.fee);
    xrt += a.x - b.x;
  }
  return { usd, xrt };
}

function sellTo(pools: PoolState[], target: number) {
  let usd = 0;
  let xrt = 0;
  for (const p of pools) {
    if (p.price <= target) continue;
    const a = amounts(p, p.price);
    const b = amounts(p, target);
    usd += a.q - b.q;
    xrt += (b.x - a.x) / (1 - p.fee);
  }
  return { usd, xrt };
}

export type MarketRow = { pct: number; price: number; usd: number; xrt: number };
export type Market = {
  block: number;
  time: Date;
  price: number;
  ethUsd: number;
  xrtInPools: number;
  quoteInPools: number;
  liquidityUsd: number;
  depthUp2: number;
  depthDown2: number;
  rows: MarketRow[];
  pools: { name: string; price: number; xrt: number; quoteUsd: number }[];
};

async function readChain(url: string): Promise<{ block: number; ethUsd: number; pools: PoolState[] }> {
  const block = await rpc(url, 'eth_blockNumber', []);
  const head: Call[] = [{ to: USDC_WETH_V3, data: SEL.slot0 }];
  const slotAt: number[] = [];
  const wordAt: { pool: number; w: number; at: number }[] = [];
  POOLS.forEach((p, i) => {
    slotAt.push(head.length);
    head.push(p.v4 ? { to: STATE_VIEW, data: SEL.getSlot0 + strip(p.id) } : { to: p.id, data: SEL.slot0 });
    const maxW = Math.ceil(887272 / p.spacing / 256) + 1;
    for (let w = -maxW; w <= maxW; w++) {
      wordAt.push({ pool: i, w, at: head.length });
      head.push(p.v4 ? { to: STATE_VIEW, data: SEL.getTickBitmap + strip(p.id) + word(w) } : { to: p.id, data: SEL.tickBitmap + word(w) });
    }
  });
  const r1 = await multicall(url, head, block);
  if (!r1[0]) throw new Error('no ETH price');
  const ethSqrt = Number(readWord(r1[0], 0)) / 2 ** 96;
  const ethUsd = 1 / (ethSqrt * ethSqrt * 1e-12);

  const slot = POOLS.map((p, i) => {
    const h = r1[slotAt[i]];
    if (!h) throw new Error(`no slot0 for ${p.name}`);
    const sqrt = Number(readWord(h, 0)) / 2 ** 96;
    const fee = p.v4 ? Number(readWord(h, 96)) / 1e6 : p.fee;
    return { tick: (2 * Math.log(sqrt)) / Math.log(1.0001), fee };
  });

  const tickCalls: Call[] = [];
  const tickOwner: { pool: number; tick: number }[] = [];
  for (const { pool, w, at } of wordAt) {
    const h = r1[at];
    if (!h) throw new Error('bitmap read failed');
    const bm = readWord(h, 0);
    if (bm === 0n) continue;
    const p = POOLS[pool];
    for (let b = 0; b < 256; b++) {
      if (((bm >> BigInt(b)) & 1n) === 0n) continue;
      const t = (w * 256 + b) * p.spacing;
      tickOwner.push({ pool, tick: t });
      tickCalls.push(p.v4 ? { to: STATE_VIEW, data: SEL.getTickLiquidity + strip(p.id) + word(t) } : { to: p.id, data: SEL.ticks + word(t) });
    }
  }
  const r2 = tickCalls.length ? await multicall(url, tickCalls, block) : [];
  const nets: { tick: number; net: number }[][] = POOLS.map(() => []);
  r2.forEach((h, j) => {
    if (!h) throw new Error('tick read failed');
    nets[tickOwner[j].pool].push({ tick: tickOwner[j].tick, net: Number(signed(readWord(h, 32), 128)) });
  });

  const pools: PoolState[] = POOLS.map((p, i) => {
    const ticks = nets[i].sort((a, b) => a.tick - b.tick);
    const segs: Seg[] = [];
    let L = 0;
    ticks.forEach((t, j) => {
      L += t.net;
      if (j + 1 < ticks.length) segs.push({ lo: t.tick, hi: ticks[j + 1].tick, L });
    });
    const quoteUsd = p.quoteIsEth ? ethUsd : 1;
    const st = { ...p, tick: slot[i].tick, fee: slot[i].fee, segs, quoteUsd, price: 0 };
    st.price = usdAtTick(st, st.tick);
    return st;
  });
  return { block: parseInt(block, 16), ethUsd, pools };
}

export async function loadMarket(targets = [10, 50, 100]): Promise<Market> {
  let last: unknown;
  for (const url of RPCS) {
    try {
      const { block, ethUsd, pools } = await readChain(url);
      // Reference price: pools weighted by the bids they hold right under their price.
      // A pool whose only position starts above its price (all XRT, no bids) is a sell wall, not a price.
      let wsum = 0;
      let psum = 0;
      for (const p of pools) {
        const w = sellTo([p], p.price * 0.98).usd;
        wsum += w;
        psum += w * p.price;
      }
      if (wsum <= 0) throw new Error('no bids near the price in any pool');
      const price = psum / wsum;
      let xrtInPools = 0;
      let quoteInPools = 0;
      const perPool = pools.map((p) => {
        const a = amounts(p, p.price);
        xrtInPools += a.x;
        quoteInPools += a.q;
        return { name: p.name, price: p.price, xrt: a.x, quoteUsd: a.q };
      });
      return {
        block,
        time: new Date(),
        price,
        ethUsd,
        xrtInPools,
        quoteInPools,
        liquidityUsd: xrtInPools * price + quoteInPools,
        depthUp2: buyTo(pools, price * 1.02).usd,
        depthDown2: sellTo(pools, price * 0.98).usd,
        rows: targets.map((pct) => {
          const t = price * (1 + pct / 100);
          const b = buyTo(pools, t);
          return { pct, price: t, usd: b.usd, xrt: b.xrt };
        }),
        pools: perPool,
      };
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

// 24h trading volume across the XRT pools; GeckoTerminal is optional, the block hides on failure.
export async function loadVolume24h(): Promise<number> {
  const r = await fetch(GECKO_POOLS, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`GeckoTerminal ${r.status}`);
  const j = await r.json();
  return j.data.reduce((s: number, p: { attributes: { volume_usd: { h24: string } } }) => s + Number(p.attributes.volume_usd.h24 || 0), 0);
}
