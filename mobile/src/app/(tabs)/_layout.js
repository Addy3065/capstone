import { Redirect, Tabs, usePathname, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, TopInsetContext } from '../../components/ui';
import { buzz } from '../../lib/speech';
import { useApp } from '../../lib/store';
import { C } from '../../lib/theme';

const PAGES = [
  ['home', 'Home', 'home-variant'],
  ['vision', 'Vision', 'eye'],
  ['safety', 'Safety', 'shield-alert'],
  ['device', 'Glasses', 'glasses'],
  ['settings', 'Settings', 'cog'],
];

// Navigation bar on top; the bottom of the screen belongs to the voice button.
function TopNav() {
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const router = useRouter();
  return (
    <View style={[st.nav, { paddingTop: insets.top + 4 }]} accessibilityRole="tablist">
      {PAGES.map(([name, label, icon]) => {
        const on = path === `/${name}`;
        return (
          <Pressable
            key={name}
            style={({ pressed }) => [st.item, pressed && { opacity: 0.6 }]}
            onPress={() => { buzz.tap(); router.navigate(`/${name}`); }}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={label}
          >
            <Icon name={icon} size={26} color={on ? C.y : C.mut} />
            <Text style={[st.label, { color: on ? C.y : C.mut }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export default function TabsLayout() {
  const { ready, settings } = useApp();
  if (ready && !settings.token) return <Redirect href="/login" />;
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <TopNav />
      <TopInsetContext.Provider value>
        <Tabs tabBar={() => null} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: C.bg } }}>
          {PAGES.map(([name, title]) => <Tabs.Screen key={name} name={name} options={{ title }} />)}
        </Tabs>
      </TopInsetContext.Provider>
    </View>
  );
}

const st = StyleSheet.create({
  nav: { flexDirection: 'row', backgroundColor: C.bg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border, paddingHorizontal: 4 },
  item: { flex: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center', gap: 2, paddingBottom: 6 },
  label: { fontSize: 12, fontWeight: '600' },
});
