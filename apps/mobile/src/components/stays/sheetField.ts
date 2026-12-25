import type { Theme } from '@/theme';

/** The bordered text field used inside sheets. */
export const sheetField = (theme: Theme) => ({
  color: theme.colors.text,
  backgroundColor: theme.colors.surfaces[2],
  borderRadius: theme.radii.md,
  paddingHorizontal: theme.spacing[4],
  paddingVertical: theme.spacing[3],
  fontFamily: theme.fonts.body,
  borderWidth: 1,
  borderColor: theme.colors.border,
});
