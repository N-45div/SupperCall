// The family's Box folder.
//
//   node scripts/box.mjs setup   create "Supper Call" and its five folders
//   node scripts/box.mjs sync    read new bottle photos now, and the approved list
//
// On a Sprite this goes through the Box connector (Fly holds the OAuth token).
// On a laptop it uses BOX_DEVELOPER_TOKEN from .env.
import { connectorMode } from '../src/lib/connectors.js';
import { setupFolders, FOLDERS } from '../src/box.js';
import { syncBox } from '../src/intake.js';

const cmd = process.argv[2];
console.log(`• Box via ${connectorMode('box')}`);
if (cmd === 'setup') {
  const ids = await setupFolders();
  console.log(`✓ Box folder "${FOLDERS.root}" (${ids.root}) is ready with:`);
  for (const [k, name] of Object.entries(FOLDERS)) if (k !== 'root') console.log(`  ${name}`);
  console.log('  Drop pill-bottle photos into the first folder; drafts appear in the second.');
} else if (cmd === 'sync') {
  console.log(JSON.stringify(await syncBox(), null, 2));
} else {
  console.error('Usage: node scripts/box.mjs setup | sync');
  process.exit(1);
}
