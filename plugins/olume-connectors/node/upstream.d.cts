export interface Action {
  service: string;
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
export const abstractProvider: typeof provider;
export const abstractActionHandlers: Record<string,
  (input: Record<string, unknown>, context: { apiKey: string; fetcher: typeof fetch; signal?: AbortSignal }) => Promise<unknown>>;
export function readBoundedResponseBytes(response: Response, options: {
  maxBytes: number; fieldName: string; createError: (message: string) => Error; signal?: AbortSignal;
}): Promise<Uint8Array<ArrayBuffer>>;
export function describeSchemaType(schema?: Record<string, unknown>): string;
export function readSchemaProperties(schema: Record<string, unknown>): Record<string, Record<string, unknown>>;
export function readSchemaRequired(schema: Record<string, unknown>): string[];
