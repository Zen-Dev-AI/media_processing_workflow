/** Inject with `@Inject(OUTPUT_STORAGE)`. */
export const OUTPUT_STORAGE = Symbol('OUTPUT_STORAGE');

/**
 * Job outputs in the long-term bucket as the API sees them
 * (add-processing-pipeline design D7): links the browser can fetch directly,
 * and playlist text the API rewrites. The API never writes outputs.
 */
export interface OutputStorage {
  /** A GET link for `key`, valid for `ttlSeconds`. */
  signReadUrl(key: string, ttlSeconds: number): Promise<string>;
  /** The object at `key` as UTF-8 text (HLS playlists). */
  readText(key: string): Promise<string>;
}
