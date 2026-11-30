// The hedge: the model on the Sprite starts first; Ollama Cloud (through the
// connector) joins only if the Sprite is slow or fails, and the first answer wins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hedge } from '../src/ollama.js';

const SPRITE = { where: 'sprite', model: 'gemma4:e2b-it-qat' };
const CLOUD = { where: 'cloud', model: 'gpt-oss:120b' };
const after = (ms, value, fail = false) => new Promise((res, rej) => setTimeout(() => (fail ? rej(new Error(value)) : res(value)), ms));

test('a warm Sprite answers and nothing goes to the cloud', async () => {
  const asked = []; let info;
  const out = await hedge(SPRITE, CLOUD, (t) => { asked.push(t.where); return after(10, t.where); }, 100, (t, i) => { info = { ...i, where: t.where }; });
  assert.equal(out, 'sprite');
  assert.deepEqual(asked, ['sprite']);
  assert.deepEqual(info, { hedged: false, where: 'sprite' });
});

test('a cold Sprite: the cloud joins after the wait and the first answer wins', async () => {
  const asked = []; let info;
  const out = await hedge(SPRITE, CLOUD, (t) => { asked.push(t.where); return t.where === 'sprite' ? after(300, 'sprite') : after(10, 'cloud'); }, 50, (t, i) => { info = { ...i, where: t.where }; });
  assert.equal(out, 'cloud');
  assert.deepEqual(asked, ['sprite', 'cloud']);
  assert.deepEqual(info, { hedged: true, where: 'cloud' });
});

test('if the Sprite fails, the cloud is asked at once, without waiting', async () => {
  const t0 = Date.now();
  const out = await hedge(SPRITE, CLOUD, (t) => (t.where === 'sprite' ? after(5, 'oom', true) : after(5, 'cloud')), 10_000);
  assert.equal(out, 'cloud');
  assert.ok(Date.now() - t0 < 1000);
});

test('if both fail, the error comes back; with no cloud, the Sprite alone answers', async () => {
  await assert.rejects(hedge(SPRITE, CLOUD, (t) => after(5, `${t.where} down`, true), 10), /down/);
  assert.equal(await hedge(SPRITE, null, () => after(20, 'sprite'), 1), 'sprite');
});
