import { describe, expect, it } from 'vitest';
import { checkSend, guessFamily, looksLikePoisoning } from '../src/core/safety';
import { REF } from './fixtures';

describe('safety checks', () => {
  it('guesses families', () => {
    expect(guessFamily(REF.evm)).toBe('evm');
    expect(guessFamily(REF.btc)).toBe('btc');
    expect(guessFamily(REF.kaspa)).toBe('kaspa');
    expect(guessFamily('UQBvW8Z5huBkMJYdnfAEM5JqTNkuWX3diqYENkWsIL0XggGG')).toBe('ton');
  });
  it('blocks a wrong-chain address with a clear error', () => {
    const r = checkSend({ chain: 'btc', to: REF.evm, validAddress: false, ownAddresses: [REF.btc], knownAddresses: [], amount: 1n, balance: 10n });
    expect(r.errors.join()).toContain('0x');
  });
  it('blocks amount above balance and zero amount', () => {
    expect(checkSend({ chain: 'eth', to: REF.evm, validAddress: true, ownAddresses: ['0x1'], knownAddresses: [], amount: 11n, balance: 10n }).errors.length).toBe(1);
    expect(checkSend({ chain: 'eth', to: REF.evm, validAddress: true, ownAddresses: ['0x1'], knownAddresses: [], amount: 0n, balance: 10n }).errors.length).toBe(1);
  });
  it('flags address poisoning', () => {
    const known = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
    const fake = '0x9858aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaEda94';
    expect(looksLikePoisoning(fake.replace('0x', '0x'), known)).toBe(true);
    expect(looksLikePoisoning(known, known)).toBe(false);
    const r = checkSend({ chain: 'eth', to: fake, validAddress: true, ownAddresses: ['0x1'], knownAddresses: [known], amount: 1n, balance: 10n });
    expect(r.warnings.some((w) => w.startsWith('DANGER'))).toBe(true);
  });
  it('recognises Tron and Dash addresses on the wrong chain', () => {
    expect(guessFamily(REF.tron)).toBe('tron');
    expect(guessFamily(REF.dash0)).toBe('dash');
    const r = checkSend({ chain: 'eth', to: REF.tron, validAddress: false, ownAddresses: [], knownAddresses: [], amount: 1n, balance: 10n });
    expect(r.errors.join()).toContain('Tron');
  });
  it('warns when sending to any of our own addresses', () => {
    const r = checkSend({ chain: 'btc', to: REF.btc1, validAddress: true, ownAddresses: [REF.btc, REF.btc1], knownAddresses: [], amount: 1n, balance: 10n });
    expect(r.warnings.some((w) => w.includes('own address'))).toBe(true);
  });
  it('flags new addresses and EVM network reminder', () => {
    const r = checkSend({ chain: 'bsc', to: REF.evm, validAddress: true, ownAddresses: ['0x1'], knownAddresses: [], amount: 1n, balance: 10n });
    expect(r.warnings.some((w) => w.includes('First time'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('EVM'))).toBe(true);
  });
});
