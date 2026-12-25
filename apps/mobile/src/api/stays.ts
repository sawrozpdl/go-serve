/** Stays (0110): rooms, guests, and the one bill a guest pays at checkout. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PaymentMethod, Stay, StayDetail, StayInput, StayRoom } from '@cafe-mgmt/api-types';
import { can, hasFeature } from '@/auth/permissions';
import { useMe } from './auth';
import { api } from './client';
import { qk } from './queryKeys';
import { useTenantStore } from '../stores/tenant';

const useSlug = () => useTenantStore((s) => s.active?.slug);

/** Only a café with rooms, and a member who may see them, ever asks. */
export function useHasStays(): boolean {
  const me = useMe();
  return hasFeature(me.data, 'stays') && can(me.data, 'stay:read');
}

export function useStayRooms() {
  const slug = useSlug();
  const on = useHasStays();
  return useQuery({
    queryKey: [...qk.stays(slug ?? ''), 'rooms'],
    queryFn: () => api.get<{ rooms: StayRoom[] }>('/v1/stays/rooms', { tenantSlug: slug }).then((r) => r.rooms),
    enabled: !!slug && on,
  });
}

/** Guests who are here now. */
export function useStays(enabled = true) {
  const slug = useSlug();
  const on = useHasStays();
  return useQuery({
    queryKey: [...qk.stays(slug ?? ''), 'active'],
    queryFn: () => api.get<{ stays: Stay[] }>('/v1/stays', { tenantSlug: slug }).then((r) => r.stays),
    enabled: !!slug && on && enabled,
  });
}

/** One guest's bill. `nights` prices adding that many. */
export function useStay(id: string | undefined, nights = 0) {
  const slug = useSlug();
  return useQuery({
    queryKey: [...qk.stay(slug ?? '', id ?? ''), nights],
    queryFn: () =>
      api.get<StayDetail>(`/v1/stays/${id}${nights ? `?nights=${nights}` : ''}`, { tenantSlug: slug }),
    enabled: !!slug && !!id,
    placeholderData: (prev) => (prev?.id === id ? prev : undefined),
  });
}

function useStayMutation<V>(build: (v: V) => { path: string; body: unknown }) {
  const slug = useSlug();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) => {
      const { path, body } = build(v);
      return api.post<StayDetail>(`/v1/stays${path}`, body, { tenantSlug: slug });
    },
    // On a refusal too: "the bill changed" needs the new bill on screen.
    onSettled: () => {
      for (const key of ['stays', 'stay', 'orders', 'order-history', 'house-tabs', 'house-tab', 'current-shift',
        'cafe-balance', 'reports-dashboard']) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
  });
}

export const useCheckIn = () => useStayMutation<StayInput>((body) => ({ path: '', body }));

export const useAddNights = () =>
  useStayMutation<{ id: string; nights: number; already_charged: number }>(({ id, ...body }) => ({
    path: `/${id}/nights`,
    body,
  }));

export const useStayPayment = () =>
  useStayMutation<{ id: string; amount_cents: number; payment_method: PaymentMethod; reference_no?: string }>(
    ({ id, ...body }) => ({ path: `/${id}/payments`, body }),
  );

export const useCheckOut = () =>
  useStayMutation<{
    id: string;
    expected_balance_cents: number;
    payment_method?: PaymentMethod;
    reference_no?: string;
    leave_on_credit?: boolean;
    guest_phone?: string;
  }>(({ id, ...body }) => ({ path: `/${id}/checkout`, body }));
