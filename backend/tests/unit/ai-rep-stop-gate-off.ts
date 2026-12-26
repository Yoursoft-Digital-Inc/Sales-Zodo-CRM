// For unit tests with a mocked database: the request-to-stop check (tested against a real one in
// tests/integration/ai-rep-p4-stops.db.test.ts) finds nothing.
export const stopGate = async () => ({ ok: true as const });
export const readForStop = async () => ({ result: { category: 'other', summary: 'read', answer: null, confident: true }, retryAt: null });
export const recordRead = async () => null;
export const blockAfterStop = async () => undefined;
export const holdUnread = async () => ({ ok: true as const });
export const readState = async () => ({ nextTryAt: null, decided: false });
export const markTold = async () => undefined;
export const decideUnreadable = async () => undefined;
export const notRead = () => false;
export const ownSentTexts = async () => [];
export const takeRead = () => true;
export const readUnread = async () => ({ stop: null, waiting: [], holding: [], left: 0, results: new Map() });
export const tellReplyWaiting = async () => undefined;
export const readChecks = async () => [];
export const modelUnavailable = () => false;
