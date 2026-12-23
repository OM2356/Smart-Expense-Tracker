import { addMonths, daysInMonth, today } from './dates.js';

// Fixed seed, so the sample is the same every time.
function randomiser(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

const BILLS = [
  ['Salary', 1, 4200, 'Monthly salary'],
  ['Housing', 1, 1250, 'Rent'],
  ['Utilities', 5, 64, 'Broadband and mobile'],
  ['Utilities', 12, 98, 'Electricity and gas'],
  ['Entertainment', 8, 15.99, 'Streaming subscription'],
  ['Transport', 2, 72, 'Monthly travel pass'],
];

const HABITS = [
  ['Groceries', 8, 28, 74, ['Weekly shop', 'Corner shop', 'Farmers market']],
  ['Dining out', 6, 12, 48, ['Lunch', 'Dinner with friends', 'Coffee', 'Takeaway']],
  ['Transport', 3, 8, 26, ['Taxi', 'Train ticket', 'Parking']],
  ['Shopping', 2, 25, 95, ['Clothes', 'Home supplies', 'Books']],
  ['Entertainment', 2, 14, 45, ['Cinema', 'Concert', 'Game']],
  ['Health', 1, 18, 60, ['Pharmacy', 'Gym class', 'Dentist']],
];

const BUDGETS = { Groceries: 450, 'Dining out': 220, Transport: 160, Shopping: 150, Entertainment: 100, Utilities: 180 };

/** Six months of made-up transactions and budgets, by category name. */
export function sampleData(now = today()) {
  const random = randomiser(7);
  const firstMonth = addMonths(now.slice(0, 7), -5);
  const transactions = [];
  const add = (category, month, day, amount, description) => {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    if (date <= now) transactions.push({ category, amount_minor: Math.round(amount * 100), date, description });
  };
  for (let i = 0; i < 6; i++) {
    const month = addMonths(firstMonth, i);
    for (const [category, day, amount, description] of BILLS) add(category, month, day, amount, description);
    if (i % 2 === 1) add('Freelance', month, 15, 350 + Math.round(random() * 400), 'Design project');
    for (const [category, count, low, high, descriptions] of HABITS) {
      // Eating out climbs in the last month, so there is something for the insights to find.
      const times = category === 'Dining out' && i === 5 ? 11 : count;
      for (let n = 0; n < times; n++) {
        const day = 1 + Math.floor(((n + random()) / times) * daysInMonth(month));
        add(category, month, day, low + random() * (high - low), descriptions[Math.floor(random() * descriptions.length)]);
      }
    }
  }
  return {
    transactions,
    budgets: Object.entries(BUDGETS).map(([category, amount]) => ({ category, month: firstMonth, amount_minor: amount * 100 })),
  };
}
