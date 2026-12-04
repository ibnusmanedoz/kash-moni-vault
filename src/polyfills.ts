// Must be the first import: @ton/* libraries expect a global Buffer.
import { Buffer } from 'buffer';

if (!(globalThis as any).Buffer) (globalThis as any).Buffer = Buffer;
