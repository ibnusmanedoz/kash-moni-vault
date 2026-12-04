import type { ChainAdapter, ChainId, NetworkMode, TonWalletVersion } from '../core/types';
import { EVM_CHAINS, isEvm } from '../core/networks';
import { evmAdapter } from './evm';
import { btcAdapter, dashAdapter } from './utxo';
import { tonAdapter } from './ton';
import { kaspaAdapter } from './kaspa';
import { tronAdapter } from './tron';

const cache = new Map<string, ChainAdapter>();

export function getAdapter(chain: ChainId, mode: NetworkMode, tonVersion: TonWalletVersion): ChainAdapter {
  const key = `${chain}:${mode}:${chain === 'ton' ? tonVersion : ''}`;
  let a = cache.get(key);
  if (!a) {
    if (isEvm(chain)) a = evmAdapter(mode, chain);
    else if (chain === 'btc') a = btcAdapter(mode);
    else if (chain === 'dash') a = dashAdapter(mode);
    else if (chain === 'tron') a = tronAdapter(mode);
    else if (chain === 'ton') a = tonAdapter(mode, tonVersion);
    else a = kaspaAdapter(mode);
    cache.set(key, a);
  }
  return a;
}

export const ALL_CHAINS: ChainId[] = ['btc', ...EVM_CHAINS, 'tron', 'ton', 'kaspa', 'dash'];
