// Box is the family's whole interface: they drop pill-bottle photos in, move
// draft medicine cards to "Approved", and read weekly reports. Through the
// Sprites connector Fly holds the OAuth token; deletion and sharing are not
// forwarded, so the Sprite can only read and add files.
import { api, connectorMode } from './lib/connectors.js';
import { runtime } from './lib/store.js';

export const FOLDERS = {
  root: 'Supper Call',
  photos: '1. Pill bottle photos',
  drafts: '2. Needs your OK',
  approved: '3. Approved medicines',
  reports: '4. Weekly reports',
  fridge: '5. Fridge photos',
};

const UPLOAD_BASE = 'https://upload.box.com/api/2.0'; // file content lives on its own host
const conflictId = (err) => {
  const c = err.data?.context_info?.conflicts;
  return Array.isArray(c) ? c[0]?.id : c?.id;
};

export async function listFolder(folderId) {
  const r = await api('box', `/folders/${folderId}/items`, { query: { fields: 'id,name,type,modified_at,size', limit: '1000' } });
  return r.entries || [];
}

export async function ensureFolder(name, parentId) {
  try {
    return (await api('box', '/folders', { method: 'POST', body: { name, parent: { id: parentId } } })).id;
  } catch (err) {
    if (err.status === 409 && conflictId(err)) return conflictId(err);
    throw err;
  }
}

export async function download(fileId) {
  const res = await api('box', `/files/${fileId}/content`, { raw: true, timeoutMs: 60_000 });
  return Buffer.from(await res.arrayBuffer());
}

// Upload a new file, or a new version if one with that name exists.
export async function upload(name, parentId, content, type = 'text/plain') {
  const send = (p, attributes) => {
    const form = new FormData();
    form.append('attributes', JSON.stringify(attributes)); // must come before the file
    form.append('file', new Blob([content], { type }), name);
    const path = connectorMode('box') === 'gateway' ? (process.env.BOX_UPLOAD_PATH || '') + p : p;
    return api('box', path, { method: 'POST', body: form, base: UPLOAD_BASE });
  };
  try {
    return (await send('/files/content', { name, parent: { id: parentId } })).entries[0];
  } catch (err) {
    if (err.status !== 409 || !conflictId(err)) throw err;
    return (await send(`/files/${conflictId(err)}/content`, { name })).entries[0];
  }
}

// Folder ids saved by `node scripts/box.mjs setup`.
export const boxFolders = () => runtime.get().box?.folders;

export async function setupFolders() {
  const root = await ensureFolder(FOLDERS.root, '0');
  const folders = { root };
  for (const [key, name] of Object.entries(FOLDERS)) {
    if (key !== 'root') folders[key] = await ensureFolder(name, root);
  }
  runtime.set({ box: { ...(runtime.get().box || {}), folders } });
  return folders;
}
