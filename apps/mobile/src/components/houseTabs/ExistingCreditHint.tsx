/**
 * ExistingCreditHint — "Already on your books?" under the new-credit form:
 * existing accounts that look like the one being typed (web: components/
 * ExistingCreditHint.tsx; matching lives in @cafe-mgmt/validation findSimilar).
 *
 * Staff were opening a second "Ram" because nothing said the first existed, and
 * the debt split across two ledgers. This only suggests — two customers can
 * share a name, so it never blocks Create.
 *
 * `mode` says what a tap does, so the row can say it too:
 *   - 'open'   (More → Credit): opens the existing account's ledger.
 *   - 'charge' (mid-settle): charges this bill to it, exactly like tapping the
 *              account in the picker. Archived accounts can't take a charge, so
 *              they are not offered here.
 */
import { useMemo } from 'react';
import { View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { findSimilar, splitHighlight } from '@cafe-mgmt/validation';
import type { HouseTab } from '@cafe-mgmt/api-types';
import { AppText, MonoText } from '@/components/ui/Text';
import { Card } from '@/components/ui/Card';
import { useTheme } from '@/theme';
import { formatNPR } from '@/lib/format';

export function ExistingCreditHint({
  tabs,
  name,
  phone,
  mode,
  onPick,
}: {
  tabs: readonly HouseTab[];
  name: string;
  phone: string;
  mode: 'open' | 'charge';
  onPick: (tab: HouseTab) => void;
}) {
  const theme = useTheme();
  const matches = useMemo(() => {
    const pool = mode === 'charge' ? tabs.filter((t) => t.is_active) : tabs;
    // Three rows, not web's five: on a phone the sheet also has to leave room
    // for the keyboard and the Create button.
    return findSimilar({ name, phone }, pool, { name: (t) => t.name, phone: (t) => t.contact_phone }, 3);
  }, [name, phone, tabs, mode]);

  if (matches.length === 0) return null;

  return (
    <View
      accessibilityLiveRegion="polite"
      testID="existing-credit-hint"
      style={{
        borderWidth: 1,
        borderColor: theme.colors.stamp.brand.fg,
        borderRadius: theme.radii.md,
        padding: theme.spacing[3],
        gap: theme.spacing[2],
      }}
    >
      <AppText style={{ fontFamily: theme.fonts.bodySemi, fontSize: theme.text.sm, color: theme.colors.stamp.brand.fg }}>
        Already on your books?
      </AppText>
      {matches.map(({ item: t, reason, highlight }) => {
        const [before, hit, after] = splitHighlight(t.name, highlight);
        const owed = t.balance_cents > 0 ? `${formatNPR(t.balance_cents)} owed` : 'nothing owed';
        return (
          <Card
            key={t.id}
            level={3}
            onPress={() => onPick(t)}
            accessibilityLabel={`existing-credit-${t.id}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing[3] }}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <AppText numberOfLines={1} style={{ fontFamily: theme.fonts.bodyMedium }}>
                {mode === 'charge' ? 'Charge to ' : ''}
                {before}
                {hit ? <AppText style={{ fontFamily: theme.fonts.bodySemi, textDecorationLine: 'underline' }}>{hit}</AppText> : null}
                {after}
              </AppText>
              <MonoText size="2xs" muted numberOfLines={1}>
                {[
                  reason === 'phone' ? 'SAME PHONE' : null,
                  t.is_active ? null : 'ARCHIVED',
                  t.contact_phone || null,
                  owed,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </MonoText>
            </View>
            <ChevronRight size={16} color={theme.colors.textFaint} />
          </Card>
        );
      })}
    </View>
  );
}
