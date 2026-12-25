/** CheckInSheet — who is staying, how many, for how long, at what rate. */
import { useState } from 'react';
import { View } from 'react-native';
import type { StayRoom } from '@cafe-mgmt/api-types';
import { AppSheet } from '@/components/ui/AppSheet';
import { AppText } from '@/components/ui/Text';
import { AmountInput } from '@/components/ui/AmountInput';
import { Button } from '@/components/ui/Button';
import { Stepper } from '@/components/ui/Stepper';
import { useTheme } from '@/theme';
import { sheetField } from './sheetField';
import { toast } from '@/lib/toast';
import { errorText } from '@/lib/errorText';
import { useCheckIn } from '@/api/stays';
import { useConnectivity } from '@/stores/connectivity';

/** This phone's calendar date, `days` from now, as YYYY-MM-DD. */
export function localDay(days: number, from = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function CheckInSheet({
  room,
  title,
  onClose,
  onDone,
}: {
  room: StayRoom;
  title: string;
  onClose: () => void;
  onDone: (stayId: string) => void;
}) {
  const theme = useTheme();
  const offline = useConnectivity((s) => s.mode === 'offline');
  const checkIn = useCheckIn();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [guests, setGuests] = useState(1);
  // 0 = they don't know yet.
  const [nights, setNights] = useState(0);
  const [rate, setRate] = useState(room.rate_cents);

  async function submit() {
    try {
      const stay = await checkIn.mutateAsync({
        room_id: room.id,
        guest_name: name.trim(),
        guest_phone: phone.trim(),
        guests,
        rate_cents: rate,
        expected_checkout: nights > 0 ? localDay(nights) : '',
      });
      onDone(stay.id);
    } catch (e) {
      toast.error('Could not check in', errorText(e));
    }
  }

  const row = { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' } as const;
  return (
    <AppSheet
      open
      onClose={onClose}
      title={title}
      full
      footer={
        <View style={{ paddingHorizontal: theme.spacing[5], paddingTop: theme.spacing[2], gap: theme.spacing[2] }}>
          {offline ? (
            <AppText variant="muted" style={{ fontSize: theme.text.sm, textAlign: 'center' }}>
              You’re offline. Stays need a connection.
            </AppText>
          ) : null}
          <Button title="Check in" onPress={submit} loading={checkIn.isPending} disabled={!name.trim() || offline} />
        </View>
      }
    >
      <AppSheet.ScrollView
        contentContainerStyle={{ paddingHorizontal: theme.spacing[5], gap: theme.spacing[4], paddingBottom: theme.spacing[6] }}
      >
        <AppSheet.TextInput
          value={name}
          onChangeText={setName}
          placeholder="Guest name"
          placeholderTextColor={theme.colors.textFaint}
          accessibilityLabel="guest-name"
          maxLength={80}
          style={sheetField(theme)}
        />
        <AppSheet.TextInput
          value={phone}
          onChangeText={setPhone}
          placeholder="Phone (optional)"
          placeholderTextColor={theme.colors.textFaint}
          keyboardType="phone-pad"
          accessibilityLabel="guest-phone"
          maxLength={40}
          style={sheetField(theme)}
        />
        <View style={row}>
          <AppText>Guests</AppText>
          <Stepper value={guests} min={1} max={50} label="guests" onIncrement={() => setGuests(guests + 1)} onDecrement={() => setGuests(guests - 1)} />
        </View>
        <View style={row}>
          <AppText>Nights planned</AppText>
          <Stepper
            value={nights}
            max={60}
            label="nights planned"
            format={(n) => (n === 0 ? '?' : String(n))}
            onIncrement={() => setNights(nights + 1)}
            onDecrement={() => setNights(nights - 1)}
          />
        </View>
        <AmountInput label="Rate a night" valueCents={rate} onChangeCents={setRate} insideSheet testID="stay-rate" />
      </AppSheet.ScrollView>
    </AppSheet>
  );
}
