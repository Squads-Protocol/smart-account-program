// Little-endian encoders and Anchor discriminators, without a codec library.
import { createHash } from 'node:crypto';

import { type Address, type ReadonlyUint8Array, getAddressDecoder, getAddressEncoder } from '@solana/kit';

export const concat = (...parts: readonly (ReadonlyUint8Array | readonly number[])[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((part) => [...part]));

const le = (value: bigint, size: number): Uint8Array =>
  Uint8Array.from({ length: size }, (_, i) => Number((BigInt.asUintN(size * 8, value) >> BigInt(8 * i)) & 0xffn));

export const u8 = (value: number) => Uint8Array.of(value);
export const u16 = (value: number) => le(BigInt(value), 2);
export const u32 = (value: number) => le(BigInt(value), 4);
export const u64 = (value: bigint | number) => le(BigInt(value), 8);
export const i64 = (value: bigint | number) => le(BigInt(value), 8);
export const u128 = (value: bigint) => le(value, 16);
export const bool = (value: boolean) => u8(value ? 1 : 0);

export const pubkey = (value: Address): Uint8Array => Uint8Array.from(getAddressEncoder().encode(value));
export const addressAt = (data: ReadonlyUint8Array, offset: number): Address =>
  getAddressDecoder().decode(data.slice(offset, offset + 32));

export const option = (value: Uint8Array | null | undefined) => (value ? concat([1], value) : u8(0));
export const vec = (items: readonly Uint8Array[]) => concat(u32(items.length), ...items);
export const string = (value: string) => {
  const bytes = new TextEncoder().encode(value);
  return concat(u32(bytes.length), bytes);
};

export const readU64 = (data: ReadonlyUint8Array, offset: number): bigint =>
  [...data.slice(offset, offset + 8)].reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
export const readU32 = (data: ReadonlyUint8Array, offset: number): number =>
  Number([...data.slice(offset, offset + 4)].reduceRight((sum, byte) => sum * 256 + byte, 0));
export const readU16 = (data: ReadonlyUint8Array, offset: number): number => (data[offset] ?? 0) | ((data[offset + 1] ?? 0) << 8);

export const sha256 = (...parts: readonly (ReadonlyUint8Array | string)[]): Uint8Array => {
  const hash = createHash('sha256');
  parts.forEach((part) => hash.update(typeof part === 'string' ? Buffer.from(part) : Buffer.from(part)));
  return Uint8Array.from(hash.digest());
};

/** Anchor discriminators: `sha256("global:<name>")[..8]` and `sha256("account:<Name>")[..8]`. */
export const ixDiscriminator = (name: string) => sha256(`global:${name}`).slice(0, 8);
export const accountDiscriminator = (name: string) => sha256(`account:${name}`).slice(0, 8);
