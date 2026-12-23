// A scheduled job's run that read text from outside (untrusted_input; lib/job-chats.mjs markJobChat guarded, delta audit DJOB-2): its transcript
// holds that text, so build never continues, forks, wakes, asks or summarizes it for anyone (lib/chat.mjs wake/message/fork/summarize,
// lib/askchat.mjs): a reply or an answer would hand the text to a chat with more tools. It can still be read, renamed, archived and deleted.
export const GUARDED_MSG = 'This chat is a scheduled job\'s run that read text from outside (untrusted_input), so it cannot be continued, forked, woken, asked about or summarized: that would hand the text to a chat with more tools. Read it here, and start a new chat for anything else.';
export function refuseGuarded(store, id) { if (store?.session(id)?.guarded) throw Object.assign(new Error(GUARDED_MSG), { status: 409 }); }
