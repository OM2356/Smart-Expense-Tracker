import { todayISO } from './ui.js';

/** Shared between views. `refresh` is set by main.js and redraws the current view. */
export const state = {
  setup: null,
  month: todayISO().slice(0, 7),
  refresh: () => {},
};
