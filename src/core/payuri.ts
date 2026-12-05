// Reads what a scanned QR code says: a bare address or a payment link (BIP21, ERC-681, ton://, tron:).
// Display/form-filling only. The address still goes through the chain's own validation and all send checks.
import type { ChainId } from './types';

export interface ScannedPayment {
  address: string;
  /** Amount in whole coins as written in the QR (BIP21 style), e.g. "0.0015" */
  amountDecimal?: string;
  /** Amount in the smallest unit (TON nanograms, ERC-681 uint256) */
  amountUnits?: bigint;
  memo?: string;
  /** Which chain family the link names, if any */
  scheme?: string;
  /** ERC-681: token contract the link asks to pay with */
  token?: string;
  /** ERC-681: chain id in the link */
  chainId?: number;
}

const SCHEME_CHAIN: Record<string, ChainId[]> = {
  bitcoin: ['btc'],
  dash: ['dash'],
  ethereum: ['eth', 'bsc', 'polygon', 'arbitrum'],
  tron: ['tron'],
  ton: ['ton'],
  kaspa: ['kaspa'],
  kaspatest: ['kaspa'],
};

const DECIMAL = /^\d+(\.\d+)?$/;

function query(q: string | undefined): URLSearchParams {
  return new URLSearchParams(q ?? '');
}

export function parsePaymentQr(raw: string): ScannedPayment {
  const text = raw.trim();
  if (!text) throw new Error('Empty QR code');
  const lower = text.toLowerCase();

  // ton://transfer/<address>?amount=<nano>&text=<memo>  (also https://app.tonkeeper.com/transfer/...)
  const tonMatch = text.match(/^(?:ton:\/\/|https:\/\/app\.tonkeeper\.com\/)transfer\/([^?]+)(?:\?(.*))?$/i);
  if (tonMatch) {
    const q = query(tonMatch[2]);
    const amount = q.get('amount');
    return {
      scheme: 'ton',
      address: decodeURIComponent(tonMatch[1]),
      amountUnits: amount && /^\d+$/.test(amount) ? BigInt(amount) : undefined,
      memo: q.get('text') ?? undefined,
    };
  }

  // Kaspa addresses already start with "kaspa:" — keep the prefix, strip only the query.
  if (lower.startsWith('kaspa:') || lower.startsWith('kaspatest:')) {
    const [addr, q] = text.split('?');
    const amount = query(q).get('amount');
    return { scheme: lower.startsWith('kaspatest:') ? 'kaspatest' : 'kaspa', address: addr.toLowerCase(), amountDecimal: amount && DECIMAL.test(amount) ? amount : undefined };
  }

  // ERC-681: ethereum:<address>[@chainId][/transfer]?...
  if (lower.startsWith('ethereum:')) {
    const m = text.slice('ethereum:'.length).match(/^(?:pay-)?(0x[0-9a-fA-F]{40})(?:@(\d+))?(?:\/([a-zA-Z]+))?(?:\?(.*))?$/);
    if (!m) throw new Error('Unreadable Ethereum payment link');
    const [, target, chain, fn, qs] = m;
    const q = query(qs);
    const chainId = chain ? Number(chain) : undefined;
    if (fn === 'transfer') {
      const to = q.get('address');
      if (!to) throw new Error('Token link has no recipient');
      const units = q.get('uint256');
      return { scheme: 'ethereum', address: to, token: target, chainId, amountUnits: units && /^\d+$/.test(units) ? BigInt(units) : undefined };
    }
    const value = q.get('value'); // in wei; may use scientific notation, which we only accept as an integer
    return { scheme: 'ethereum', address: target, chainId, amountUnits: value && /^\d+$/.test(value) ? BigInt(value) : undefined };
  }

  // BIP21-style: bitcoin:, dash:, tron:
  const bip = text.match(/^(bitcoin|dash|tron):([^?]+)(?:\?(.*))?$/i);
  if (bip) {
    const q = query(bip[3]);
    const amount = q.get('amount');
    return {
      scheme: bip[1].toLowerCase(),
      address: bip[2],
      amountDecimal: amount && DECIMAL.test(amount) ? amount : undefined,
      memo: q.get('message') ?? q.get('memo') ?? undefined,
    };
  }

  // Plain address (anything without spaces). Validation happens on the send screen.
  if (/\s/.test(text) || text.length > 200) throw new Error('This QR code does not contain an address');
  return { address: text };
}

/** Error text if the QR names a different blockchain than the coin being sent, else null. */
export function schemeMismatch(p: ScannedPayment, chain: ChainId, chainIdOfCoin?: number): string | null {
  if (!p.scheme) return null;
  const ok = SCHEME_CHAIN[p.scheme];
  if (ok && !ok.includes(chain)) return `This QR code is for ${p.scheme === 'ethereum' ? 'an Ethereum-style network' : p.scheme.toUpperCase()}, not this coin.`;
  if (p.chainId !== undefined && chainIdOfCoin !== undefined && p.chainId !== chainIdOfCoin) {
    return `This QR code asks for chain ${p.chainId}, but this coin is on chain ${chainIdOfCoin}.`;
  }
  return null;
}
