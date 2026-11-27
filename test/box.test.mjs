// Box intake (bottle photo → draft card → approval) and the weekly report.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tempDataDir, stubFetch } from './helpers.mjs';

const dataDir = tempDataDir({
  'profile.json': {
    elder_name: 'Ruth', family_name: 'Maya', emergency_number: '911', timezone: 'America/Los_Angeles', call_time: '17:30',
    meds: [{ name: 'lisinopril', dose: '10 mg', approved: true }],
  },
  'runtime.json': { box: { folders: { root: 'f0', photos: 'f1', drafts: 'f2', approved: 'f3', reports: 'f4', fridge: 'f5' } } },
});
Object.assign(process.env, { OLLAMA_API_KEY: 'test', BOX_DEVELOPER_TOKEN: 'test' });

const net = stubFetch();
const { draftCard, parseCard, syncBox, whenFromDirections } = await import('../src/intake.js');
const { buildReport, weekOf } = await import('../src/report.js');
const { profile } = await import('../src/lib/store.js');
after(() => { net.restore(); rmSync(dataDir, { recursive: true, force: true }); });

const bottle = { is_medicine_label: true, legible: true, drug_name: 'Zocor', strength: '20 mg', directions: 'Take 1 tablet by mouth every evening' };
const ingredient = { name: 'simvastatin', rxcui: '36567' };

test('a draft card says what was read and what her label warns about', () => {
  const card = draftCard({ photo: 'IMG_1.jpg', bottle, ingredient });
  assert.match(card, /^Medicine: simvastatin$/m);
  assert.match(card, /RxNorm says this is simvastatin/);
  assert.match(card, /grapefruit.*dailymed/);
  assert.match(card, /move this file to "3\. Approved medicines"/);
  assert.deepEqual(parseCard(card), { name: 'simvastatin', dose: '20 mg', when: 'evening', approved: true, source: 'box' });
  assert.equal(parseCard('Medicine: unknown'), null);
  assert.equal(whenFromDirections('Take at bedtime'), 'bedtime');
});

test('a bottle photo becomes a draft, and only approved cards become her medicines', async () => {
  const uploads = [];
  net.on('api.box.com/2.0/folders/f1/items', { entries: [{ type: 'file', id: 'p1', name: 'IMG_1.jpg' }, { type: 'file', id: 'p2', name: 'notes.pdf' }] });
  net.on('api.box.com/2.0/files/p1/content', () => new Response(Buffer.from('fake-jpeg')));
  net.on('ollama.com/api/chat', (c) => {
    assert.equal(c.body.messages[0].images[0], Buffer.from('fake-jpeg').toString('base64'));
    return { message: { content: JSON.stringify(bottle) } };
  });
  net.on('rxnav.nlm.nih.gov/REST/approximateTerm.json', { approximateGroup: { candidate: [{ rxcui: '563654' }] } });
  net.on('rxnav.nlm.nih.gov/REST/rxcui/563654/related.json', { relatedGroup: { conceptGroup: [{ tty: 'IN', conceptProperties: [{ rxcui: '36567', name: 'simvastatin' }] }] } });
  net.on('upload.box.com/api/2.0/files/content', async (c) => {
    uploads.push({ attributes: JSON.parse(c.body.get('attributes')), text: await c.body.get('file').text() });
    return new Response(JSON.stringify({ entries: [{ id: 'd1', name: 'simvastatin 20 mg.txt' }] }), { status: 201 });
  });
  net.on('api.box.com/2.0/folders/f3/items', { entries: [] });

  let r = await syncBox();
  assert.deepEqual(r.drafted, [{ photo: 'IMG_1.jpg', draft: 'simvastatin 20 mg' }]);
  assert.equal(r.approved, null, 'nothing approved yet: her existing list stays');
  assert.equal(uploads[0].attributes.parent.id, 'f2', 'drafts go to "Needs your OK"');
  assert.deepEqual(profile().meds.map((m) => m.name), ['lisinopril']);

  // The family moves the card to "Approved medicines".
  net.on('api.box.com/2.0/folders/f3/items', { entries: [{ type: 'file', id: 'd1', name: 'simvastatin 20 mg.txt', modified_at: '2026-11-28T10:00:00Z' }] });
  net.on('api.box.com/2.0/files/d1/content', () => new Response(uploads[0].text));
  r = await syncBox();
  assert.deepEqual(r.drafted, [], 'each photo is read once');
  assert.deepEqual(r.approved, ['simvastatin']);
  assert.deepEqual(profile().meds.map((m) => [m.name, m.dose, m.approved]), [['simvastatin', '20 mg', true]]);
});

test('the weekly report shows each day, the label quotes and the pharmacist questions', () => {
  const calls = [
    {
      outcome: 'completed', started_at: '2026-11-24T01:40:00Z', // Mon 17:40 in LA
      facts: { meals_eaten: 1, fluids_cups: 3, meds_taken: 'all', appetite: 'poor', mood: 'okay', concerns: 'Her knee hurts.' },
      findings: [{ rule_id: 'simvastatin-grapefruit', drug: 'simvastatin', trigger: 'grapefruit', label_quote: 'Avoid grapefruit juice.', label_url: 'https://dailymed.example', pharmacist_question: 'Is grapefruit safe with simvastatin?' }],
      decision: { level: 'alert', by: 'FDA label rule', reasons: ['simvastatin: grapefruit (FDA label)'] },
    },
    { outcome: 'missed', placed_at: '2026-11-25T01:30:00Z' },
  ];
  const md = buildReport('2026-11-28', { calls, p: profile() });
  assert.deepEqual(weekOf('2026-11-28')[0], '2026-11-23');
  assert.match(md, /week of Mon, Nov 23/);
  assert.match(md, /1 of 2 calls answered/);
  assert.match(md, /\| Mon, Nov 23 \| 1 \| ~3 cups \| all \| poor \| okay \| Family told that night \|/);
  assert.match(md, /\| Tue, Nov 24 \| no answer \|/);
  assert.match(md, /“Avoid grapefruit juice\.” \[FDA label\]\(https:\/\/dailymed\.example\)/);
  assert.match(md, /1\. Is grapefruit safe with simvastatin\?/);
  assert.match(md, /Her knee hurts/);
  assert.match(md, /not medical advice/);
});
