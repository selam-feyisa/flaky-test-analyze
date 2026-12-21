export const add = (a, b) => a + b;
export const upper = (s) => s.toUpperCase();
export const discount = (price) => price * 0.9; // BUG: should be 0.8 (20% off)
