// src/modules/ai-rep/ai-rep.reply-batch.ts (Phase 4 D3)
import type { FoundReply } from './ai-rep.replies';

/**
 * The replies to handle in one run (oldest first). The newest one decides, so the lead's own words must win: everything up
 * to the lead's newest own reply is handled first, and a later reply from another address waits for the next check (it is
 * newer than what was handled). Otherwise a colleague's away message could hide the lead's "yes, call me".
 */
export function nextReplyBatch(replies: FoundReply[]): FoundReply[] {
  const lastOwn = replies.map((r) => r.matchedBy).lastIndexOf('ADDRESS');
  return lastOwn < 0 ? replies : replies.slice(0, lastOwn + 1);
}
