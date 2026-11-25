import { Redirect, Tabs } from 'expo-router';
import { View } from 'react-native';

import MicButton from '../../components/MicButton';
import { Icon } from '../../components/ui';
import { useApp } from '../../lib/store';
import { C } from '../../lib/theme';

const tab = (title, icon) => ({
  title,
  tabBarIcon: ({ color, size }) => <Icon name={icon} color={color} size={size + 2} />,
  tabBarAccessibilityLabel: title,
});

export default function TabsLayout() {
  const { ready, settings } = useApp();
  if (ready && !settings.token) return <Redirect href="/login" />;
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: C.y,
          tabBarInactiveTintColor: C.mut,
          tabBarStyle: { backgroundColor: C.card, borderTopColor: C.border, height: 68, paddingTop: 6 },
          tabBarLabelStyle: { fontSize: 12, fontWeight: '700' },
        }}
      >
        <Tabs.Screen name="home" options={tab('Home', 'home-variant')} />
        <Tabs.Screen name="vision" options={tab('Vision', 'eye')} />
        <Tabs.Screen name="safety" options={tab('Safety', 'shield-alert')} />
        <Tabs.Screen name="device" options={tab('Glasses', 'glasses')} />
        <Tabs.Screen name="settings" options={tab('Settings', 'cog')} />
      </Tabs>
      <MicButton />
    </View>
  );
}
