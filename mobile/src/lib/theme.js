export const C = {
  bg: '#09090D',
  card: '#14141B',
  card2: '#1F1F29',
  border: '#2A2A36',
  fg: '#F5F5F7',
  mut: '#A1A1AD',
  y: '#FFD60A',
  red: '#FF453A',
  green: '#32D74B',
  blue: '#0A84FF',
  orange: '#FF9F0A',
};

export const R = 18;

export const severityColor = (s) => (s === 'critical' ? C.red : s === 'warning' ? C.orange : C.blue);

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
