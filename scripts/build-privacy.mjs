// Rewrites the generated part of privacy.html from legal-data.json. Run after editing the privacy text there.
//   node scripts/build-privacy.mjs          write privacy.html
//   node scripts/build-privacy.mjs --check  only check; exit 1 if privacy.html is out of date
import { readFileSync, writeFileSync } from 'node:fs';
import { fillPage } from './privacy-render.mjs';

const data = JSON.parse(readFileSync(new URL('../legal-data.json', import.meta.url), 'utf8'));
const file = new URL('../privacy.html', import.meta.url);
const now = readFileSync(file, 'utf8'), next = fillPage(now, data.privacy);
if (process.argv.includes('--check')) { if (now !== next) { console.error('privacy.html is out of date: run node scripts/build-privacy.mjs'); process.exit(1); } process.exit(0); }
writeFileSync(file, next);
console.log(now === next ? 'privacy.html already matches legal-data.json' : 'privacy.html updated');
