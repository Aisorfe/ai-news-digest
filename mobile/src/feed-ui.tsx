import {
  Pressable,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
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

const paths = {
  ...iconPaths,
  edit: 'm14 6 4 4M4 20l5-1L20 8a2.8 2.8 0 0 0-4-4L5 15z',
};

type IconName = keyof typeof paths;

export function Icon({
  name,
  color = '#b3b3b3',
  size = 18,
  flipped = false,
  filled = false,
}: {
  name: IconName;
  color?: string;
  size?: number;
  flipped?: boolean;
  filled?: boolean;
}) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      style={flipped ? styles.flipped : undefined}
    >
      <Path
        d={paths[name]}
        fill={filled ? color : 'none'}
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
  size,
  style,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  active?: boolean;
  color?: string;
  disabled?: boolean;
  size?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      style={[styles.iconButton, style]}
      onPress={onPress}
      disabled={disabled}
    >
      <Icon
        name={icon}
        color={active ? '#22c55e' : color}
        filled={active}
        size={size}
      />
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
  flipped: { transform: [{ rotate: '180deg' }] },
});
