export interface CuratedFontPreset {
  id: string;
  name: string;
  family: string;
  sample: string;
  badge: string;
}

export const CURATED_FONTS: CuratedFontPreset[] = [
  {
    id: 'inter',
    name: 'Inter',
    family: "'Inter', system-ui, sans-serif",
    sample: 'Clean geometric UI & note copy',
    badge: 'Sans'
  },
  {
    id: 'poppins',
    name: 'Poppins',
    family: "'Poppins', sans-serif",
    sample: 'Friendly modern product headings',
    badge: 'Geometric'
  },
  {
    id: 'playfair-display',
    name: 'Playfair Display',
    family: "'Playfair Display', Georgia, serif",
    sample: 'Editorial titles & moodboards',
    badge: 'Display'
  },
  {
    id: 'jetbrains-mono',
    name: 'JetBrains Mono',
    family: "'JetBrains Mono', Consolas, monospace",
    sample: 'syncState(doc, localOrigin);',
    badge: 'Mono'
  },
  {
    id: 'space-grotesk',
    name: 'Space Grotesk',
    family: "'Space Grotesk', sans-serif",
    sample: 'Technical architecture blueprints',
    badge: 'Tech'
  },
  {
    id: 'merriweather',
    name: 'Merriweather',
    family: "'Merriweather', Georgia, serif",
    sample: 'Readable strategy & research briefs',
    badge: 'Serif'
  },
  {
    id: 'caveat',
    name: 'Caveat',
    family: "'Caveat', cursive",
    sample: 'Handwritten sticky brainstorms!',
    badge: 'Script'
  }
];

export function matchCuratedFont(rawFamily: string | undefined): CuratedFontPreset {
  if (!rawFamily) return CURATED_FONTS[0];
  const lower = rawFamily.toLowerCase();
  const matched = CURATED_FONTS.find(
    (f) => f.family.toLowerCase() === lower || lower.includes(f.name.toLowerCase())
  );
  return matched || CURATED_FONTS[0];
}
