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
import type { ChainAdapter, EvmChainId, NetworkMode, Prepared, SendDraft } from '../core/types';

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
      const chainId = await client.getChainId();
      if (chainId !== cfg.chainId) throw new Error(`RPC returned chain ${chainId}, expected ${cfg.chainId}`);
      const token = draft.coin.contract as `0x${string}` | undefined;
      const call = token
        ? { to: getAddress(token), value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, draft.amount] }) }
        : { to, value: draft.amount, data: undefined };
      const [nonce, gasEst, nativeBal] = await Promise.all([
        client.getTransactionCount({ address: from, blockTag: 'pending' }),
        client.estimateGas({ account: from, to: call.to, value: call.value, data: call.data }),
        client.getBalance({ address: from }),
      ]);
      const gas = token ? (gasEst * 13n) / 10n : gasEst;
      const bump = draft.feeLevel === 'fast' ? 15n : draft.feeLevel === 'slow' ? 9n : 10n;
      let tx: Unsigned['tx'];
      let maxFee: bigint;
      try {
        const f = await client.estimateFeesPerGas({ type: 'eip1559' });
        const prio = (f.maxPriorityFeePerGas * bump) / 10n;
        const maxFeePerGas = f.maxFeePerGas + prio - f.maxPriorityFeePerGas;
        tx = { type: 'eip1559', chainId, nonce, gas, maxFeePerGas, maxPriorityFeePerGas: prio, ...call };
        maxFee = gas * maxFeePerGas;
      } catch {
        const gasPrice = ((await client.getGasPrice()) * bump) / 10n;
        tx = { type: 'legacy', chainId, nonce, gas, gasPrice, ...call };
        maxFee = gas * gasPrice;
      }
      if (token) {
        const tokenBal = await client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [from] });
        if (tokenBal < draft.amount) throw new Error(`Not enough ${draft.coin.symbol}`);
        if (nativeBal < maxFee) throw new Error(`Not enough ${nativeSym} to pay the network fee`);
      } else if (nativeBal < draft.amount + maxFee) {
        throw new Error(`Not enough ${nativeSym} for amount plus network fee`);
      }
      const shown = describeEvmTx(tx, token);
      const notes: string[] = [];
      if (token) notes.push(`Token transfer via contract ${token}. Fee is paid in ${nativeSym}.`);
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
