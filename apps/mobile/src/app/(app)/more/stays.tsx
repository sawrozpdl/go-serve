/**
 * Stays — the rooms and who is in them. A free room checks a guest in; an
 * occupied one opens their bill. Only for cafés with Stays switched on.
 */
import { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Redirect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BedDouble } from 'lucide-react-native';
import { roomTitle, stayDue, type StayRoom } from '@cafe-mgmt/api-types';
import { AppText, MonoText } from '@/components/ui/Text';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Grid } from '@/components/ui/Grid';
import { Skeleton } from '@/components/ui/Skeleton';
import { StackHeader } from '@/components/ui/StackHeader';
import { Stamp } from '@/components/ui/Stamp';
import { CheckInSheet, localDay } from '@/components/stays/CheckInSheet';
import { RoomCard } from '@/components/stays/RoomTile';
import { StaySheet } from '@/components/stays/StaySheet';
import { useTheme } from '@/theme';
import { useLayout } from '@/lib/layout';
import { formatNPR } from '@/lib/format';
import { errorText } from '@/lib/errorText';
import { useMe } from '@/api/auth';
import { useStayRooms, useStays } from '@/api/stays';
import { can, hasFeature } from '@/auth/permissions';

export default function Stays() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const cols = useLayout().columns(170, 2, 6);
  const me = useMe();
  const rooms = useStayRooms();
  const stays = useStays();
  const [openId, setOpenId] = useState<string | null>(null);
  const [checkIn, setCheckIn] = useState<StayRoom | null>(null);

  if (me.data && !(can(me.data, 'stay:read') && hasFeature(me.data, 'stays'))) return <Redirect href="/more" />;

  const manage = can(me.data, 'stay:manage');
  const byRoom = new Map((stays.data ?? []).map((s) => [s.room_id, s]));
  const today = localDay(0);
  const failed = (rooms.isError && !rooms.data) || (stays.isError && !stays.data);
  const refresh = () => {
    void rooms.refetch();
    void stays.refetch();
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <StackHeader title="Stays" />
      <ScrollView
        contentContainerStyle={{
          padding: theme.spacing[5],
          paddingBottom: insets.bottom + theme.spacing[10],
          gap: theme.spacing[5],
        }}
        refreshControl={
          <RefreshControl
            refreshing={rooms.isRefetching || stays.isRefetching}
            onRefresh={refresh}
            tintColor={theme.colors.primary}
          />
        }
      >
        {failed ? (
          <ErrorState detail={errorText(rooms.error ?? stays.error)} onRetry={refresh} />
        ) : !rooms.data || !stays.data ? (
          <Skeleton height={120} radius={theme.radii.lg} />
        ) : rooms.data.length === 0 ? (
          <EmptyState
            icon={<BedDouble size={28} color={theme.colors.textMuted} />}
            title="No rooms yet"
            hint="Add your rooms and their rates on the web, under Stays."
          />
        ) : (
          <Grid columns={cols} testID="stay-rooms">
            {rooms.data.map((r) => {
              const s = byRoom.get(r.id);
              const due = s && stayDue(s, today);
              return (
                <RoomCard
                  key={r.id}
                  name={r.name}
                  active={!!s}
                  onPress={s ? () => setOpenId(s.id) : manage ? () => setCheckIn(r) : undefined}
                >
                  {s ? (
                    <>
                      <AppText style={{ fontSize: theme.text.sm }} numberOfLines={1}>
                        {s.guest_name}
                      </AppText>
                      <MonoText weight="bold" size="xl" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                        {formatNPR(s.balance_cents)}
                      </MonoText>
                      {due ? (
                        <Stamp
                          label={due === 'late' ? 'Past checkout' : 'Leaving today'}
                          tone={due === 'late' ? 'warn' : 'info'}
                          size="sm"
                        />
                      ) : null}
                    </>
                  ) : (
                    <AppText variant="faint" style={{ fontSize: theme.text.sm }} numberOfLines={2}>
                      {manage ? 'Tap to check in' : 'Free'}
                      {r.rate_cents > 0 ? ` · ${formatNPR(r.rate_cents)}` : ''}
                    </AppText>
                  )}
                </RoomCard>
              );
            })}
          </Grid>
        )}
        <AppText variant="faint" style={{ fontSize: theme.text.sm }}>
          Hosting foreign guests? You still need to register them in the government’s FNMIS system yourself.
          GoServe does not report guests to anyone.
        </AppText>
      </ScrollView>
      {checkIn ? (
        <CheckInSheet
          key={checkIn.id}
          room={checkIn}
          title={`Check in to ${roomTitle(checkIn.name)}`}
          onClose={() => setCheckIn(null)}
          onDone={(id) => {
            setCheckIn(null);
            setOpenId(id);
          }}
        />
      ) : null}
      <StaySheet id={openId} onClose={() => setOpenId(null)} />
    </View>
  );
}
