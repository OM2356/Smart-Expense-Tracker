import { addMonths, daysInMonth, toISODate } from './dates.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const bad = (message) => new HttpError(400, message);

// These all have two decimal places, which the integer storage relies on.
export const CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'AUD', 'CAD', 'SGD', 'CHF', 'AED', 'ZAR'];

/** Turns "12.5" into 1250. Money is stored as whole cents/pence/paise, never as floats. */
export function parseAmount(value, { allowZero = false } = {}) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) {
    throw bad('Enter an amount as a number with up to two decimal places.');
  }
  const [whole, fraction = ''] = text.split('.');
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (minor === 0 && !allowZero) throw bad('The amount must be more than zero.');
  return minor;
}

export function parseMonth(value) {
  const text = String(value ?? '');
  if (!/^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(text)) throw bad('Use a month in the form YYYY-MM.');
  return text;
}

export function parseDate(value) {
  const text = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw bad('Enter a valid date.');
  const month = parseMonth(text.slice(0, 7));
  const day = Number(text.slice(8));
  if (day < 1 || day > daysInMonth(month)) throw bad('Enter a valid date.');
  // One day of slack, in case the server's clock is in another time zone.
  const latest = new Date();
  latest.setDate(latest.getDate() + 1);
  if (text > toISODate(latest)) throw bad('The date cannot be in the future.');
  return text;
}

export function parseId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw bad('That ID is not valid.');
  return id;
}

export function parseText(value, label, { max, required = false }) {
  const text = String(value ?? '').trim();
  if (required && !text) throw bad(`Enter a ${label}.`);
  if (text.length > max) throw bad(`Keep the ${label} to ${max} characters or fewer.`);
  return text;
}

export function parseType(value) {
  if (value !== 'income' && value !== 'expense') throw bad('The type must be income or expense.');
  return value;
}

const MAX_REPORT_MONTHS = 36;

export function parseRange(query) {
  const from = parseMonth(query.from);
  const to = parseMonth(query.to);
  if (from > to) throw bad('The start of the report must be before the end.');
  if (addMonths(from, MAX_REPORT_MONTHS) <= to) throw bad(`A report can cover up to ${MAX_REPORT_MONTHS} months.`);
  return [from, to];
}
