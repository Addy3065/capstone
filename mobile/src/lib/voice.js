let SR = null;
try {
  SR = require('expo-speech-recognition').ExpoSpeechRecognitionModule;
} catch {
  SR = null;
}

export function voiceAvailable() {
  try {
    return !!SR && SR.isRecognitionAvailable();
  } catch {
    return false;
  }
}

export async function listenOnce({ lang = 'en-US', timeout = 8000, onPartial } = {}) {
  if (!voiceAvailable()) throw new Error('Voice commands need the installed app (APK). They are not available in Expo Go.');
  const perm = await SR.requestPermissionsAsync();
  if (!perm.granted) throw new Error('Microphone permission is needed for voice commands.');
  return new Promise((resolve, reject) => {
    let best = '';
    let done = false;
    const subs = [];
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      subs.forEach((s) => s.remove());
      if (err && !best) reject(err);
      else resolve(best.trim());
    };
    subs.push(SR.addListener('result', (e) => {
      best = e.results?.[0]?.transcript || best;
      onPartial?.(best);
      if (e.isFinal) finish();
    }));
    subs.push(SR.addListener('error', (e) => finish(new Error(e.error === 'no-speech' ? "I didn't hear anything." : e.message || e.error))));
    subs.push(SR.addListener('end', () => finish()));
    const timer = setTimeout(() => {
      try {
        SR.stop();
      } catch {}
      setTimeout(() => finish(), 800);
    }, timeout);
    SR.start({ lang, interimResults: true, maxAlternatives: 1, continuous: false });
  });
}

export function stopListening() {
  try {
    SR?.abort();
  } catch {}
}
