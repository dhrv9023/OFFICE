/**
 * R7.4: whether the scene should say that the view it shows is out of date: its
 * `validUntil` (epoch ms) has been reached and has not been reported yet. The same
 * boundary as `isExpired` (at the instant itself it is past).
 */
export function viewJustExpired(
  validUntil: number | null,
  alreadyReported: number | null,
  now: number,
): validUntil is number {
  return validUntil !== null && validUntil !== alreadyReported && now >= validUntil;
}
