import { DarkTheme, Stack, ThemeProvider, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import VoiceBar from '../components/VoiceBar';
import { SafetyProvider } from '../lib/safety';
import { AppProvider, useApp } from '../lib/store';
import { C } from '../lib/theme';

const theme = { ...DarkTheme, colors: { ...DarkTheme.colors, background: C.bg, card: C.card, primary: C.y, text: C.fg, border: C.border } };
const header = (title) => ({
  title,
  headerShown: true,
  headerStyle: { backgroundColor: C.bg },
  headerTintColor: C.y,
  headerTitleStyle: { color: C.fg, fontWeight: '700' },
  headerShadowVisible: false,
  headerTransparent: false,
});

function Gate({ children }) {
  const { ready } = useApp();
  if (!ready) {
    return (
      <View style={{ flex: 1, backgroundColor: C.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={C.y} size="large" />
      </View>
    );
  }
  return children;
}

// The voice button sits under every signed-in screen; onboarding screens stay clean.
function Voice() {
  const { settings } = useApp();
  const path = usePathname();
  if (!settings.token || ['/', '/welcome', '/login'].includes(path)) return null;
  return <VoiceBar />;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider value={theme}>
        <AppProvider>
          <Gate>
          <SafetyProvider>
            <StatusBar style="light" />
            <View style={{ flex: 1, backgroundColor: C.bg }}>
            <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: C.bg }, animation: 'fade' }}>
              <Stack.Screen name="index" />
              <Stack.Screen name="welcome" />
              <Stack.Screen name="login" />
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="history" options={header('History')} />
              <Stack.Screen name="contacts" options={header('Emergency contacts')} />
              <Stack.Screen name="profile" options={header('Profile')} />
              <Stack.Screen name="diagnostics" options={header('Connection test')} />
              <Stack.Screen name="places" options={header('Navigate')} />
              <Stack.Screen name="guide" options={header('Navigation')} />
              <Stack.Screen name="medical" options={header('Medical ID')} />
              <Stack.Screen name="cameras" options={header('Cameras')} />
              <Stack.Screen name="people" options={header('Known people')} />
            </Stack>
            <Voice />
            </View>
          </SafetyProvider>
          </Gate>
        </AppProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
