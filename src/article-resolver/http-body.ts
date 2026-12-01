export async function readHttpBody(
  response: Response,
  maxBytes = 10_000_000,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > maxBytes)
        throw new Error('HTTP body exceeds 10 MB inspection limit');
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}
