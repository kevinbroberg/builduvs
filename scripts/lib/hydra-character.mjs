// Character resolution for the Hydra-backed scrapers (fetch-regional-hydra,
// lc-round3-meta, lc-round4-meta). One copy instead of three.
//
// 1. Name match against cardeio-ids.json, the long-standing source of the
//    lowercase character names the rest of the pipeline uses.
// 2. Fallback for cards that catalog lacks (it predates FT01 and has gaps like
//    Tekken 8): Hydra card id (or name, for overrides) → uvsId via
//    card-crosswalk.json → character name. The carde.io spelling for that uvsId
//    wins when one exists; otherwise the name comes from our own card files.
//    Deliberately NOT a name-only match over our card files: old promos like
//    "Yoshimitsu." collide with Tekken 8's "Yoshimitsu" under canon().
//
// Hydra's FT01 names embed a newline ("Wendy Marvell,\nSky Dragon Slayer").
import { readFileSync } from 'fs';
import { buildCharacterByCanonName } from '../../src/js/cardeio_index.js';
import { uvsId } from '../../src/js/card_id.js';

// Lowercase + collapse every run of punctuation/whitespace. The Hydra API's
// normalized_name drops commas/slashes/apostrophes ("godzilla king of the monsters")
// while cardeio-ids.json keeps them, so both sides are canonicalized to match.
export const canon = s => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const cardeioIds = JSON.parse(readFileSync('src/assets/cardeio-ids.json', 'utf8'));
const characterByNormName = buildCharacterByCanonName(cardeioIds, canon);

const crosswalk = JSON.parse(readFileSync('src/assets/card-crosswalk.json', 'utf8'));
const characterByUvsId = {};
for (const f of [ // every file card_provider.js imports; same list as build-card-crosswalk.mjs
  'heroesclash.json', 'rampage_dlc.json', 'rampage.json', 'provs.json',
  'gg-critrole.json', 'sjw-mha4.json', 'cards.json', 'kaiju.json',
  'teamhero.json', 'mha09.json', 'tekken8.json', 'sf6-2026.json',
  'fairytail.json',
]) {
  for (const c of JSON.parse(readFileSync(`src/assets/${f}`, 'utf8'))) {
    if (!/^character$/i.test(c.type ?? '') || !c.name) continue;
    const id = uvsId(c);
    if (id && !characterByUvsId[id]) characterByUvsId[id] = c.name.toLowerCase();
  }
}
for (const [cardeioId, data] of Object.entries(cardeioIds)) {
  const id = crosswalk.byCardeioId[cardeioId];
  if (id && data.cardType === 'Character') characterByUvsId[id] = data.name;
}

const flat = s => (s ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
const byName = name => {
  const key = canon(name);
  return (key && characterByNormName[key]) || null;
};
const byCrosswalk = (hydraId, name) => {
  const id = (hydraId && crosswalk.byHydraId[hydraId]) || crosswalk.byName[flat(name).toLowerCase()];
  return (id && characterByUvsId[id]) || null;
};

export function identifyCharacter(deck) {
  const sections = deck?.sections ?? [];
  // Only scan the "Starting Character" section: main decks and sideboards can legally
  // contain Character-typed cards (backup characters like "Jester Lavorre"), which
  // would otherwise mis-resolve as the deck's character. Fall back to all sections
  // only if no character-named section exists.
  const charSections = sections.filter(s => /character/i.test(s.name ?? ''));
  const cards = (charSections.length ? charSections : sections).flatMap(s => s.cards ?? []);
  for (const card of cards) {
    for (const field of [card.card?.normalized_name, card.card?.name, card.card?.display_name]) {
      const hit = byName(field);
      if (hit) return hit;
    }
  }
  for (const card of cards) {
    const hit = byCrosswalk(card.card?.id, card.card?.name);
    if (hit) return hit;
  }
  return null;
}

// Resolve the character from an override's markdown Character section, mirroring
// identifyCharacter(); null lets gen-locals fall back to the deck file's section.
export function overrideCharacter(md) {
  const section = md.match(/^## [^\n]*Character[^\n]*\n([\s\S]*?)(?=\n## |$)/m)?.[1] ?? '';
  const names = section.split('\n').map(l => l.match(/^\d+x\s+(.+)$/)?.[1]).filter(Boolean);
  for (const n of names) { const hit = byName(n); if (hit) return hit; }
  for (const n of names) { const hit = byCrosswalk(null, n); if (hit) return hit; }
  return null;
}

// Re-resolve characters from the cached decks/overrides on every run instead of
// trusting what the cache stored, so resolver improvements apply without
// re-fetching. Opponent characters are re-joined through opponentDeckId, the only
// opponent key the cached match records keep. `readOverride(standing)` returns the
// override markdown or null. Logs nothing; returns new standings (cache untouched).
export function reresolveStandings(standings, readOverride = () => null) {
  let out = standings.map(r => {
    const override = readOverride(r.standing);
    const character = (r.deck ? identifyCharacter(r.deck) : null)
      ?? (override ? overrideCharacter(override) : null) ?? r.character ?? null;
    return { ...r, ...(override ? { override } : {}), character };
  });
  const charByDeckId = Object.fromEntries(out.filter(r => r.deckId && r.character).map(r => [r.deckId, r.character]));
  const rejoin = recs => (recs ?? []).map(m => ({ ...m, opponentCharacter: charByDeckId[m.opponentDeckId] ?? m.opponentCharacter }));
  return out.map(r => ({ ...r, swissRecord: rejoin(r.swissRecord), seRecord: rejoin(r.seRecord) }));
}
