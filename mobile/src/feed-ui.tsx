import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { iconPaths } from '../../client/src/icon-paths';
import { brandPath } from './brand-path';

export const fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
};

export const fontSizes = {
  caption: 13,
  label: 14,
  body: 16,
  section: 19,
  title: 26,
} as const;

type IconName = keyof typeof iconPaths;

export function Icon({
  name,
  color = '#b3b3b3',
  size = 18,
  flipped = false,
}: {
  name: IconName;
  color?: string;
  size?: number;
  flipped?: boolean;
}) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      style={flipped ? styles.flipped : undefined}
    >
      <Path
        d={iconPaths[name]}
        fill="none"
        stroke={color}
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function IconButton({
  icon,
  label,
  onPress,
  active,
  color,
  disabled,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  active?: boolean;
  color?: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      style={styles.iconButton}
      onPress={onPress}
      disabled={disabled}
    >
      <View style={[styles.iconSurface, active && styles.active]}>
        <Icon name={icon} color={active ? '#22c55e' : color} />
      </View>
    </Pressable>
  );
}

export function BrandIcon() {
  return (
    <Svg width={32} height={32} viewBox="0 0 512 512">
      <Path d={brandPath} fill="#22c55e" fillRule="evenodd" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  iconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconSurface: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 7,
  },
  active: { backgroundColor: '#273b2c' },
  flipped: { transform: [{ rotate: '180deg' }] },
});
