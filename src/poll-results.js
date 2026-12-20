import { createHash } from 'node:crypto';

const kinds = new Set(['pollCreationMessage','pollCreationMessageV2','pollCreationMessageV3']);
const digest = value => createHash('sha256').update(value).digest('hex');

function optionNames(parent) {
  if (!kinds.has(parent.kind)) throw new Error('Message is not a supported poll');
  const names = parent.pollOptions;
  if (!Array.isArray(names) || names.length < 2 || !names.every(n => typeof n === 'string' && n.length) ||
      new Set(names).size !== names.length) return null;
  return names;
}
export function pollMetadata(kind, content) {
  return kinds.has(kind) ? {pollOptions:content?.options?.map(option => option.optionName)} : {};
}

// Consume only the decoded pollUpdates emitted by Baileys. Retain one observation
// per canonical voter, including withdrawals so older events cannot resurrect votes.
export function observePoll(parent, updates, canonical) {
  if (parent.deleted || !kinds.has(parent.kind) || !Array.isArray(updates)) return;
  const names = optionNames(parent);
  if (!names) return;
  const hashes = names.map(digest);
  const ballots = {...parent.pollBallots};
  for (const update of updates) {
    const key = update?.pollUpdateMessageKey;
    if (!key?.id || canonical(key.remoteJid) !== parent.chat) continue;
    const voter = key.fromMe ? 'self' : canonical(key.participant || (!parent.chat.endsWith('@g.us') && parent.chat));
    if (voter !== 'self' && !/^\d+@s\.whatsapp\.net$/.test(voter)) continue;
    const id = digest(voter), time = Number(update.senderTimestampMs);
    if (!Number.isSafeInteger(time) || time <= 0 || time < (ballots[id]?.time || 0)) continue;
    const selected = update.vote?.selectedOptions;
    if (!Array.isArray(selected)) continue;
    const indexes = selected.map(hash => hash instanceof Uint8Array ? hashes.indexOf(Buffer.from(hash).toString('hex')) : -1);
    let choices = indexes.includes(-1) ? null : [...new Set(indexes)].sort((a,b)=>a-b);
    if (time === ballots[id]?.time && JSON.stringify(choices) !== JSON.stringify(ballots[id].choices)) choices = null;
    ballots[id] = {time,choices};
  }
  return ballots;
}
export function localPollResults(parent) {
  const names = optionNames(parent);
  const ballots = Object.values(parent.pollBallots || {}).filter(b => Array.isArray(b.choices));
  if (!names || !ballots.length) return {coverage:'unavailable', options:(names || []).map(name => ({name,observedVotes:null}))};
  const counts = names.map(()=>0);
  for (const ballot of ballots) for (const index of ballot.choices) counts[index]++;
  return {coverage:'partial', options:names.map((name,i)=>({name,observedVotes:counts[i]}))};
}
