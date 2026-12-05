import type { ChainId, Coin, EvmChainId, NetworkMode } from './types';
import { PRICE_API } from './prices';

export interface EvmNet {
  label: string;
  chainId: number;
  rpc: string;
  explorer: string;
  native: string;
  /** Blockscout API for activity history (no free history API exists for BNB Chain). */
  history?: string;
}

/**
 * Every network endpoint the app may contact. The Content-Security-Policy (index.html)
 * and the extension's host_permissions + CSP (extension/manifest.json) allow exactly these hosts.
 * `npm test` fails if they drift apart.
 */
export const NETWORKS = {
  mainnet: {
    eth: { label: 'Ethereum', chainId: 1, rpc: 'https://ethereum-rpc.publicnode.com', explorer: 'https://etherscan.io', native: 'ETH', history: 'https://eth.blockscout.com/api/v2' },
    bsc: { label: 'BNB Chain', chainId: 56, rpc: 'https://bsc-rpc.publicnode.com', explorer: 'https://bscscan.com', native: 'BNB' },
    polygon: { label: 'Polygon', chainId: 137, rpc: 'https://polygon-bor-rpc.publicnode.com', explorer: 'https://polygonscan.com', native: 'POL', history: 'https://polygon.blockscout.com/api/v2' },
    arbitrum: { label: 'Arbitrum One', chainId: 42161, rpc: 'https://arbitrum-one-rpc.publicnode.com', explorer: 'https://arbiscan.io', native: 'ETH', history: 'https://arbitrum.blockscout.com/api/v2' },
    btc: { label: 'Bitcoin', esplora: 'https://mempool.space/api', explorer: 'https://mempool.space', coinType: 0 },
    dash: { label: 'Dash', insight: 'https://insight.dash.org/insight-api', explorer: 'https://insight.dash.org/insight', coinType: 5 },
    tron: { label: 'Tron', api: 'https://api.trongrid.io', explorer: 'https://tronscan.org/#' },
    ton: { label: 'TON', toncenter: 'https://toncenter.com/api/v2/jsonRPC', explorer: 'https://tonviewer.com', globalId: -239 },
    kaspa: { label: 'Kaspa', api: 'https://api.kaspa.org', explorer: 'https://explorer.kaspa.org', prefix: 'kaspa' },
  },
  testnet: {
    eth: { label: 'Ethereum Sepolia (testnet)', chainId: 11155111, rpc: 'https://ethereum-sepolia-rpc.publicnode.com', explorer: 'https://sepolia.etherscan.io', native: 'ETH', history: 'https://eth-sepolia.blockscout.com/api/v2' },
    bsc: { label: 'BNB Chain testnet', chainId: 97, rpc: 'https://bsc-testnet-rpc.publicnode.com', explorer: 'https://testnet.bscscan.com', native: 'BNB' },
    polygon: { label: 'Polygon Amoy (testnet)', chainId: 80002, rpc: 'https://polygon-amoy-bor-rpc.publicnode.com', explorer: 'https://amoy.polygonscan.com', native: 'POL' },
    arbitrum: { label: 'Arbitrum Sepolia (testnet)', chainId: 421614, rpc: 'https://arbitrum-sepolia-rpc.publicnode.com', explorer: 'https://sepolia.arbiscan.io', native: 'ETH', history: 'https://arbitrum-sepolia.blockscout.com/api/v2' },
    btc: { label: 'Bitcoin testnet4', esplora: 'https://mempool.space/testnet4/api', explorer: 'https://mempool.space/testnet4', coinType: 1 },
    dash: { label: 'Dash testnet', insight: 'https://testnet-insight.dash.org/insight-api', explorer: 'https://testnet-insight.dash.org/insight', coinType: 1 },
    tron: { label: 'Tron Nile (testnet)', api: 'https://nile.trongrid.io', explorer: 'https://nile.tronscan.org/#' },
    ton: { label: 'TON testnet', toncenter: 'https://testnet.toncenter.com/api/v2/jsonRPC', explorer: 'https://testnet.tonviewer.com', globalId: -3 },
    kaspa: { label: 'Kaspa testnet-10', api: 'https://api-tn10.kaspa.org', explorer: 'https://explorer-tn10.kaspa.org', prefix: 'kaspatest' },
  },
} as const;

export type NetworkConfig = (typeof NETWORKS)['mainnet'];

export function net<C extends ChainId>(mode: NetworkMode, chain: C): NetworkConfig[C] {
  return NETWORKS[mode][chain] as NetworkConfig[C];
}

export function evmNet(mode: NetworkMode, chain: EvmChainId): EvmNet {
  return NETWORKS[mode][chain];
}

export const EVM_CHAINS: EvmChainId[] = ['eth', 'bsc', 'polygon', 'arbitrum'];
export const UTXO_CHAINS: ChainId[] = ['btc', 'dash', 'kaspa'];

export function isEvm(chain: ChainId): chain is EvmChainId {
  return (EVM_CHAINS as string[]).includes(chain);
}

/** Every https host the app contacts (used to check the CSP and manifest in tests). */
export function allHosts(): string[] {
  const hosts = new Set<string>([new URL(PRICE_API).host]);
  for (const mode of ['mainnet', 'testnet'] as const) {
    for (const cfg of Object.values(NETWORKS[mode]) as Record<string, unknown>[]) {
      for (const key of ['rpc', 'esplora', 'insight', 'api', 'toncenter', 'history']) {
        const v = cfg[key];
        if (typeof v === 'string') hosts.add(new URL(v).host);
      }
    }
  }
  return [...hosts].sort();
}

/** Derivation paths. Each is verified against bip_utils (independent implementation) in tests. */
export const PATHS = {
  evm: "m/44'/60'/0'/0/0",
  btc: (coinType: number, index: number) => `m/84'/${coinType}'/0'/0/${index}`,
  dash: (coinType: number, index: number) => `m/44'/${coinType}'/0'/0/${index}`,
  kaspa: (index: number) => `m/44'/111111'/0'/0/${index}`,
  tron: "m/44'/195'/0'/0/0",
  ton: "m/44'/607'/0'",
};

/** Token contracts, checked against Tether's published addresses (Dec 2026). */
export const USDT = {
  eth: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
  bsc: '0x55d398326f99059fF775485246999027B3197955',
  polygon: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', // USDT0 since 2025, same address
  arbitrum: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', // USDT0 since 2025, same address
  tron: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  ton: 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', // jetton master
} as const;

export function coinsFor(mode: NetworkMode): Coin[] {
  const t = mode === 'testnet' ? 't' : '';
  const coins: Coin[] = [
    { id: 'btc', chain: 'btc', symbol: `${t}BTC`, name: 'Bitcoin', decimals: 8, visibleByDefault: true },
    { id: 'eth', chain: 'eth', symbol: `${t}ETH`, name: 'Ethereum', decimals: 18, visibleByDefault: true },
    { id: 'bnb', chain: 'bsc', symbol: `${t}BNB`, name: 'BNB', decimals: 18, visibleByDefault: true },
    { id: 'pol', chain: 'polygon', symbol: `${t}POL`, name: 'Polygon', decimals: 18, visibleByDefault: true },
    { id: 'arb-eth', chain: 'arbitrum', symbol: `${t}ETH`, name: 'Ether on Arbitrum', decimals: 18, visibleByDefault: true },
    { id: 'trx', chain: 'tron', symbol: `${t}TRX`, name: 'Tron', decimals: 6, visibleByDefault: true },
    { id: 'gram', chain: 'ton', symbol: `${t}GRAM`, name: 'Gram (TON)', decimals: 9, visibleByDefault: true },
    { id: 'kas', chain: 'kaspa', symbol: `${t}KAS`, name: 'Kaspa', decimals: 8, visibleByDefault: true },
    { id: 'dash', chain: 'dash', symbol: `${t}DASH`, name: 'Dash', decimals: 8, visibleByDefault: true },
  ];
  if (mode === 'mainnet') {
    coins.push(
      { id: 'usdt-tron', chain: 'tron', symbol: 'USDT', name: 'Tether USD · Tron (TRC-20)', decimals: 6, contract: USDT.tron, visibleByDefault: true },
      { id: 'usdt-bsc', chain: 'bsc', symbol: 'USDT', name: 'Tether USD · BNB Chain (BEP-20)', decimals: 18, contract: USDT.bsc, visibleByDefault: true },
      { id: 'usdt-ton', chain: 'ton', symbol: 'USDT', name: 'Tether USD · TON', decimals: 6, contract: USDT.ton, visibleByDefault: true },
      { id: 'usdt-polygon', chain: 'polygon', symbol: 'USDT', name: 'Tether USD · Polygon', decimals: 6, contract: USDT.polygon, visibleByDefault: true },
      { id: 'usdt-arbitrum', chain: 'arbitrum', symbol: 'USDT', name: 'Tether USD · Arbitrum', decimals: 6, contract: USDT.arbitrum, visibleByDefault: true },
      { id: 'usdt-eth', chain: 'eth', symbol: 'USDT', name: 'Tether USD · Ethereum (ERC-20)', decimals: 6, contract: USDT.eth, visibleByDefault: true },
    );
  }
  return coins;
}

export function nativeSymbol(chain: ChainId): string {
  const map: Record<ChainId, string> = {
    eth: 'ETH',
    bsc: 'BNB',
    polygon: 'POL',
    arbitrum: 'ETH',
    btc: 'BTC',
    dash: 'DASH',
    tron: 'TRX',
    ton: 'GRAM',
    kaspa: 'KAS',
  };
  return map[chain];
}
