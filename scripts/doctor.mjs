// Check every connector from where the code really runs (the Sprite), with one
// cheap read-only call each. Nothing is sent to the family and no call is placed.
//
//   sprite exec -- bash -c 'cd ~/supper-call && node scripts/doctor.mjs'
import { api, connected, connectorMode } from '../src/lib/connectors.js';
import { profile, runtime } from '../src/lib/store.js';
import { TEXT_MODEL, VISION_MODEL, LOCAL_MODEL, localReady } from '../src/ollama.js';
import { APIFY_TASK } from '../src/places.js';
import { INDEX, memoryStats } from '../src/memory.js';

const p = profile();
const rt = runtime.get();
const CHECKS = {
  elevenlabs: async () => {
    const agent = (await api('elevenlabs', `/v1/convai/agents/${rt.agent_id}`)).name;
    const line = rt.family_agent_id ? (await api('elevenlabs', `/v1/convai/agents/${rt.family_agent_id}`)).name : null;
    const fridge = rt.fridge_agent_id ? (await api('elevenlabs', `/v1/convai/agents/${rt.fridge_agent_id}`)).name : null;
    return `agent "${agent}"; ${line ? `family line "${line}"` : 'no family line yet (scripts/setup-agent.mjs)'}; `
      + `${fridge ? `fridge "${fridge}"` : 'no fridge yet'}; `
      + `family phone ${p.family_phone ? 'set' : 'not set ("family_phone" in the profile)'}`;
  },
  ollama: async () => { // Ollama Cloud, through the connector
    const names = (await api('ollama', '/api/tags')).models.map((m) => m.name);
    const missing = [TEXT_MODEL, VISION_MODEL].filter((m) => !names.includes(m));
    return missing.length ? `reachable, but missing models: ${missing.join(', ')}` : `${TEXT_MODEL} and ${VISION_MODEL} available`;
  },
  typesafe: async () => `models: ${(await api('typesafe', '/v1/models')).models.map((m) => m.name).join(', ')}`,
  pushover: async () => {
    if (!p.pushover_user) return 'connected; add "pushover_user" to the profile to validate the family\'s key';
    await api('pushover', '/1/users/validate.json', { method: 'POST', body: { user: p.pushover_user } });
    return 'family user key is valid';
  },
  pinecone: async () => {
    try {
      const m = await memoryStats();
      return `memory index "${INDEX}" ${m.ready ? 'ready' : 'not ready'} (${m.model}), ${m.notes} notes`;
    } catch (err) {
      if (err.status === 404) return `reachable; the memory index "${INDEX}" is created after the first call`;
      throw err;
    }
  },
  // The Apify connector runs saved tasks and reads runs and datasets. The
  // fridge's task is saved once from the laptop (scripts/setup-apify.mjs).
  apify: async () => {
    const tasks = (await api('apify', '/v2/actor-tasks', { query: { limit: '100' } })).data.items;
    const task = tasks.find((t) => t.name === APIFY_TASK);
    return `${task ? `task "${APIFY_TASK}" ready` : 'reachable, but no fridge task yet (run scripts/setup-apify.mjs on the laptop)'}; `
      + `home_area ${p.home_area ? `"${p.home_area}"` : 'not set'}`;
  },
};

console.log(`${(await localReady()) ? '✓' : '○'} ${'ollama'.padEnd(10)} ${LOCAL_MODEL} on the Sprite: ${(await localReady()) ? 'ready (used first)' : 'not running'}`);
for (const [provider, check] of Object.entries(CHECKS)) {
  if (!(await connected(provider))) { console.log(`○ ${provider.padEnd(10)} not connected`); continue; }
  try {
    console.log(`✓ ${provider.padEnd(10)} ${await check()} (${connectorMode(provider)})`);
  } catch (err) {
    console.log(`✗ ${provider.padEnd(10)} ${err.message.slice(0, 200)}`);
  }
}
