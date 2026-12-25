/**
 * Maps between an SDP's media sections ("m=" lines) and their `a=mid:` identifiers.
 *
 * ICE candidates name their media section by mid and/or by m-line index. libdatachannel only
 * reports the mid, so the host used to send `sdpMLineIndex: null`. Receivers that rely on the
 * index (older stacks, or a mid that does not match) then had to guess. These helpers let each
 * side fill in the missing half from the SDP it already holds.
 */
function mediaSections(sdp: string): Array<string | null> {
  const mids: Array<string | null> = [];
  for (const raw of String(sdp ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('m=')) mids.push(null);
    else if (line.startsWith('a=mid:') && mids.length > 0 && mids[mids.length - 1] === null) {
      mids[mids.length - 1] = line.slice('a=mid:'.length).trim();
    }
  }
  return mids;
}

/** The m-line index of `mid` in `sdp`, or null if that SDP has no such media section. */
export function mlineIndexForMid(sdp: string | null | undefined, mid: string | null | undefined): number | null {
  if (!sdp || !mid) return null;
  const index = mediaSections(sdp).indexOf(mid);
  return index >= 0 ? index : null;
}

/** The mid of the media section at `index`, or null when unknown. */
export function midForMlineIndex(sdp: string | null | undefined, index: number | null | undefined): string | null {
  if (!sdp || index === null || index === undefined || !Number.isInteger(index) || index < 0) return null;
  return mediaSections(sdp)[index] ?? null;
}
