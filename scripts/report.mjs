// Write this week's report now (it is otherwise written on Sunday evening).
//
//   node scripts/report.mjs            this week, saved for the family page
//   node scripts/report.mjs --print    also print the Markdown
import { profile } from '../src/lib/store.js';
import { localNow } from '../src/schedule.js';
import { buildReport, writeReport } from '../src/report.js';

const date = localNow(new Date(), profile().timezone || 'UTC').date;
const r = writeReport(date);
if (process.argv.includes('--print')) console.log(`\n${buildReport(date)}`);
console.log(`✓ ${r.name} saved on the Sprite (family page → This week's report)`);
