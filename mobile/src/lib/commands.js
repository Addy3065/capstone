const has = (t, ...words) => words.some((w) => t.includes(w));

export const HELP =
  'You can say: walk, read text, money, what color, who is here, where am I, guide me home, my places, time, battery, medical I D, help me or S O S, and stop.';

export function parseCommand(raw) {
  const t = ` ${String(raw || '').toLowerCase().replace(/[^\w\s]/g, ' ')} `;
  if (!t.trim()) return null;
  if (has(t, ' sos ', ' s o s ', 'emergency', 'help me', 'call for help')) return { type: 'sos' };
  if (/^\s*(stop|cancel|quiet|be quiet|shut up|stop talking|stop scanning)\s*$/.test(t)) return { type: 'stop' };
  if (has(t, 'what can i say', 'commands', ' help ')) return { type: 'help' };
  if (has(t, 'money', 'note', 'rupee', 'currency', 'cash')) return { type: 'vision', task: 'money' };
  if (has(t, 'colour', 'color')) return { type: 'vision', task: 'color' };
  if (has(t, 'who is', "who's", 'whos', 'face', 'people around', 'who s')) return { type: 'vision', task: 'people' };
  if (has(t, 'read', 'text', 'sign', 'label', 'letter')) return { type: 'vision', task: 'ocr' };
  if (has(t, 'walk', 'obstacle', 'path', 'safe', 'go forward', 'move forward')) return { type: 'vision', task: 'walk' };
  if (has(t, 'guide me', 'take me', 'navigate', 'go to', 'directions')) {
    const m = t.match(/(?:guide me|take me|navigate|go|directions)\s+(?:to\s+)?(?:the\s+|my\s+)?([\w\s]+?)\s*$/);
    return { type: 'guide', place: m?.[1]?.trim() };
  }
  if (has(t, 'places', 'saved')) return { type: 'places' };
  if (has(t, 'where am i', 'location', 'where are we', 'address')) return { type: 'where' };
  if (has(t, 'time', 'date', 'day is it')) return { type: 'time' };
  if (has(t, 'battery')) return { type: 'battery' };
  if (has(t, 'medical')) return { type: 'medical' };
  if (has(t, 'describe', 'what is', "what's", 'around', 'in front', 'look', 'see')) return { type: 'vision', task: 'walk' };
  return { type: 'unknown', text: raw };
}
