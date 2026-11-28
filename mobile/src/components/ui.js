import { MaterialCommunityIcons } from '@expo/vector-icons';
import { createContext, useContext, useEffect, useState } from 'react';
import {
  ActivityIndicator, Animated, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { buzz } from '../lib/speech';
import { C, R } from '../lib/theme';

export const Icon = MaterialCommunityIcons;

// True under a bar that already covers the top safe area (the main pages' top navigation).
export const TopInsetContext = createContext(false);

export function Screen({ children, scroll = true, title, subtitle, right, refreshControl, padTop = true }) {
  const insets = useSafeAreaInsets();
  const insetHandled = useContext(TopInsetContext);
  const header = title ? (
    <View style={st.header}>
      <View style={{ flex: 1 }}>
        <Text style={st.title} accessibilityRole="header">{title}</Text>
        {subtitle ? <Text style={st.subtitle}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  ) : null;
  const top = padTop && !insetHandled ? insets.top + 10 : 16;
  if (!scroll) {
    return (
      <View style={[st.screen, { paddingTop: top, paddingHorizontal: 16 }]}>
        {header}
        {children}
      </View>
    );
  }
  return (
    <ScrollView
      style={st.screen}
      contentContainerStyle={{ paddingTop: top, paddingBottom: 32, paddingHorizontal: 16, gap: 14 }}
      refreshControl={refreshControl}
      keyboardShouldPersistTaps="handled"
    >
      {header}
      {children}
    </ScrollView>
  );
}

export function Card({ children, style, title, icon, right, color = C.y }) {
  return (
    <View style={[st.card, style]}>
      {title ? (
        <View style={st.cardHead}>
          {icon ? (
            <View style={[st.iconBubble, { backgroundColor: `${color}22` }]}>
              <Icon name={icon} size={18} color={color} />
            </View>
          ) : null}
          <Text style={st.cardTitle} accessibilityRole="header">{title}</Text>
          <View style={{ flex: 1 }} />
          {right}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export function SectionTitle({ children, right }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 6 }}>
      <Text style={st.section} accessibilityRole="header">{children}</Text>
      <View style={{ flex: 1 }} />
      {right}
    </View>
  );
}

export function Button({ label, onPress, icon, color = C.y, textColor = '#000', variant = 'solid', loading, disabled, style, big, hint, onLongPress }) {
  const outline = variant === 'outline';
  const ghost = variant === 'ghost';
  const fg = outline || ghost ? color : textColor;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!(disabled || loading), busy: !!loading }}
      disabled={disabled || loading}
      onPress={() => {
        buzz.tap();
        onPress?.();
      }}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        st.btn,
        big && st.btnBig,
        outline && { borderWidth: 2, borderColor: color, backgroundColor: 'transparent' },
        ghost && { backgroundColor: `${color}1A` },
        !outline && !ghost && { backgroundColor: color },
        pressed && { opacity: 0.75, transform: [{ scale: 0.98 }] },
        disabled && { opacity: 0.45 },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <>
          {icon ? <Icon name={icon} size={big ? 28 : 21} color={fg} /> : null}
          <Text style={[st.btnText, big && { fontSize: 20 }, { color: fg }]} numberOfLines={1}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

export function Tile({ label, sub, icon, color = C.y, onPress, onLongPress, style, wide }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={sub ? `${label}. ${sub}` : label}
      onPress={() => {
        buzz.tap();
        onPress?.();
      }}
      onLongPress={onLongPress}
      style={({ pressed }) => [st.tile, wide && st.tileWide, pressed && { opacity: 0.8, transform: [{ scale: 0.97 }] }, style]}
    >
      <View style={[st.tileIcon, { backgroundColor: `${color}22` }]}>
        <Icon name={icon} size={30} color={color} />
      </View>
      <View style={wide ? { flex: 1 } : null}>
        <Text style={[st.tileLabel, wide && { textAlign: 'left' }]}>{label}</Text>
        {sub ? <Text style={[st.tileSub, wide && { textAlign: 'left' }]} numberOfLines={2}>{sub}</Text> : null}
      </View>
      {wide ? <Icon name="chevron-right" size={24} color={C.mut} /> : null}
    </Pressable>
  );
}

// Full-width action for the main screens: one big target per line (min 88 pt high), title + one-line
// description, read by TalkBack as a single button with a hint.
export function BigAction({ label, sub, icon, onPress, onLongPress, primary, danger, hint, busy }) {
  const bg = danger ? C.red : primary ? C.y : C.card;
  const fg = danger ? '#fff' : primary ? '#000' : C.fg;
  const fg2 = danger ? '#fff' : primary ? '#1C1C1E' : C.mut;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={sub ? `${label}. ${sub}` : label}
      accessibilityHint={hint}
      accessibilityState={{ busy: !!busy }}
      onPress={() => {
        buzz.medium();
        onPress?.();
      }}
      onLongPress={onLongPress}
      delayLongPress={800}
      style={({ pressed }) => [st.big, { backgroundColor: bg }, !primary && !danger && st.bigOutline, pressed && { opacity: 0.8 }]}
    >
      <Icon name={icon} size={36} color={primary || danger ? fg : C.y} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[st.bigLabel, { color: fg }]}>{label}</Text>
        {sub ? <Text style={[st.bigSub, { color: fg2 }]}>{sub}</Text> : null}
      </View>
      {busy ? <ActivityIndicator color={fg} /> : null}
    </Pressable>
  );
}

export function Chips({ options, value, onChange, scroll }) {
  const items = options.map((o) => {
    const active = o.value === value;
    return (
      <Pressable
        key={String(o.value)}
        accessibilityRole="radio"
        accessibilityState={{ selected: active }}
        accessibilityLabel={o.label}
        onPress={() => {
          buzz.tap();
          onChange(o.value);
        }}
        style={[st.chip, active && { backgroundColor: C.y, borderColor: C.y }]}
      >
        {o.icon ? <Icon name={o.icon} size={18} color={active ? '#000' : C.fg} /> : null}
        <Text style={[st.chipText, active && { color: '#000' }]}>{o.label}</Text>
      </Pressable>
    );
  });
  if (scroll) {
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingRight: 8 }}>
        {items}
      </ScrollView>
    );
  }
  return <View style={st.chips}>{items}</View>;
}

export function Row({ label, value, sub, icon, right, color = C.mut, onPress }) {
  const body = (
    <>
      {icon ? <Icon name={icon} size={22} color={color} /> : null}
      <View style={{ flex: 1 }}>
        <Text style={st.rowLabel} numberOfLines={3}>{label}</Text>
        {sub ? <Text style={st.rowSub}>{sub}</Text> : null}
      </View>
      {value !== undefined && value !== null ? <Text style={st.rowValue}>{value}</Text> : null}
      {right}
    </>
  );
  if (onPress) {
    return (
      <Pressable style={({ pressed }) => [st.row, pressed && { opacity: 0.6 }]} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label} ${value ?? ''}`}>
        {body}
      </Pressable>
    );
  }
  return (
    <View style={st.row} accessible accessibilityLabel={`${label} ${value ?? ''} ${sub ?? ''}`}>
      {body}
    </View>
  );
}

export function Toggle({ label, sub, value, onChange, icon }) {
  return (
    <Row
      label={label}
      sub={sub}
      icon={icon}
      right={
        <Switch
          value={!!value}
          onValueChange={(v) => {
            buzz.tap();
            onChange(v);
          }}
          trackColor={{ true: C.y, false: C.border }}
          thumbColor={value ? '#000' : C.mut}
          accessibilityLabel={label}
        />
      }
    />
  );
}

export function Field({ label, style, ...props }) {
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text style={st.fieldLabel}>{label}</Text> : null}
      <TextInput placeholderTextColor={C.mut} style={[st.input, style]} accessibilityLabel={label} {...props} />
    </View>
  );
}

export function Pill({ text, color = C.y, icon, solid }) {
  return (
    <View style={[st.pill, { borderColor: color, backgroundColor: solid ? color : `${color}1A` }]}>
      {icon ? <Icon name={icon} size={14} color={solid ? '#000' : color} /> : null}
      <Text style={[st.pillText, { color: solid ? '#000' : color }]}>{text}</Text>
    </View>
  );
}

export const Badge = Pill;

export function Banner({ icon = 'alert-circle', color = C.red, title, text, action, onAction }) {
  return (
    <View style={[st.banner, { borderColor: color, backgroundColor: `${color}1F` }]} accessible accessibilityRole="alert" accessibilityLabel={`${title}. ${text || ''}`}>
      <Icon name={icon} size={26} color={color} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: C.fg, fontSize: 16, fontWeight: '800' }}>{title}</Text>
        {text ? <Text style={{ color: C.mut, fontSize: 14 }}>{text}</Text> : null}
      </View>
      {action ? (
        <Pressable onPress={onAction} style={[st.bannerBtn, { backgroundColor: color }]} accessibilityRole="button" accessibilityLabel={action}>
          <Text style={{ color: '#000', fontWeight: '800' }}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function Dot({ on, warn }) {
  return <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: warn ? C.orange : on ? C.green : C.red }} />;
}

export function Empty({ text, icon = 'information-outline' }) {
  return (
    <View style={{ alignItems: 'center', padding: 22, gap: 8 }}>
      <Icon name={icon} size={36} color={C.mut} />
      <Text style={{ color: C.mut, textAlign: 'center', fontSize: 15 }}>{text}</Text>
    </View>
  );
}

export function Meter({ value, max = 100, color = C.y }) {
  const pct = Math.max(0, Math.min(1, (value ?? 0) / max));
  return (
    <View style={st.meter}>
      <View style={{ width: `${pct * 100}%`, height: '100%', backgroundColor: color, borderRadius: 6 }} />
    </View>
  );
}

export const ProgressBar = ({ value, color }) => <Meter value={value} max={1} color={color} />;

export function Pulse({ children, active = true, color = C.red, size = 200 }) {
  const [anim] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!active) return undefined;
    const loop = Animated.loop(Animated.timing(anim, { toValue: 1, duration: 1800, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [active, anim]);
  const ring = {
    position: 'absolute',
    width: size,
    height: size,
    borderRadius: size / 2,
    backgroundColor: color,
    opacity: anim.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0] }),
    transform: [{ scale: anim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.45] }) }],
  };
  return (
    <View style={{ alignItems: 'center', justifyContent: 'center', height: size * 1.5 }}>
      {active ? <Animated.View style={ring} /> : null}
      {children}
    </View>
  );
}

export const T = StyleSheet.create({
  h2: { color: C.fg, fontSize: 18, fontWeight: '700' },
  body: { color: C.fg, fontSize: 16, lineHeight: 23 },
  mut: { color: C.mut, fontSize: 14, lineHeight: 20 },
  big: { color: C.fg, fontSize: 34, fontWeight: '800' },
});

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 2 },
  title: { color: C.fg, fontSize: 34, fontWeight: '700', letterSpacing: -0.6 },
  subtitle: { color: C.mut, fontSize: 17, marginTop: 2 },
  section: { color: C.fg, fontSize: 20, fontWeight: '700', letterSpacing: -0.2 },
  card: { backgroundColor: C.card, borderRadius: R, padding: 16, gap: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: C.border },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconBubble: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  cardTitle: { color: C.fg, fontSize: 17, fontWeight: '700' },
  btn: { minHeight: 54, borderRadius: 14, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  btnBig: { minHeight: 70, borderRadius: 18 },
  btnText: { fontSize: 17, fontWeight: '700', flexShrink: 1 },
  tile: { flex: 1, minHeight: 132, backgroundColor: C.card, borderRadius: R, borderWidth: 1, borderColor: C.border, padding: 14, justifyContent: 'center', alignItems: 'center', gap: 10 },
  tileWide: { flexDirection: 'row', minHeight: 84, justifyContent: 'flex-start', gap: 14 },
  tileIcon: { width: 56, height: 56, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  tileLabel: { color: C.fg, fontSize: 17, fontWeight: '800', textAlign: 'center' },
  tileSub: { color: C.mut, fontSize: 13, textAlign: 'center', marginTop: 2 },
  big: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 88, borderRadius: R, paddingHorizontal: 20, paddingVertical: 16 },
  bigOutline: { borderWidth: StyleSheet.hairlineWidth, borderColor: C.border },
  bigLabel: { fontSize: 22, fontWeight: '700', letterSpacing: -0.3 },
  bigSub: { fontSize: 16, fontWeight: '400' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, minHeight: 44, borderRadius: 22, borderWidth: 1, borderColor: C.border, backgroundColor: C.card2 },
  chipText: { color: C.fg, fontSize: 15, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  rowLabel: { color: C.fg, fontSize: 17, fontWeight: '500' },
  rowSub: { color: C.mut, fontSize: 13, marginTop: 2 },
  rowValue: { color: C.fg, fontSize: 16, fontWeight: '700' },
  fieldLabel: { color: C.mut, fontSize: 14, fontWeight: '600' },
  input: { backgroundColor: C.card2, color: C.fg, borderRadius: 12, paddingHorizontal: 14, minHeight: 52, fontSize: 17, borderWidth: 1, borderColor: C.border },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5 },
  pillText: { fontSize: 12, fontWeight: '800', letterSpacing: 0.4 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: R, padding: 14 },
  bannerBtn: { borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 },
  meter: { height: 10, backgroundColor: C.card2, borderRadius: 6, overflow: 'hidden' },
});
