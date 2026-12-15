export type NetworkMode = 'mainnet' | 'testnet';
export type EvmChainId = 'eth' | 'bsc' | 'polygon' | 'arbitrum';
export type ChainId = EvmChainId | 'btc' | 'dash' | 'tron' | 'ton' | 'kaspa';
export type TonWalletVersion = 'w5' | 'v4';

export interface Coin {
  id: string; // unique, e.g. 'usdt-bsc'
  chain: ChainId;
  symbol: string;
  name: string;
  decimals: number;
  /** Token contract: EVM 0x address, Tron base58 address, or TON jetton master. Absent for native coins. */
  contract?: string;
  visibleByDefault: boolean;
}

/** One of our own addresses that can fund a send (UTXO chains can have several). */
export interface SourceAddress {
  index: number;
  address: string;
  /** TON only: which account key (m/44'/607'/<keyIndex>') owns this address. Defaults to `index`. */
  keyIndex?: number;
  /** TON v5 only: subwallet number of that key. Defaults to 0. Old rotated addresses use index = subwallet. */
  subwallet?: number;
  /** How to name this address in messages when it is not a current receive address (e.g. "old address #2"). */
  label?: string;
}

export interface SendDraft {
  coin: Coin;
  /** Our address at index 0. Receives change on UTXO chains. */
  from: string;
  /** All of our addresses that may hold coins (index 0 first). Single entry on account chains. */
  sources: SourceAddress[];
  to: string;
  amount: bigint; // smallest unit
  memo?: string; // TON comment
  feeLevel: 'slow' | 'normal' | 'fast';
  /** Send everything: native coins deduct the fee from the amount; tokens send the full token balance. */
  max?: boolean;
}

/** One line in a coin's activity list. Amounts are absolute values in the smallest unit. */
export interface HistoryItem {
  hash: string;
  time: number; // epoch ms (0 if unknown, e.g. pending)
  direction: 'in' | 'out' | 'self';
  amount: bigint;
  counterparty?: string;
  fee?: bigint;
  status: 'confirmed' | 'pending' | 'failed';
}

/** What the confirm screen shows. Built from the actual unsigned transaction, never the form. */
export interface TxPreview {
  network: string;
  to: string;
  amount: bigint;
  amountSymbol: string;
  amountDecimals: number;
  fee: bigint; // maximum fee
  feeSymbol: string;
  feeDecimals: number;
  memo?: string;
  notes: string[];
}

export interface Prepared {
  preview: TxPreview;
  // Opaque, chain-specific unsigned transaction.
  unsigned: unknown;
}

export interface ChainAdapter {
  chain: ChainId;
  /** True for UTXO chains that support a fresh receive address per payment. */
  multiAddress: boolean;
  /** Public address for this seed at receive index `index` (0 for account chains). */
  deriveAddress(seed: Uint8Array, index?: number): string;
  /** Fast batch derivation of receive indexes (multi-address chains). */
  deriveAddresses?(seed: Uint8Array, indexes: number[]): string[];
  /** Old addresses (same key, different TON subwallet number) kept only so earlier payments stay spendable. */
  deriveLegacyAddresses?(seed: Uint8Array, subwallets: number[]): string[];
  validateAddress(address: string): boolean;
  getBalance(coin: Coin, address: string): Promise<bigint>;
  /** Balances of several of our addresses, same order. Adapters with a batch endpoint use it to save requests. */
  getBalances?(coin: Coin, addresses: string[]): Promise<bigint[]>;
  /** UTXO chains: has this address ever received anything? (used to discover addresses after a restore) */
  hasHistory?(address: string): Promise<boolean>;
  /** How many addresses past the current one to check after a restore (default 3). */
  discoveryLookahead?: number;
  /** Recent activity for this coin across our addresses (newest first). Absent where no free API exists. */
  getHistory?(coin: Coin, addresses: string[]): Promise<HistoryItem[]>;
  /** Builds the unsigned transaction and its preview. */
  prepare(draft: SendDraft): Promise<Prepared>;
  /** Signs with keys derived from seed and broadcasts. Returns the tx hash. */
  signAndBroadcast(prepared: Prepared, seed: Uint8Array): Promise<string>;
  explorerTx(hash: string): string;
  explorerAddress(address: string): string;
}
