import { readFileSync, readdirSync } from 'node:fs';
import { makeGrid } from '../core/grid.js';

export function readFixture(dir) {
  const base = new URL(`./fixtures/${dir}/`, import.meta.url);
  const files = new Map();
  for (const name of readdirSync(base)) files.set(name, new Uint8Array(readFileSync(new URL(name, base))));
  return files;
}

// A small island world: land polygon, two ridges and a peak, a lake.
export function island() {
  const g = makeGrid([0, 0, 1, 0.8], 200, 160);
  const land = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0.1, 0.1], [0.9, 0.08], [0.92, 0.7], [0.12, 0.72], [0.1, 0.1]]] } };
  const lake = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0.7, 0.2], [0.78, 0.2], [0.78, 0.26], [0.7, 0.26], [0.7, 0.2]]] } };
  const peaks = [{ lon: 0.45, lat: 0.45, ele: 2400 }];
  const ridges = [
    { coords: [[0.25, 0.55, 1200], [0.35, 0.6, 1600], [0.45, 0.45, 2400]], ele: 1500 },
    { coords: [[0.6, 0.55], [0.8, 0.5]], ele: 1100 },
  ];
  return { grid: g, land, lake, peaks, ridges };
}

export function maxAbs(a, b) { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; }

// A tiny XML reader for the tests: elements with attributes and children; throws on bad nesting.
export function parseXML(xml) {
  const root = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>|<\?[^>]*\?>|<!--[\s\S]*?-->/g;
  let m, last = 0;
  while ((m = re.exec(xml))) {
    const between = xml.slice(last, m.index);
    if (between.trim()) throw new Error('text outside elements: ' + between.trim().slice(0, 40));
    last = re.lastIndex;
    if (!m[2]) continue;
    if (m[1]) {
      const top = stack.pop();
      if (top.name !== m[2]) throw new Error(`</${m[2]}> closes <${top.name}>`);
      continue;
    }
    const attrs = {};
    for (const a of m[3].matchAll(/([\w:.-]+)="([^"]*)"/g)) attrs[a[1]] = a[2].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#10;/g, '\n').replace(/&amp;/g, '&');
    const el = { name: m[2], attrs, children: [] };
    stack[stack.length - 1].children.push(el);
    if (!m[4]) stack.push(el);
  }
  if (stack.length !== 1) throw new Error('unclosed <' + stack[stack.length - 1].name + '>');
  if (xml.slice(last).trim()) throw new Error('trailing text');
  return root;
}
