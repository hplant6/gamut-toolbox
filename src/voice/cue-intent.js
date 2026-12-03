// cue-intent — spots "put this on my list" in something said to voice chat, so it goes to Cued
// (the Companion app's to-do list) instead of to Claude. Plain logic, no DOM.
//
//   parseCue("Remind me to call the vet tomorrow")         → { text: 'Call the vet tomorrow', category: 'personal' }
//   parseCue("Add sleep timer to my work list")             → { text: 'Sleep timer', category: 'work' }
//   parseCue("Put on my to-do list: try the new SDK")       → { text: 'Try the new SDK', category: null }
//   parseCue("Add a test for the parser")                   → null   (that's for Claude)
//
// Only the start of what was said counts, and only *my* list ("the to-do list" may well mean a
// TODO file in the project, so it goes to Claude). category: 'work' | 'personal' | null (caller's
// default). The speech recogniser hears "cue" as "queue" as often as not, so both are accepted.

const LEAD = /^(?:(?:hey|ok(?:ay)?|so|um+|uh+|alright|all right)[\s,]+)*(?:claude[\s,]+)?(?:(?:can|could|would|will) you[\s,]+)?(?:please[\s,]+)?/i;
const LIST = String.raw`(?:my|the cued|the cue|the queue)\s+(?:(work|personal)\s+)?(?:to[\s-]?do|todo|cued|cue|queue|reminders?)?\s*list`;
const PATTERNS = [
  // remind me to … / remind me that … / remind me about …
  { re: /^remind me (?:to|that|about)\s+(.+)$/i, cat: () => 'personal' },
  // add … to my (work|personal)? to-do list
  { re: new RegExp(String.raw`^(?:add|put|stick|cue|queue)\s+(.+?)\s+(?:to|on|onto|in)\s+${LIST}$`, 'i'), text: 1, cat: (m) => m[2] },
  // add to my to-do list: …
  { re: new RegExp(String.raw`^(?:add|put|stick)\s+(?:this\s+)?(?:to|on|onto|in)\s+${LIST}\s*[:,.-]?\s+(.+)$`, 'i'), text: 2, cat: (m) => m[1] },
  // cue up … for later / queue … for later
  { re: /^(?:cue|queue)(?: up)?\s+(.+?)\s+for later$/i, cat: () => null },
];

function tidy(t) {
  t = String(t || '').trim().replace(/^["“']+|["”']+$/g, '').replace(/[.!?,;:\s]+$/, '').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : '';
}

function parseCue(said) {
  const s = String(said || '').trim().replace(/\s+/g, ' ').replace(/[.!?]+$/, '').replace(LEAD, '');
  for (const p of PATTERNS) {
    const m = s.match(p.re);
    if (!m) continue;
    const text = tidy(m[p.text || 1]);
    if (!text || text.length < 2) return null;
    const c = (p.cat(m) || '').toLowerCase();
    return { text, category: c === 'work' || c === 'personal' ? c : null };
  }
  return null;
}

module.exports = { parseCue };
