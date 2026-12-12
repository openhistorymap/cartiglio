// What features are: layers, the typed points the editor offers, and how each maps to OSM/OHM tags.
// Tags are the data; the "type" shown in the editor is derived from them.

// Layers of an OFM world (fantasy) and of a transcription (historical). `topology` layers share
// edges with each other (moving a shared vertex moves it everywhere).
export const FANTASY_LAYERS = [
  { name: 'land', geom: 'polygon', topology: true, label: { en: 'Land', it: 'Terre emerse' } },
  { name: 'oceans', geom: 'polygon', topology: true, label: { en: 'Seas and lakes', it: 'Mari e laghi' } },
  { name: 'regions', geom: 'polygon', topology: true, label: { en: 'Regions', it: 'Regioni' } },
  { name: 'biomes', geom: 'polygon', topology: true, label: { en: 'Biomes', it: 'Biomi' } },
  { name: 'forests', geom: 'polygon', topology: true, label: { en: 'Forests', it: 'Foreste' } },
  { name: 'rivers', geom: 'line', topology: true, label: { en: 'Rivers', it: 'Fiumi' } },
  { name: 'roads', geom: 'line', topology: true, label: { en: 'Roads', it: 'Strade' } },
  { name: 'mountains', geom: 'any', topology: false, label: { en: 'Ridges and peaks', it: 'Creste e vette' } },
  { name: 'locations', geom: 'point', topology: false, label: { en: 'Places', it: 'Luoghi' } },
  { name: 'nobility', geom: 'point', topology: false, label: { en: 'Nobility', it: 'Nobiltà' } },
  { name: 'contours', geom: 'line', topology: false, generated: true, label: { en: 'Contours', it: 'Isoipse' } },
];

export const HISTORICAL_LAYERS = [
  { name: 'boundaries', geom: 'polygon', topology: true, label: { en: 'Boundaries and areas', it: 'Confini e aree' } },
  { name: 'water', geom: 'any', topology: true, label: { en: 'Water', it: 'Acque' } },
  { name: 'landuse', geom: 'polygon', topology: true, label: { en: 'Land use', it: 'Uso del suolo' } },
  { name: 'buildings', geom: 'polygon', topology: true, label: { en: 'Buildings', it: 'Edifici' } },
  { name: 'walls', geom: 'line', topology: true, label: { en: 'Walls and fortifications', it: 'Mura e fortificazioni' } },
  { name: 'roads', geom: 'line', topology: true, label: { en: 'Streets and roads', it: 'Strade' } },
  { name: 'places', geom: 'point', topology: false, label: { en: 'Places', it: 'Luoghi' } },
  { name: 'contours', geom: 'line', topology: false, generated: true, label: { en: 'Contours', it: 'Isoipse' } },
];

// Typed points: the tags each type writes. `layer` is where it goes by default.
export const POINT_TYPES = [
  { type: 'city', tags: { place: 'city' }, icon: '◉', label: { en: 'City', it: 'Città' } },
  { type: 'town', tags: { place: 'town' }, icon: '●', label: { en: 'Town', it: 'Borgo' } },
  { type: 'village', tags: { place: 'village' }, icon: '•', label: { en: 'Village', it: 'Villaggio' } },
  { type: 'castle', tags: { historic: 'castle' }, icon: '♜', label: { en: 'Castle', it: 'Castello' } },
  { type: 'ruin', tags: { historic: 'ruins' }, icon: '⌂', label: { en: 'Ruin', it: 'Rovina' } },
  { type: 'port', tags: { harbour: 'yes', 'seamark:type': 'harbour' }, icon: '⚓', label: { en: 'Port', it: 'Porto' } },
  { type: 'pass', tags: { mountain_pass: 'yes', natural: 'saddle' }, icon: '⋀', label: { en: 'Pass', it: 'Valico' } },
  { type: 'temple', tags: { amenity: 'place_of_worship', building: 'temple' }, icon: '⛩', label: { en: 'Temple', it: 'Tempio' } },
  { type: 'church', tags: { amenity: 'place_of_worship', religion: 'christian' }, icon: '✝', label: { en: 'Church', it: 'Chiesa' } },
  { type: 'monastery', tags: { amenity: 'monastery' }, icon: '⛪', label: { en: 'Monastery', it: 'Monastero' } },
  { type: 'tower', tags: { man_made: 'tower', 'tower:type': 'defensive' }, icon: '♖', label: { en: 'Tower', it: 'Torre' } },
  { type: 'gate', tags: { barrier: 'city_wall', historic: 'city_gate' }, icon: '⊓', label: { en: 'City gate', it: 'Porta' } },
  { type: 'bridge', tags: { man_made: 'bridge' }, icon: '⌒', label: { en: 'Bridge', it: 'Ponte' } },
  { type: 'mine', tags: { man_made: 'adit', resource: 'ore' }, icon: '⚒', label: { en: 'Mine', it: 'Miniera' } },
  { type: 'battlefield', tags: { historic: 'battlefield' }, icon: '⚔', label: { en: 'Battlefield', it: 'Campo di battaglia' } },
  { type: 'square', tags: { place: 'square' }, icon: '□', label: { en: 'Square', it: 'Piazza' } },
  { type: 'peak', tags: { natural: 'peak' }, icon: '▲', label: { en: 'Peak', it: 'Vetta' }, layer: 'mountains', needs: ['ele'] },
];

export const LINE_TYPES = [
  { type: 'road', tags: { highway: 'primary' }, layer: 'roads', label: { en: 'Main road', it: 'Strada principale' } },
  { type: 'track', tags: { highway: 'track' }, layer: 'roads', label: { en: 'Track', it: 'Sentiero' } },
  { type: 'street', tags: { highway: 'residential' }, layer: 'roads', label: { en: 'Street', it: 'Via' } },
  { type: 'river', tags: { waterway: 'river' }, layer: 'rivers', label: { en: 'River', it: 'Fiume' } },
  { type: 'canal', tags: { waterway: 'canal' }, layer: 'water', label: { en: 'Canal', it: 'Canale' } },
  { type: 'ridge', tags: { natural: 'ridge' }, layer: 'mountains', label: { en: 'Ridge', it: 'Cresta' }, needs: ['ele'] },
  { type: 'city_wall', tags: { barrier: 'city_wall' }, layer: 'walls', label: { en: 'City wall', it: 'Mura' } },
];

export const AREA_TYPES = [
  { type: 'region', tags: { boundary: 'administrative', admin_level: '4' }, layer: 'regions', label: { en: 'Region', it: 'Regione' } },
  { type: 'realm', tags: { boundary: 'administrative', admin_level: '2' }, layer: 'regions', label: { en: 'Realm', it: 'Regno' } },
  { type: 'lake', tags: { natural: 'water', water: 'lake', class: 'lake' }, layer: 'oceans', label: { en: 'Lake', it: 'Lago' } },
  { type: 'forest', tags: { natural: 'wood' }, layer: 'forests', label: { en: 'Forest', it: 'Foresta' } },
  { type: 'building', tags: { building: 'yes' }, layer: 'buildings', label: { en: 'Building', it: 'Edificio' } },
  { type: 'square_area', tags: { place: 'square', highway: 'pedestrian', area: 'yes' }, layer: 'landuse', label: { en: 'Square (area)', it: 'Piazza (area)' } },
  { type: 'garden', tags: { leisure: 'garden' }, layer: 'landuse', label: { en: 'Garden', it: 'Giardino' } },
  { type: 'farmland', tags: { landuse: 'farmland' }, layer: 'landuse', label: { en: 'Fields', it: 'Campi' } },
  { type: 'town_area', tags: { place: 'town', boundary: 'administrative', admin_level: '8' }, layer: 'boundaries', label: { en: 'Town limits', it: 'Limiti urbani' } },
];

export function typeOf(props = {}) {
  for (const t of [...POINT_TYPES, ...LINE_TYPES, ...AREA_TYPES]) {
    if (Object.entries(t.tags).every(([k, v]) => props[k] === v)) return t;
  }
  for (const t of [...POINT_TYPES, ...LINE_TYPES, ...AREA_TYPES]) {
    const [k, v] = Object.entries(t.tags)[0];
    if (props[k] === v) return t;
  }
  return null;
}

// Keys that are the editor's own bookkeeping, never written as OSM tags.
export const INTERNAL_KEYS = new Set(['downstream', 'class', 'title', 'key', 'wiki_url', 'color', 'selected']);

// Light checks of a feature's tags; returns a list of messages.
export function checkTags(props = {}, { historical = false } = {}) {
  const out = [];
  if (historical) {
    if (!props.start_date) out.push('start_date is missing');
    if (!props.source && !props['source:name']) out.push('source is missing');
  }
  const t = typeOf(props);
  for (const k of t?.needs || []) if (props[k] === undefined || props[k] === '') out.push(`${k} is needed for a ${t.type}`);
  if (props.ele !== undefined && !Number.isFinite(Number(props.ele))) out.push('ele must be a number of metres');
  return out;
}
