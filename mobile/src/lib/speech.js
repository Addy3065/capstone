import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';

let opts = { rate: 1, language: 'en-US', enabled: true, haptics: true };

export const configureSpeech = (next) => {
  opts = { ...opts, ...next };
};

export function say(text, { interrupt = true, force = false } = {}) {
  if (!text || (!opts.enabled && !force)) return;
  if (interrupt) Speech.stop();
  Speech.speak(String(text), { rate: opts.rate, language: opts.language });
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
