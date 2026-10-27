declare const cindy: import('./contracts').Host & {
  onHostMessage(callback: (message: { type: string }) => void): void;
};
