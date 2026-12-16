import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const requestFile = (root, id) => join(root, id + '.request');
const decisionFile = (root, id) => join(root, id + '.decision');

async function getRequest(root, id) {
  if (!validId.test(id)) throw new Error('Invalid approval ID');
  const request = JSON.parse(await readFile(requestFile(root, id), 'utf8'));
  return request.expiresAt > Date.now() ? request : null;
}

export async function pendingApprovals(root) {
  let entries;
  try {
    entries = await readdir(root);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const pending = [];
  for (const entry of entries.filter(value => value.endsWith('.request'))) {
    try {
      const request = await getRequest(root, entry.slice(0, -8));
      if (request) pending.push(request);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return pending;
}

export async function decide(root, id, allowed) {
  if (!await getRequest(root, id)) throw new Error('This approval has expired');
  await writeFile(decisionFile(root, id), allowed ? 'allow' : 'deny', { flag: 'wx', mode: 0o600 });
}

export async function awaitDecision(root, approval, signal, timeoutMs = 105_000) {
  const { id } = approval;
  if (!validId.test(id)) throw new Error('Horizon returned an invalid approval ID');
  await mkdir(root, { recursive: true, mode: 0o700 });
  // On Unix the approval channel must be writable only by the service account.
  if (process.platform !== 'win32' && ((await stat(root)).mode & 0o077)) {
    throw new Error('The approval directory must have mode 0700');
  }
  const request = requestFile(root, id);
  const decision = decisionFile(root, id);
  const expiresAt = Date.now() + timeoutMs;
  await writeFile(request, JSON.stringify({ ...approval, expiresAt }), { flag: 'wx', mode: 0o600 });
  try {
    while (Date.now() < expiresAt && !signal.aborted) {
      try {
        return await readFile(decision, 'utf8') === 'allow';
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await delay(250, undefined, { signal });
    }
    return false;
  } finally {
    await Promise.all([rm(request, { force: true }), rm(decision, { force: true })]);
  }
}
