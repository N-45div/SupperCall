// Check every connector from where the code really runs (the Sprite), with one
// cheap read-only call each. Nothing is sent to the family and no call is placed.
//
//   sprite exec -- bash -c 'cd ~/supper-call && node scripts/doctor.mjs'
import { api, connected, connectorMode } from '../src/lib/connectors.js';
import { profile, runtime } from '../src/lib/store.js';
import { TEXT_MODEL, VISION_MODEL, LOCAL_MODEL, localReady } from '../src/ollama.js';

const p = profile();
const rt = runtime.get();
const CHECKS = {
  elevenlabs: async () => {
    const agent = (await api('elevenlabs', `/v1/convai/agents/${rt.agent_id}`)).name;
    const line = rt.family_agent_id ? (await api('elevenlabs', `/v1/convai/agents/${rt.family_agent_id}`)).name : null;
    return `agent "${agent}"; ${line ? `family line "${line}"` : 'no family line yet (scripts/setup-agent.mjs)'}; `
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
  pinecone: async () => `${(await api('pinecone', '/indexes', { headers: { 'X-Pinecone-Api-Version': '2026-07' } })).indexes?.length ?? 0} index(es)`,
  // The Apify connector only forwards Actor runs and datasets, so ask for a run
  // that can't exist: Apify's own "not found" proves the key and route work.
  apify: async () => {
    try { await api('apify', '/v2/actor-runs/supper-call-doctor'); } catch (err) {
      if (err.status === 404 && /record-not-found/.test(err.message)) return 'reachable (Actor runs and datasets)';
      throw err;
    }
    return 'reachable';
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
