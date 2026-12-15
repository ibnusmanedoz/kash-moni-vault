// SECURITY-REVIEW: EVM adapter (ETH, BNB Chain, ERC-20/BEP-20). Signs locally; the key never becomes a string.
import {
  createPublicClient,
  decodeFunctionData,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  http,
  isAddress,
  keccak256,
  numberToHex,
  serializeTransaction,
  type Hex,
  type TransactionSerializable,
} from 'viem';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { deriveSecp256k1 } from '../core/keys';
import { fromHex, toHex, wipe } from '../core/bytes';
import { evmNet, PATHS } from '../core/networks';
import type { ChainAdapter, EvmChainId, HistoryItem, NetworkMode, Prepared, SendDraft } from '../core/types';
import { getJson } from './http';

/** Address from a private key without converting the key to a string. */
export function evmAddressFromPrivateKey(priv: Uint8Array): `0x${string}` {
  const pub = secp256k1.getPublicKey(priv, false); // 65 bytes, 0x04 prefix
  const hash = keccak_256(pub.slice(1));
  return getAddress(('0x' + toHex(hash.slice(12))) as Hex);
}

interface Unsigned {
  tx: TransactionSerializable & { chainId: number; nonce: number; gas: bigint };
  from: `0x${string}`;
}

/** Reads recipient and amount back from the transaction itself (for the confirm screen). */
export function describeEvmTx(tx: TransactionSerializable, tokenContract?: string): { to: string; amount: bigint } {
  if (tokenContract) {
    if (!tx.to || getAddress(tx.to) !== getAddress(tokenContract)) throw new Error('Token contract mismatch');
    if (tx.value && tx.value !== 0n) throw new Error('Token transfer must not send native coin');
    const d = decodeFunctionData({ abi: erc20Abi, data: tx.data as Hex });
    if (d.functionName !== 'transfer') throw new Error('Unexpected token call');
    const [to, amount] = d.args as [`0x${string}`, bigint];
    return { to: getAddress(to), amount };
  }
  if (tx.data && tx.data !== '0x') throw new Error('Unexpected call data on a native transfer');
  return { to: getAddress(tx.to!), amount: tx.value ?? 0n };
}

export function signEvmTx(tx: TransactionSerializable, priv: Uint8Array): Hex {
  const hash = keccak256(serializeTransaction(tx));
  const sigBytes = secp256k1.sign(fromHex(hash), priv, { prehash: false, format: 'recovered', lowS: true });
  const sig = secp256k1.Signature.fromBytes(sigBytes, 'recovered');
  return serializeTransaction(tx, {
    r: numberToHex(sig.r, { size: 32 }),
    s: numberToHex(sig.s, { size: 32 }),
    yParity: sig.recovery as 0 | 1,
    v: 27n + BigInt(sig.recovery!), // used by legacy (EIP-155) serialization
  });
}

export function evmAdapter(mode: NetworkMode, chain: EvmChainId): ChainAdapter {
  const cfg = evmNet(mode, chain);
  const nativeSym = cfg.native;
  const viemChain = defineChain({
    id: cfg.chainId,
    name: cfg.label,
    nativeCurrency: { name: nativeSym, symbol: nativeSym, decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpc] } },
  });
  const client = createPublicClient({ chain: viemChain, transport: http(cfg.rpc, { timeout: 15000, retryCount: 1 }) });

  return {
    chain,
    multiAddress: false,
    deriveAddress(seed) {
      const priv = deriveSecp256k1(seed, PATHS.evm);
      try {
        return evmAddressFromPrivateKey(priv);
      } finally {
        wipe(priv);
      }
    },
    validateAddress(address) {
      return isAddress(address, { strict: true });
    },
    ...(cfg.history
      ? {
          async getHistory(coin, addresses) {
            const me = addresses[0];
            const url = coin.contract
              ? `${cfg.history}/addresses/${me}/token-transfers?type=ERC-20&token=${coin.contract}`
              : `${cfg.history}/addresses/${me}/transactions`;
            const r = await getJson<any>(url);
            return coin.contract ? parseBlockscoutTokenTransfers(r, me) : parseBlockscoutTxs(r, me);
          },
        }
      : {}),
    async getBalance(coin, address) {
      if (coin.contract) {
        return client.readContract({
          address: coin.contract as `0x${string}`,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [address as `0x${string}`],
        });
      }
      return client.getBalance({ address: address as `0x${string}` });
    },
    async prepare(draft: SendDraft): Promise<Prepared> {
      const from = getAddress(draft.from);
      const to = getAddress(draft.to);
      const token = draft.coin.contract as `0x${string}` | undefined;
      // One round trip for everything that does not depend on anything else: chain check, token
      // balance, nonce and native balance (each of these used to be awaited one after another).
      const [chainId, tokenBal, nonce, nativeBal] = await Promise.all([
        client.getChainId(),
        token ? client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [from] }) : Promise.resolve(0n),
        client.getTransactionCount({ address: from, blockTag: 'pending' }),
        client.getBalance({ address: from }),
      ]);
      if (chainId !== cfg.chainId) throw new Error(`RPC returned chain ${chainId}, expected ${cfg.chainId}`);
      // Max: tokens send the whole token balance; native coins are sized after the fee is known.
      let amount = draft.max && token ? tokenBal : draft.amount;
      const callFor = (value: bigint) =>
        token
          ? { to: getAddress(token), value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, amount] }) }
          : { to, value, data: undefined };
      const estimateCall = callFor(draft.max && !token ? 0n : amount);
      const bump = draft.feeLevel === 'fast' ? 15n : draft.feeLevel === 'slow' ? 9n : 10n;
      type PerGas = { type: 'eip1559'; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | { type: 'legacy'; gasPrice: bigint };
      // Gas estimate and the per-gas fee lookup are independent, so they go out together.
      const feeLookup: Promise<PerGas> = (async () => {
        try {
          const f = await client.estimateFeesPerGas({ type: 'eip1559' });
          const prio = (f.maxPriorityFeePerGas * bump) / 10n;
          const maxFeePerGas = f.maxFeePerGas + prio - f.maxPriorityFeePerGas;
          return { type: 'eip1559', maxFeePerGas, maxPriorityFeePerGas: prio };
        } catch {
          const gasPrice = ((await client.getGasPrice()) * bump) / 10n;
          return { type: 'legacy', gasPrice };
        }
      })();
      const [gasEst, fees] = await Promise.all([
        client.estimateGas({ account: from, to: estimateCall.to, value: estimateCall.value, data: estimateCall.data }),
        feeLookup,
      ]);
      const gas = token ? (gasEst * 13n) / 10n : gasEst;
      const maxFee = fees.type === 'eip1559' ? gas * fees.maxFeePerGas : gas * fees.gasPrice;
      if (draft.max && !token) {
        amount = nativeBal - maxFee;
        if (amount <= 0n) throw new Error(`Not enough ${nativeSym} to cover the network fee`);
      }
      const tx: Unsigned['tx'] = { chainId, nonce, gas, ...fees, ...callFor(amount) } as Unsigned['tx'];
      if (token) {
        if (amount <= 0n) throw new Error(`No ${draft.coin.symbol} to send`);
        if (tokenBal < amount) throw new Error(`Not enough ${draft.coin.symbol}`);
        if (nativeBal < maxFee) throw new Error(`Not enough ${nativeSym} to pay the network fee`);
      } else if (nativeBal < amount + maxFee) {
        throw new Error(`Not enough ${nativeSym} for amount plus network fee`);
      }
      const shown = describeEvmTx(tx, token);
      const notes: string[] = [];
      if (token) notes.push(`Token transfer via contract ${token}. Fee is paid in ${nativeSym}.`);
      if (draft.max) notes.push(token ? `Sends your whole ${draft.coin.symbol} balance.` : `Sends everything minus the maximum network fee. If the real fee is lower, a tiny amount of ${nativeSym} stays behind.`);
      notes.push('The same 0x address exists on every EVM network. Make sure the receiver expects this network.');
      return {
        preview: {
          network: cfg.label,
          to: shown.to,
          amount: shown.amount,
          amountSymbol: draft.coin.symbol,
          amountDecimals: draft.coin.decimals,
          fee: maxFee,
          feeSymbol: nativeSym,
          feeDecimals: 18,
          notes,
        },
        unsigned: { tx, from } satisfies Unsigned,
      };
    },
    async signAndBroadcast(prepared, seed) {
      const { tx, from } = prepared.unsigned as Unsigned;
      const priv = deriveSecp256k1(seed, PATHS.evm);
      let raw: Hex;
      try {
        if (evmAddressFromPrivateKey(priv) !== from) throw new Error('Key does not match sending address');
        raw = signEvmTx(tx, priv);
      } finally {
        wipe(priv);
      }
      return client.sendRawTransaction({ serializedTransaction: raw });
    },
    explorerTx: (h) => `${cfg.explorer}/tx/${h}`,
    explorerAddress: (a) => `${cfg.explorer}/address/${a}`,
  };
}

// ---------- Blockscout history parsers (exported for tests) ----------
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const isoMs = (t?: string) => (t ? Date.parse(t) || 0 : 0);

export function parseBlockscoutTxs(r: any, me: string): HistoryItem[] {
  const out: HistoryItem[] = [];
  for (const t of Array.isArray(r?.items) ? r.items : []) {
    const value = BigInt(t.value ?? 0);
    if (value === 0n) continue; // contract calls (e.g. token sends) show in the token's own list
    const from = t.from?.hash;
    const to = t.to?.hash;
    const outgoing = same(from, me);
    const direction = outgoing && same(to, me) ? 'self' : outgoing ? 'out' : 'in';
    out.push({
      hash: String(t.hash),
      time: isoMs(t.timestamp),
      direction,
      amount: value,
      counterparty: outgoing ? to : from,
      fee: t.fee?.value !== undefined ? BigInt(t.fee.value) : undefined,
      status: t.status === 'error' ? 'failed' : t.block_number == null && !t.block ? 'pending' : 'confirmed',
    });
  }
  return out.slice(0, 25);
}

export function parseBlockscoutTokenTransfers(r: any, me: string): HistoryItem[] {
  const out: HistoryItem[] = [];
  for (const t of Array.isArray(r?.items) ? r.items : []) {
    const from = t.from?.hash;
    const to = t.to?.hash;
    const outgoing = same(from, me);
    out.push({
      hash: String(t.transaction_hash ?? t.tx_hash),
      time: isoMs(t.timestamp),
      direction: outgoing && same(to, me) ? 'self' : outgoing ? 'out' : 'in',
      amount: BigInt(t.total?.value ?? 0),
      counterparty: outgoing ? to : from,
      status: 'confirmed',
    });
  }
  return out.slice(0, 25);
}
