export interface SetupActionScope {
  document: object;
  senderId: number;
  committed?(): void;
  generation: number;
  assertCurrent(): void;
  assertDelivery(): void;
}
