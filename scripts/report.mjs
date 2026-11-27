// Write this week's report now (it is otherwise written on Sunday evening).
//
//   node scripts/report.mjs            this week, uploaded to Box if connected
//   node scripts/report.mjs --print    also print the Markdown
import { profile } from '../src/lib/store.js';
import { localNow } from '../src/schedule.js';
import { buildReport, writeReport } from '../src/report.js';

const date = localNow(new Date(), profile().timezone || 'UTC').date;
const r = await writeReport(date);
if (process.argv.includes('--print')) console.log(`\n${buildReport(date)}`);
console.log(`✓ ${r.name} ${r.box ? `uploaded to Box (file ${r.box.file_id})` : 'saved on the Sprite (Box not connected)'}`);
