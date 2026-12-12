// Bucketing the open orders behind the Floor screen.
//
// The logic lives in @cafe-mgmt/api-types so the web and mobile floors cannot
// disagree about where a serve belongs or what order the takeaway list is in.
// See bucketOpenOrders / sortServesByName there for the reasoning — in short,
// a staff meal has no table by construction (0076) and used to land in the
// walk-in grid looking like a paying guest whose money would never arrive.

import {
  bucketOpenOrders as bucket,
  sortServesByName,
  type FloorBuckets as Buckets,
} from '@cafe-mgmt/api-types';
import type { Order } from '@/lib/api';

export type FloorBuckets = Buckets<Order>;

export function bucketOpenOrders(orders: readonly Order[]): FloorBuckets {
  return bucket(orders);
}

export { sortServesByName };
