// Zero-dependency RFC 6238 TOTP (2FA) generator using node:crypto.
import { createHmac } from "node:crypto";
import { XApiError } from "./errors.ts";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function decodeBase32(secret: string): Buffer {
  const cleaned = secret.toUpperCase().replace(/[\s\-=]+/g, "");
  if (!cleaned) {
    throw new XApiError("INVALID_INPUT", "TOTP secret cannot be empty");
  }

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i] ?? "";
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new XApiError("INVALID_INPUT", "TOTP secret contains invalid Base32 characters");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }

  if (bytes.length === 0) {
    throw new XApiError("INVALID_INPUT", "TOTP secret decoded to empty key");
  }
  return Buffer.from(bytes);
}

export interface TotpOptions {
  timestampMs?: number;
  stepSec?: number;
  digits?: number;
}

export function generateTotp(secretBase32: string, opts: TotpOptions = {}): string {
  const key = decodeBase32(secretBase32);
  const stepSec = opts.stepSec ?? 30;
  const digits = opts.digits ?? 6;
  const nowSec = Math.floor((opts.timestampMs ?? Date.now()) / 1000);
  const counter = Math.floor(nowSec / stepSec);

  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x1_0000_0000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const hmac = createHmac("sha1", key).update(counterBuf).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff);

  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, "0");
}

export function secondsRemaining(timestampMs = Date.now(), stepSec = 30): number {
  const sec = Math.floor(timestampMs / 1000);
  return stepSec - (sec % stepSec);
}
