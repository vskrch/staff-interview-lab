/** Voice keyword assembly (SPEC §9): general terms plus the active card's. */
import type { Card, VoiceConfig } from "./content";

export function cardTerms(card: Card): string[] {
  const words = new Set<string>();
  for (const constraint of card.constraints) words.add(constraint.topic);
  for (const probe of card.probes) words.add(probe.topic);
  for (const word of card.title.split(/[^A-Za-z0-9]+/)) {
    if (word.length >= 4) words.add(word);
  }
  return [...words];
}

export function transcriptionKeywords(
  voice: VoiceConfig,
  card: Card,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const keyword of [...voice.transcription.keywords, ...cardTerms(card)]) {
    const key = keyword.trim().toLowerCase();
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(keyword.trim());
  }
  return out;
}
