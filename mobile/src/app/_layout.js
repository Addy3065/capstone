import { DarkTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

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

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider value={theme}>
        <AppProvider>
          <Gate>
          <SafetyProvider>
            <StatusBar style="light" />
            <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: C.bg }, animation: 'fade' }}>
              <Stack.Screen name="index" />
              <Stack.Screen name="welcome" />
              <Stack.Screen name="login" />
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="history" options={header('History')} />
              <Stack.Screen name="contacts" options={header('Emergency contacts')} />
              <Stack.Screen name="profile" options={header('Profile')} />
              <Stack.Screen name="diagnostics" options={header('Connection test')} />
              <Stack.Screen name="places" options={header('Saved places')} />
              <Stack.Screen name="guide" options={header('Walking guide')} />
              <Stack.Screen name="medical" options={header('Medical ID')} />
              <Stack.Screen name="cameras" options={header('Cameras')} />
              <Stack.Screen name="people" options={header('Known people')} />
            </Stack>
          </SafetyProvider>
          </Gate>
        </AppProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
