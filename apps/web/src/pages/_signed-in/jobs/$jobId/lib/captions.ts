import type { JobOutputs } from '@repo/contracts/jobs';

/** The captions as the players offer them. */
export interface CaptionsTrack {
  url: string;
  language: string;
  /** What the captions menu shows, e.g. `American English`. */
  label: string;
}

const FALLBACK_LABEL = 'Captions';

export function captionsLabel(language: string): string {
  // `und`: the speech's language could not be told.
  if (language === 'und') return FALLBACK_LABEL;
  try {
    return (
      new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ??
      FALLBACK_LABEL
    );
  } catch {
    // Not a valid language tag.
    return FALLBACK_LABEL;
  }
}

/** `url` is the link to use, kept stable across polls by `useStableUrl`. */
export function captionsTrack(
  captions: JobOutputs['captions'],
  url: string | null,
): CaptionsTrack | null {
  if (!captions || !url) return null;
  return {
    url,
    language: captions.language,
    label: captionsLabel(captions.language),
  };
}
