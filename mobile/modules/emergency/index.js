// Android-only native helpers for SOS: send SMS and place a call without the user touching anything.
// Missing (web, Expo Go) -> null, and callers fall back to the SMS composer / dialer.
import { requireOptionalNativeModule } from 'expo';

export default requireOptionalNativeModule('Emergency');
