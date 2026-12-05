import { describe, expect, it } from 'vitest';
import { Cell, internal, loadMessage } from '@ton/ton';
import { keyPairFromSeed } from '@ton/crypto';
import { fromHex } from '../src/core/bytes';
import { buildExternalBoc, createTonQueue, tonWallet } from '../src/chains/ton';
import { REF } from './fixtures';

describe('TON request queue (toncenter allows ~1 request/second)', () => {
  it('runs one request at a time, spaced apart', async () => {
    const q = createTonQueue(50);
    let running = 0;
    let maxRunning = 0;
    const starts: number[] = [];
    const job = () =>
      q(async () => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        starts.push(Date.now());
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return 1;
      });
    await Promise.all([job(), job(), job(), job()]);
    expect(maxRunning).toBe(1);
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(45);
  });

  it('retries on 429 and then succeeds', async () => {
    const q = createTonQueue(0, 4, async () => {});
    let n = 0;
    const r = await q(async () => {
      if (n++ < 2) throw Object.assign(new Error('Request failed with status code 429'), { response: { status: 429 } });
      return 'ok';
    });
    expect(r).toBe('ok');
    expect(n).toBe(3);
  });

  it('gives a clear message when still rate-limited after retries', async () => {
    const q = createTonQueue(0, 2, async () => {});
    await expect(q(async () => Promise.reject(new Error('Request failed with status code 429')))).rejects.toThrow('busy');
  });

  it('does not retry other errors (a send is never repeated by accident)', async () => {
    const q = createTonQueue(0, 4, async () => {});
    let n = 0;
    await expect(
      q(async () => {
        n++;
        throw new Error('Request failed with status code 500');
      }),
    ).rejects.toThrow('500');
    expect(n).toBe(1);
  });

  it('a failed job does not block the next one', async () => {
    const q = createTonQueue(0, 0, async () => {});
    await expect(q(async () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(await q(async () => 7)).toBe(7);
  });
});

describe('TON external message (built offline)', () => {
  const kp = keyPairFromSeed(Buffer.from(fromHex(REF.tonPriv)));
  const to = tonWallet(kp.publicKey, 'v4', 'mainnet').address;
  for (const version of ['w5', 'v4'] as const) {
    it(`${version}: goes to our wallet, carries deploy code only when the wallet is new`, () => {
      const wallet = tonWallet(kp.publicKey, version, 'mainnet');
      const msg = internal({ to, value: 1_000_000n, bounce: false, body: 'hi' });
      const fresh = loadMessage(Cell.fromBoc(buildExternalBoc(wallet, kp.secretKey, 0, false, msg))[0].beginParse());
      expect(fresh.info.type).toBe('external-in');
      expect((fresh.info as any).dest.equals(wallet.address)).toBe(true);
      expect(fresh.init).toBeTruthy();
      const used = loadMessage(Cell.fromBoc(buildExternalBoc(wallet, kp.secretKey, 5, true, msg))[0].beginParse());
      expect(used.init).toBeFalsy();
    });
  }
});
