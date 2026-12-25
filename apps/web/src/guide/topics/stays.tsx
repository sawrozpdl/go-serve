import { BedDouble } from 'lucide-react';

import { TryIt } from '../components';
import type { GuideTopic } from '../types';

export const stays: GuideTopic = {
  id: 'stays',
  title: 'Rooms and guests',
  icon: BedDouble,
  group: 'Daily service',
  blurb: 'Check a guest in, send food to the room, take one bill at the end.',
  feature: 'stays',
  perm: 'stay:read',
  sections: [
    {
      id: 'stays-start',
      heading: 'Checking a guest in',
      keywords: ['room', 'guest', 'hotel', 'lodge', 'check in', 'rate', 'night'],
      body: (
        <>
          <p>
            Add your rooms once with <strong>Set up rooms</strong>: a name or number, a type if you use
            them, and the rate a night. Then tap a free room to check someone in. You can give one guest a
            different rate; changing the room’s price later never touches a guest who is already there.
          </p>
          <TryIt to="/admin/stays">Open Stays</TryIt>
        </>
      ),
    },
    {
      id: 'stays-food',
      heading: 'Food for a room',
      keywords: ['room service', 'charge to room', 'order', 'merge', 'table'],
      body: (
        <>
          <p>
            Occupied rooms sit on the <strong>Floor</strong> next to your tables. Tap one and order as usual:
            the kitchen ticket carries the room and the guest’s name. When you settle, press{' '}
            <strong>Charge to the room</strong> and it waits on their bill.
          </p>
          <p>
            If a guest eats at a table instead, settle that table to <strong>Credit</strong> and pick them
            under “Guests in rooms”.
          </p>
        </>
      ),
    },
    {
      id: 'stays-nights',
      heading: 'Nights, paying ahead and checking out',
      keywords: ['nights', 'advance', 'deposit', 'checkout', 'check out', 'bill', 'vat', 'service charge'],
      body: (
        <>
          <p>
            Nights are not added on their own. The guest’s bill tells you how many are missing, and you add
            them with one button. They get the same service charge and VAT as the rest of your sales.
          </p>
          <p>
            For money up front, add the nights first and then <strong>Take payment</strong>. Every night and
            every meal counts as a sale on the day you add it, not on the day the guest pays.
          </p>
          <p>
            <strong>Check out</strong> takes whatever is left, or moves it to a normal credit account if they
            will pay later. A room with an open food order can’t be checked out until that is settled.
          </p>
        </>
      ),
    },
    {
      id: 'stays-not',
      heading: 'What Stays does not do',
      keywords: ['fnmis', 'foreigner', 'passport', 'booking', 'reservation', 'housekeeping'],
      body: (
        <p>
          There is no booking calendar, no link to Booking.com or similar sites, and no housekeeping list. It
          also does not register foreign guests: you still do that yourself in the government’s FNMIS system.
        </p>
      ),
    },
  ],
};
