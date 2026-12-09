/**
 * The `Authorization` header value for a request the HLS player makes, or
 * null for none (design D7). Playlists come from the API and need the access
 * token; segments come from S3 as signed links, and S3 rejects a signed
 * request that also carries an `Authorization` header.
 */
export function hlsAuthorization(
  url: string,
  apiUrl: string,
  accessToken: string | null,
): string | null {
  if (!accessToken) return null;
  const base = apiUrl.replace(/\/+$/, '');
  return url.startsWith(`${base}/`) ? `Bearer ${accessToken}` : null;
}
