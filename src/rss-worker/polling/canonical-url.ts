import { httpUrl } from '../../article-resolver/article-resolver.types';

export function canonicalPublisherUrl(value: string): string {
  const url = new URL(httpUrl(value));
  if (url.hostname === 'google.com' || url.hostname.endsWith('.google.com')) {
    throw new Error('Publisher URL must not be a Google News or consent URL');
  }
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (
      /^utm_/i.test(key) ||
      /^(fbclid|gclid|dclid|msclkid|yclid|mc_cid|mc_eid)$/i.test(key)
    ) {
      url.searchParams.delete(key);
    }
  }
  url.searchParams.sort();
  return url.href;
}
