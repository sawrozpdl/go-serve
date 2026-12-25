/* Sample menu shared by the live demo and the QR-menu phone mockup,
 * so the live demo and the phone show the same cafe. */

export type DemoItem = {
  id: string;
  name: string;
  category: 'Espresso Bar' | 'Bakery' | 'Mains';
  price: number; // NPR
  /** What the ingredients cost, NPR. The brownie is priced under cost on
   *  purpose: it is what the sample morning brief catches. */
  cost: number;
  emoji: string;
  popular?: boolean;
};

export const DEMO_CAFE = 'Himal Beans';

export const DEMO_MENU: DemoItem[] = [
  { id: 'espresso', name: 'Espresso', category: 'Espresso Bar', price: 180, cost: 48, emoji: '☕' },
  { id: 'cappuccino', name: 'Cappuccino', category: 'Espresso Bar', price: 220, cost: 78, emoji: '🥛', popular: true },
  { id: 'latte', name: 'Cafe Latte', category: 'Espresso Bar', price: 250, cost: 92, emoji: '🍮' },
  { id: 'mocha', name: 'Mocha', category: 'Espresso Bar', price: 280, cost: 110, emoji: '🍫' },
  { id: 'croissant', name: 'Butter Croissant', category: 'Bakery', price: 190, cost: 95, emoji: '🥐', popular: true },
  { id: 'brownie', name: 'Walnut Brownie', category: 'Bakery', price: 210, cost: 228, emoji: '🍰' },
  { id: 'banana-bread', name: 'Banana Bread', category: 'Bakery', price: 170, cost: 62, emoji: '🍌' },
  { id: 'momo', name: 'Chicken Momo', category: 'Mains', price: 320, cost: 128, emoji: '🥟', popular: true },
  { id: 'thukpa', name: 'Veg Thukpa', category: 'Mains', price: 280, cost: 105, emoji: '🍜' },
  { id: 'fried-rice', name: 'Cheese Fried Rice', category: 'Mains', price: 300, cost: 126, emoji: '🍚' },
];

export const DEMO_CATEGORIES = ['Espresso Bar', 'Bakery', 'Mains'] as const;

export function formatRs(n: number): string {
  return `Rs ${Number.isInteger(n) ? n.toLocaleString('en-IN') : n.toFixed(2)}`;
}
