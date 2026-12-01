import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { httpUrl } from './article-resolver.types';

export type AddressLookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<{ address: string; family: number }[]>;

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export async function assertPublicHttpUrl(
  value: string,
  lookupImpl: AddressLookup = lookup,
): Promise<string> {
  const normalized = httpUrl(value);
  const url = new URL(normalized);
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.home.arpa')
  ) {
    throw new Error('Article URL must point to a public HTTP(S) resource');
  }
  const literalFamily = isIP(hostname);
  const addresses = literalFamily
    ? [{ address: hostname, family: literalFamily }]
    : await lookupImpl(hostname, { all: true, verbatim: true });
  if (
    !addresses.length ||
    addresses.some(({ address }) => !isPublicIp(address))
  )
    throw new Error('Article URL must point to a public HTTP(S) resource');
  return normalized;
}

export async function fetchPublicHttp(
  input: string,
  init: RequestInit,
  {
    fetchImpl = fetch,
    lookupImpl = lookup,
    maxRedirects = 5,
  }: {
    fetchImpl?: typeof fetch;
    lookupImpl?: AddressLookup;
    maxRedirects?: number;
  } = {},
): Promise<{ response: Response; finalUrl: string }> {
  let current = input;
  for (let redirects = 0; ; redirects++) {
    current = await assertPublicHttpUrl(current, lookupImpl);
    const response = await fetchImpl(current, { ...init, redirect: 'manual' });
    if (!redirectStatuses.has(response.status))
      return { response, finalUrl: current };
    const location = response.headers.get('location');
    if (!location) return { response, finalUrl: current };
    await response.body?.cancel();
    if (redirects >= maxRedirects)
      throw new Error(`Article redirect limit exceeded (${maxRedirects})`);
    current = new URL(location, current).href;
  }
}

export function isPublicIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family !== 6) return false;
  const value = ipv6Value(address);
  if (value === null || value === 0n || value === 1n) return false;
  if (value >> 32n === 0xffffn)
    return isPublicIpv4(ipv4FromNumber(Number(value & 0xffffffffn)));
  if (value >> 32n === 0n)
    return isPublicIpv4(ipv4FromNumber(Number(value & 0xffffffffn)));
  const top8 = Number(value >> 120n);
  if (top8 === 0xfc || top8 === 0xfd || top8 === 0xff) return false;
  if (Number(value >> 118n) === 0x3fa) return false; // fe80::/10
  if (Number(value >> 112n) === 0x2002) return false; // deprecated 6to4
  const top32 = Number(value >> 96n);
  if (top32 === 0x20010000 || top32 === 0x20010db8) return false;
  return true;
}

function isPublicIpv4(address: string) {
  const octets = address.split('.').map(Number);
  if (
    octets.length !== 4 ||
    octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)
  )
    return false;
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99)))
    return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function ipv6Value(address: string): bigint | null {
  const withoutZone = address.split('%')[0].toLowerCase();
  let input = withoutZone;
  const ipv4Match = input.match(/(?:^|:)(\d+\.\d+\.\d+\.\d+)$/);
  if (ipv4Match) {
    if (!isIP(ipv4Match[1])) return null;
    const parts = ipv4Match[1].split('.').map(Number);
    const replacement = `${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`;
    input = input.slice(0, -ipv4Match[1].length) + replacement;
  }
  const sides = input.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides[1] ? sides[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((sides.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (
    groups.length !== 8 ||
    groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))
  )
    return null;
  return groups.reduce(
    (value, group) => (value << 16n) | BigInt(`0x${group}`),
    0n,
  );
}

function ipv4FromNumber(value: number) {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.');
}
