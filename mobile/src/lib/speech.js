import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { AccessibilityInfo } from 'react-native';

let opts = { rate: 1, language: 'en-US', enabled: true, haptics: true };
let screenReader = false;
let sosLock = false;

// While the SOS screen is up only SOS speech (force) is spoken; everything else stays quiet.
export const setSOSLock = (on) => {
  if (on && !sosLock) Speech.stop();
  sosLock = on;
};

AccessibilityInfo.isScreenReaderEnabled().then((on) => { screenReader = on; }).catch(() => {});
AccessibilityInfo.addEventListener?.('screenReaderChanged', (on) => { screenReader = on; });

export const isScreenReaderOn = () => screenReader;

export const configureSpeech = (next) => {
  opts = { ...opts, ...next };
};

// Content the user asked for (scan results, location, alerts): always spoken by our own voice so it
// is heard even when TalkBack is off, and can be read at the user's chosen rate.
export function say(text, { interrupt = true, force = false } = {}) {
  if (!text || ((!opts.enabled || sosLock) && !force)) return;
  if (interrupt) Speech.stop();
  Speech.speak(String(text), { rate: opts.rate, language: opts.language });
}

// Short interface feedback ("Home", "Cancelled"): goes through TalkBack when it is running, so the
// two voices never talk over each other; falls back to our own voice otherwise.
export function sayUI(text) {
  if (!text || sosLock) return;
  if (screenReader) AccessibilityInfo.announceForAccessibility(String(text));
  else say(text);
}

export const stopSpeaking = () => Speech.stop();

const run = (fn) => () => (opts.haptics ? fn().catch(() => {}) : undefined);

export const buzz = {
  tap: run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  medium: run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)),
  strong: run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy)),
  success: run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  warning: run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
  error: run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
