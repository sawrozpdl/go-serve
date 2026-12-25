/**
 * RoomTile — an occupied room: its running food tab, or an invitation to start
 * one. RoomCard is the shell the Stays screen shares.
 */
import { memo, type ReactNode } from 'react';
import { View } from 'react-native';
import { BedDouble } from 'lucide-react-native';
import { deriveTabState, roomTitle, type Order, type Stay } from '@cafe-mgmt/api-types';
import { Card } from '@/components/ui/Card';
import { AppText, MonoText } from '@/components/ui/Text';
import { useTheme } from '@/theme';
import { formatNPR, timeAgo } from '@/lib/format';
import { TabStamp } from '../order/TabStamp';

export const RoomTile = memo(function RoomTile({
  stay,
  order,
  onPress,
  canCreate,
}: {
  stay: Stay;
  order?: Order;
  onPress: (s: Stay) => void;
  canCreate: boolean;
}) {
  const theme = useTheme();
  const state = order ? deriveTabState(order) : null;
  return (
    <RoomCard
      name={stay.room_name}
      active={!!order}
      onPress={order || canCreate ? () => onPress(stay) : undefined}
    >
      <AppText style={{ fontSize: theme.text.sm }} numberOfLines={1}>
        {stay.guest_name}
      </AppText>
      {order ? (
        <>
          <MonoText weight="bold" size="xl" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
            {formatNPR(order.live_subtotal_cents)}
          </MonoText>
          <AppText variant="faint" style={{ fontSize: theme.text.xs }}>
            {order.items_total} items · {timeAgo(order.opened_at)}
          </AppText>
          {state ? <TabStamp state={state} /> : null}
        </>
      ) : canCreate ? (
        <AppText variant="faint" style={{ fontSize: theme.text.sm }}>
          Tap to order
        </AppText>
      ) : null}
    </RoomCard>
  );
});

export function RoomCard({ name, active, onPress, children }: {
  name: string;
  active: boolean;
  onPress?: () => void;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Card
      level={2}
      elevated={active}
      onPress={onPress}
      accessibilityLabel={`room-${name}`}
      style={{
        minHeight: 120,
        justifyContent: 'space-between',
        gap: theme.spacing[2],
        ...(active ? { borderColor: theme.colors.stamp.brand.border } : null),
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing[2] }}>
        <BedDouble size={18} color={active ? theme.colors.primary : theme.colors.textMuted} />
        <MonoText weight="bold" size="lg" muted={!active} numberOfLines={1} style={{ flexShrink: 1 }}>
          {roomTitle(name)}
        </MonoText>
      </View>
      <View style={{ gap: theme.spacing[1] }}>{children}</View>
    </Card>
  );
}
