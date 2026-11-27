// Neutral, high-contrast palette (Apple HIG dark): near-black surfaces, grey hairlines and a single
// accent (system yellow, the most legible accent for low-vision users on black). Red / green / orange
// are used only for meaning (danger, OK, warning), never decoration.
export const C = {
  bg: '#000000',
  card: '#1C1C1E',
  card2: '#2C2C2E',
  border: '#38383A',
  fg: '#FFFFFF',
  mut: '#C7C7CC', // 12:1 on black, readable for low vision
  y: '#FFD60A',
  red: '#FF453A',
  green: '#30D158',
  blue: '#D1D1D6', // kept for older screens; neutral on purpose (one-accent rule)
  orange: '#FF9F0A',
};

export const R = 14;

export const DEFAULT_SERVER = 'https://capstone.greygoose.baby';

export const severityColor = (s) => (s === 'critical' ? C.red : s === 'warning' ? C.orange : C.mut);

export const eventIcon = {
  fall: 'human-handsdown',
  sos: 'alarm-light',
  obstacle: 'alert-octagon',
  detection: 'eye',
  ocr: 'text-recognition',
  button: 'gesture-tap-button',
  battery: 'battery-alert',
  device: 'glasses',
  location: 'map-marker',
};
