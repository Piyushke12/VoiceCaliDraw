/**
 * Decides from the audio recogniser's own signals (never from what the words mean) whether a heard sentence is worth a request:
 * low recogniser confidence, or fewer than two letters/digits. Returns why it was dropped, or null to send it.
 */
export function lowSignal(text: string, confidence?: number): string | null {
  const letters = Array.from(text).filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
  if (letters < 2) return "too short";
  if (confidence !== undefined && confidence > 0 && confidence < 0.5) return "low confidence";
  return null;
}
