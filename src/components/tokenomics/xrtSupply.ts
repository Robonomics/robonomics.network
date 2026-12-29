// Live XRT supply from the Robonomics parachain on Polkadot, read in the browser with plain JSON-RPC.
// Storage keys are fixed, so no polkadot.js: one state_queryStorageAt at a pinned block.

const RPCS = ['https://polkadot.rpc.robonomics.network'];
const DECIMALS = 9;

// Balances.TotalIssuance
const KEY_TOTAL = '0xc2261276cc9d1f8598ea4b6a74b15c2f57c875e4cff74148e4628f264b974c80';
// Vesting.Vesting map prefix
const KEY_VESTING = '0x5f27b51b5ec208ee9cb25b55d87282435f27b51b5ec208ee9cb25b55d8728243';
// System.Account of the three module accounts (blake2_128_concat of the account id)
const SYSTEM_ACCOUNT = '0x26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9';
export const MODULES: Record<string, string> = {
  'xr/ruins': SYSTEM_ACCOUNT + '08a194b6ecf6b0b778fa21a990fe02af6d6f646c78722f7275696e730000000000000000000000000000000000000000',
  'xr/snail': SYSTEM_ACCOUNT + '7f63a68e8ef438bd27ff012173b49b896d6f646c78722f736e61696c0000000000000000000000000000000000000000',
  'xr/mgrtn': SYSTEM_ACCOUNT + 'eae8ded3cf6530e0e6ceaf73f3b50bf16d6f646c78722f6d6772746e0000000000000000000000000000000000000000',
};

export type Supply = {
  block: number;
  readAt: Date;
  total: bigint;
  modules: Record<string, bigint>;
  vesting: { accounts: number; locked: bigint; unlocked: bigint };
  circulating: bigint;
};

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  let last: unknown;
  for (const url of RPCS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
      });
      const json = await res.json();
      if (json.error) throw new Error(json.error.message);
      return json.result as T;
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

function bytes(hex: string): Uint8Array {
  const out = new Uint8Array((hex.length - 2) / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16);
  return out;
}

function uintLE(b: Uint8Array, offset: number, size: number): bigint {
  let v = 0n;
  for (let i = size - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[offset + i]);
  return v;
}

function compactLen(b: Uint8Array): [number, number] {
  const mode = b[0] & 3;
  if (mode === 0) return [b[0] >> 2, 1];
  if (mode === 1) return [Number(uintLE(b, 0, 2) >> 2n), 2];
  if (mode === 2) return [Number(uintLE(b, 0, 4) >> 2n), 4];
  throw new Error('vesting: schedule count too large');
}

export async function loadSupply(): Promise<Supply> {
  const head = await rpc<{ number: string }>('chain_getHeader', []);
  const block = parseInt(head.number, 16);
  const at = await rpc<string>('chain_getBlockHash', [block]);
  const vestingKeys = await rpc<string[]>('state_getKeysPaged', [KEY_VESTING, 1000, null, at]);
  const keys = [KEY_TOTAL, ...Object.values(MODULES), ...vestingKeys];
  const [set] = await rpc<{ changes: [string, string | null][] }[]>('state_queryStorageAt', [keys, at]);
  const value = new Map(set.changes);
  const read = (key: string) => {
    const v = value.get(key);
    if (!v) throw new Error(`missing storage ${key}`);
    return bytes(v);
  };

  const total = uintLE(read(KEY_TOTAL), 0, 16);

  // AccountInfo: nonce, consumers, providers, sufficients (u32 each), then free, reserved (u128)
  const modules: Record<string, bigint> = {};
  for (const [name, key] of Object.entries(MODULES)) {
    const b = read(key);
    modules[name] = uintLE(b, 16, 16) + uintLE(b, 32, 16);
  }

  // Vec<VestingInfo { locked: u128, per_block: u128, starting_block: u32 }>
  let locked = 0n;
  let unlocked = 0n;
  const now = BigInt(block);
  for (const key of vestingKeys) {
    const b = read(key);
    const [count, start] = compactLen(b);
    for (let i = 0, o = start; i < count; i++, o += 36) {
      const amount = uintLE(b, o, 16);
      const perBlock = uintLE(b, o + 16, 16);
      const from = uintLE(b, o + 32, 4);
      const vested = now > from ? (now - from) * perBlock : 0n;
      const free = vested > amount ? amount : vested;
      unlocked += free;
      locked += amount - free;
    }
  }

  const inModules = Object.values(modules).reduce((a, b) => a + b, 0n);
  return {
    block,
    readAt: new Date(),
    total,
    modules,
    vesting: { accounts: vestingKeys.length, locked, unlocked },
    circulating: total - inModules - locked,
  };
}

export function toXrt(planck: bigint): number {
  const unit = 10n ** BigInt(DECIMALS);
  return Number(planck / unit) + Number(planck % unit) / 10 ** DECIMALS;
}
