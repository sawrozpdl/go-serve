/**
 * StaySheet — one guest: what is on the room, the nights, part payments, and
 * checkout. Every figure is the server's. Room setup, editing a guest, undoing
 * a payment and the printed bill are on the web.
 */
import { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { formatQty, roomLabel, type StayDetail } from '@cafe-mgmt/api-types';
import { AppSheet } from '@/components/ui/AppSheet';
import { AppText, MonoText } from '@/components/ui/Text';
import { AmountInput } from '@/components/ui/AmountInput';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { ErrorState } from '@/components/ui/ErrorState';
import { Section } from '@/components/ui/Section';
import { Skeleton } from '@/components/ui/Skeleton';
import { Stepper } from '@/components/ui/Stepper';
import { useTheme } from '@/theme';
import { sheetField } from './sheetField';
import { formatNPR } from '@/lib/format';
import { toast } from '@/lib/toast';
import { errorText } from '@/lib/errorText';
import { useMe } from '@/api/auth';
import { useAddNights, useCheckOut, useStay, useStayPayment } from '@/api/stays';
import { useCurrentShift } from '@/api/shift';
import { can } from '@/auth/permissions';
import { useConnectivity } from '@/stores/connectivity';
import { clearDraft, startStayDraft } from '@/stores/draftCart';

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
const nightsWord = (n: number) => `${n} night${n === 1 ? '' : 's'}`;

export function StaySheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const theme = useTheme();
  const stay = useStay(id ?? undefined);
  const s = stay.data;
  // Remounting per guest is what keeps one guest's typed amount off the next.
  if (s && s.id === id) return <Loaded key={s.id} stay={s} onClose={onClose} />;
  return (
    <AppSheet open={!!id} onClose={onClose} title="Stay" full>
      <View style={{ paddingHorizontal: theme.spacing[5] }}>
        {stay.isError ? (
          <ErrorState detail={errorText(stay.error)} onRetry={() => void stay.refetch()} />
        ) : (
          <Skeleton height={120} radius={theme.radii.lg} />
        )}
      </View>
    </AppSheet>
  );
}

type Method = 'cash' | 'online' | 'bank' | 'credit';

function Loaded({ stay: s, onClose }: { stay: StayDetail; onClose: () => void }) {
  const theme = useTheme();
  const router = useRouter();
  const me = useMe();
  const offline = useConnectivity((c) => c.mode === 'offline');
  const manage = can(me.data, 'stay:manage');
  const canReadShift = can(me.data, 'shift:read');
  const shift = useCurrentShift({ enabled: canReadShift });
  const noShift = canReadShift && !shift.isPending && shift.data == null;

  const due = s.nights_so_far - s.nights_charged;
  // null = follow the nights still owed; a number is what the person chose.
  const [picked, setPicked] = useState<number | null>(null);
  const nights = picked ?? Math.max(1, due);
  const quote = useStay(s.rate_cents > 0 ? s.id : undefined, nights).data?.night_quote;
  const priced = quote?.nights === nights ? quote : null;

  const [taking, setTaking] = useState<'part' | 'checkout' | null>(null);
  const [method, setMethod] = useState<Method | null>(null);
  const [cents, setCents] = useState(0);
  const [ref, setRef] = useState('');
  const [phone, setPhone] = useState(s.guest_phone);

  const add = useAddNights();
  const pay = useStayPayment();
  const out = useCheckOut();

  const start = (what: 'part' | 'checkout') => {
    setTaking(what);
    setMethod(null);
    setCents(0);
    setRef('');
  };

  const onOrder = () => {
    onClose();
    if (s.open_order_id) {
      clearDraft();
      router.push({ pathname: '/floor/[orderId]', params: { orderId: s.open_order_id } });
    } else {
      startStayDraft(s.id, roomLabel(s));
      router.push({ pathname: '/floor/[orderId]/menu', params: { orderId: 'new' } });
    }
  };

  async function onAddNights() {
    try {
      await add.mutateAsync({ id: s.id, nights, already_charged: s.nights_charged });
      setPicked(null);
    } catch (e) {
      toast.error('Could not add the nights', errorText(e));
    }
  }

  const amount = taking === 'part' && cents > 0 ? cents : s.balance_cents;
  const reference_no = ref.trim() || undefined;

  async function onTake() {
    try {
      if (taking === 'part') {
        if (!method || method === 'credit') return;
        await pay.mutateAsync({ id: s.id, amount_cents: amount, payment_method: method, reference_no });
        toast.success('Payment recorded', formatNPR(amount));
        setTaking(null);
        return;
      }
      await out.mutateAsync({
        id: s.id,
        // The total on this screen. If the bill moved, the server refuses.
        expected_balance_cents: s.balance_cents,
        ...(method === 'credit'
          ? { leave_on_credit: true, guest_phone: phone }
          : method
            ? { payment_method: method, reference_no }
            : {}),
      });
      toast.success(`${s.guest_name} checked out`);
      onClose();
    } catch (e) {
      toast.error(taking === 'part' ? 'Could not record the payment' : 'Could not check out', errorText(e));
    }
  }

  const owes = s.balance_cents > 0;
  const busy = pay.isPending || out.isPending;
  const methods: [Method, string][] = [
    ['cash', 'Cash'],
    ['online', 'Online'],
    ['bank', 'Bank'],
    ...(taking === 'checkout' ? ([['credit', 'Pay later']] as [Method, string][]) : []),
  ];

  const footer = (
    <View style={{ paddingHorizontal: theme.spacing[5], paddingTop: theme.spacing[2], gap: theme.spacing[2] }}>
      {offline ? (
        <AppText variant="muted" style={{ fontSize: theme.text.sm, textAlign: 'center' }}>
          You’re offline. Stays need a connection.
        </AppText>
      ) : null}
      {taking ? (
        <>
          <Button
            title={
              taking === 'part'
                ? `Record ${formatNPR(amount)}`
                : !owes
                  ? 'Check out'
                  : method === 'credit'
                    ? 'Check out, pay later'
                    : `Take ${formatNPR(amount)} and check out`
            }
            onPress={onTake}
            loading={busy}
            disabled={
              offline ||
              (owes && !method) ||
              amount > s.balance_cents ||
              (taking === 'checkout' && !!s.open_order_id) ||
              (method === 'credit' && !phone.trim())
            }
          />
          <Button title="Back to bill" variant="secondary" onPress={() => setTaking(null)} disabled={busy} />
        </>
      ) : (
        <>
          {can(me.data, 'order:create') ? (
            <Button
              title={s.open_order_id ? 'Open order' : 'Order food'}
              variant="secondary"
              onPress={onOrder}
            />
          ) : null}
          {manage && owes ? (
            <Button title="Take a payment" variant="secondary" onPress={() => start('part')} disabled={offline} />
          ) : null}
          {manage ? <Button title="Check out" onPress={() => start('checkout')} disabled={offline} /> : null}
        </>
      )}
    </View>
  );

  return (
    <AppSheet open onClose={onClose} title={roomLabel(s)} full footer={footer}>
      <AppSheet.ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.spacing[5],
          paddingBottom: theme.spacing[6],
          gap: theme.spacing[5],
        }}
      >
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <AppText variant="muted">Balance</AppText>
          <MonoText size="2xl" weight="bold" testID="stay-balance">
            {formatNPR(s.balance_cents)}
          </MonoText>
        </View>

        {taking ? (
          <View style={{ gap: theme.spacing[3] }}>
            {taking === 'checkout' && due > 0 && s.rate_cents > 0 ? (
              <AppText style={{ color: theme.colors.stamp.warn.fg }}>
                {nightsWord(due)} not on the bill yet. Go back and add {due === 1 ? 'it' : 'them'} unless{' '}
                {due === 1 ? 'it is' : 'they are'} free.
              </AppText>
            ) : null}
            {taking === 'checkout' && s.open_order_id ? (
              <AppText style={{ color: theme.colors.stamp.warn.fg }}>
                There is still an open food order for this room. Settle it first.
              </AppText>
            ) : null}
            {taking === 'part' ? (
              <AmountInput
                valueCents={cents}
                onChangeCents={setCents}
                placeholderCents={s.balance_cents}
                insideSheet
                testID="stay-amount"
              />
            ) : null}
            {owes ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing[2] }}>
                {methods.map(([k, label]) => (
                  <Chip key={k} label={label} selected={method === k} onPress={() => setMethod(k)} />
                ))}
              </View>
            ) : null}
            {method === 'cash' && noShift ? (
              <AppText variant="muted" style={{ fontSize: theme.text.sm }}>
                No shift is open, so this cash won’t be in a drawer count. Open one first if you can.
              </AppText>
            ) : null}
            {method === 'online' || method === 'bank' ? (
              <AppSheet.TextInput
                value={ref}
                onChangeText={setRef}
                placeholder="Reference (optional)"
                placeholderTextColor={theme.colors.textFaint}
                accessibilityLabel="stay-reference"
                style={sheetField(theme)}
              />
            ) : null}
            {method === 'credit' ? (
              <>
                <AppSheet.TextInput
                  value={phone}
                  onChangeText={setPhone}
                  placeholder="Phone"
                  placeholderTextColor={theme.colors.textFaint}
                  keyboardType="phone-pad"
                  accessibilityLabel="stay-phone"
                  style={sheetField(theme)}
                />
                <AppText variant="muted" style={{ fontSize: theme.text.sm }}>
                  They move to Credit, where you collect it later. Start a foreign number with + and the country code.
                </AppText>
              </>
            ) : null}
          </View>
        ) : (
          <>
            {manage ? (
              <Section title="Nights">
                {s.rate_cents === 0 ? (
                  <AppText variant="muted">No nightly rate for this guest. Set one on the web.</AppText>
                ) : (
                  <View style={{ gap: theme.spacing[3] }}>
                    <AppText>
                      {due > 0 ? `${nightsWord(due)} not on the bill yet` : 'Nights are up to date'}
                      <AppText variant="muted">
                        {`  ${nightsWord(s.nights_charged)} added, ${formatNPR(s.rate_cents)} each`}
                      </AppText>
                    </AppText>
                    <Stepper
                      value={nights}
                      min={1}
                      max={60}
                      label="nights"
                      onIncrement={() => setPicked(nights + 1)}
                      onDecrement={() => setPicked(nights - 1)}
                    />
                    <Button
                      title={`Add ${nightsWord(nights)}${priced ? ` · ${formatNPR(priced.total_cents)}` : ''}`}
                      variant={due > 0 ? 'primary' : 'secondary'}
                      onPress={onAddNights}
                      disabled={!priced || offline}
                      loading={add.isPending}
                    />
                  </View>
                )}
              </Section>
            ) : null}

            <Section title="On the room">
              {s.bills.length === 0 ? <AppText variant="faint">Nothing on the bill yet.</AppText> : null}
              {s.bills.map((b) => (
                <Line
                  key={b.order_id}
                  title={b.lines.map((l) => `${formatQty(l.qty)}× ${l.name}`).join(', ') || 'Empty order'}
                  sub={`${shortDate(b.closed_at ?? b.opened_at)}${b.status === 'open' ? ' · still open' : ''}`}
                  cents={b.status === 'open' ? b.total_cents : b.room_cents}
                />
              ))}
            </Section>

            {s.payments.some((p) => !p.reversed_at) ? (
              <Section title="Paid">
                {s.payments
                  .filter((p) => !p.reversed_at)
                  .map((p) => (
                    <Line
                      key={p.id}
                      title={
                        p.kind === 'write_off'
                          ? 'Written off'
                          : p.payment_method === 'cash'
                            ? 'Cash'
                            : p.payment_method === 'bank'
                              ? 'Bank'
                              : 'Online'
                      }
                      sub={shortDate(p.recorded_at)}
                      cents={p.amount_cents}
                    />
                  ))}
              </Section>
            ) : null}
          </>
        )}
      </AppSheet.ScrollView>
    </AppSheet>
  );
}

function Line({ title, sub, cents }: { title: string; sub: string; cents: number }) {
  const theme = useTheme();
  return (
    <View
      style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing[3], paddingVertical: theme.spacing[1] }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText>{title}</AppText>
        <AppText variant="faint" style={{ fontSize: theme.text.xs }}>
          {sub}
        </AppText>
      </View>
      <MonoText style={{ flexShrink: 0 }}>{formatNPR(cents)}</MonoText>
    </View>
  );
}
