// Test-only: files that aren't media but name media elsewhere, which FFmpeg
// would open. `target` is the URL or path they name.

export const hlsPlaylist = (target: string) =>
  `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:1
#EXTINF:1.0,
${target}
#EXT-X-ENDLIST
`;

export const dashManifest = (target: string) =>
  `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1S" minBufferTime="PT1S" profiles="urn:mpeg:dash:profile:isoff-main:2011">
<Period><AdaptationSet mimeType="video/mp4">
<Representation id="1" bandwidth="1000" codecs="avc1.64000a" width="320" height="240">
<BaseURL>${target}</BaseURL>
<SegmentList duration="1"><SegmentURL media="${target}"/></SegmentList>
</Representation></AdaptationSet></Period></MPD>
`;

/** A relative name: FFmpeg itself refuses a concat list with absolute ones. */
export const concatList = (name: string) =>
  `ffconcat version 1.0\nfile ${name}\n`;
