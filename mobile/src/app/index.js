import { Redirect } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';

import { useApp } from '../lib/store';
import { C } from '../lib/theme';

export default function Index() {
  const { ready, settings } = useApp();
  if (!ready) {
    return (
      <View style={{ flex: 1, backgroundColor: C.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={C.y} size="large" />
      </View>
    );
  }
  if (!settings.onboarded) return <Redirect href="/welcome" />;
  return <Redirect href={settings.token ? '/home' : '/login'} />;
}
