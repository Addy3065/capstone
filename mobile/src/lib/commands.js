const has = (t, ...words) => words.some((w) => t.includes(w));

export const HELP =
  'You can say: navigate to, followed by any place or a saved place. Walk, read text, money, what color, who is here, where am I, time, battery, S O S, and stop. To change page, say home page, vision, safety page, glasses, settings, or go back.';

// Spoken page names → routes ("home page", "open settings", "go to the safety page"). Only whole
// phrases match, so "take me to the history museum" still navigates and "safety page" is not "walk".
const PAGES = [
  ['home|main|main menu', '/home', 'Home'],
  ['settings?', '/settings', 'Settings'],
  ['safety', '/safety', 'Safety'],
  ['vision|camera', '/vision', 'Vision'],
  ['glasses|device', '/device', 'Glasses'],
  ['saved places|places', '/places', 'Saved places'],
  ['history', '/history', 'History'],
  ['emergency contacts|contacts', '/contacts', 'Emergency contacts'],
].map(([names, path, name]) => [new RegExp(`^\\s*(?:open |go to |show |switch to )?(?:the |my )?(?:${names})(?: page| screen| tab)?\\s*$`), path, name]);

export function parseCommand(raw) {
  const t = ` ${String(raw || '').toLowerCase().replace(/[^\w\s]/g, ' ')} `;
  if (!t.trim()) return null;
  if (has(t, ' sos ', ' s o s ', 'emergency', 'help me', 'call for help')) return { type: 'sos' };
  if (/^\s*(stop|cancel|quiet|be quiet|shut up|stop talking|stop scanning)\s*$/.test(t)) return { type: 'stop' };
  if (/^\s*(go )?back\s*$/.test(t)) return { type: 'back' };
  const page = PAGES.find(([re]) => re.test(t));
  if (page) return { type: 'page', path: page[1], name: page[2] };
  if (has(t, 'what can i say', 'commands', ' help ')) return { type: 'help' };
  // Navigation first: "take me to the colour shop" must not open the colour scanner.
  if (has(t, 'guide me', 'take me', 'navigate', 'go to', 'directions', 'route to', 'walk to')) {
    const m = t.match(/(?:guide me|take me|navigate|go|directions|route|walk)\s+(?:to\s+)?(?:the\s+|my\s+)?([\w\s]+?)\s*$/);
    return { type: 'guide', place: m?.[1]?.trim() };
  }
  if (has(t, 'money', 'note', 'rupee', 'currency', 'cash')) return { type: 'vision', task: 'money' };
  if (has(t, 'colour', 'color')) return { type: 'vision', task: 'color' };
  if (has(t, 'who is', "who's", 'whos', 'face', 'people around', 'who s')) return { type: 'vision', task: 'people' };
  if (has(t, 'read', 'text', 'sign', 'label', 'letter')) return { type: 'vision', task: 'ocr' };
  if (has(t, 'walk', 'obstacle', 'path', 'safe', 'go forward', 'move forward')) return { type: 'vision', task: 'walk' };
  if (has(t, 'where am i', 'location', 'where are we', 'address')) return { type: 'where' };
  if (has(t, 'time', 'date', 'day is it')) return { type: 'time' };
  if (has(t, 'battery')) return { type: 'battery' };
  if (has(t, 'medical')) return { type: 'medical' };
  if (has(t, 'describe', 'what is', "what's", 'around', 'in front', 'look', 'see')) return { type: 'vision', task: 'walk' };
  return { type: 'unknown', text: raw };
}
