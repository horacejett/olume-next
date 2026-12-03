export interface Action {
  id: string;
  name: string;
  description: string;
  operationType: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}
export const provider: {
  service: string;
  displayName: string;
  authTypes: string[];
  actions: Action[];
};
export const hackernewsActionHandlers: Record<string,
  (input: Record<string, unknown>, context: { fetcher: typeof fetch }) => Promise<unknown>>;
export const providerFetch: typeof fetch;
export function validateActionInput(action: Action, input: unknown): { valid: boolean; errors: unknown[] };
