/** Optional payload extension of maker:input:get-projection; old hosts omit it. */
export type InputDeliveryState = "pending" | "accepted" | "removed" | "unknown";
export interface InputDeliveryReceipt {
  clientId: string;
  state: InputDeliveryState;
}
export interface InputDeliveryProjection {
  inputDeliveryVersion?: 1;
  deliveryReceipts?: InputDeliveryReceipt[];
}

const PLUGIN_ENGINE_LEAD_ONLY_REFUSAL = '[PERMISSION_DENIED] Plugin engine input requires the Worker Lead computer';

export function remoteInputRefusal(message: string):
  'taskInactive' | 'maintenanceRetry' | 'profileInUseByDesktop' | 'inputNotSupported' | 'invalidInput' | 'taskClearedBeforeSend' | 'pluginEngineLeadOnly' | 'other' | undefined {
  if (message.startsWith('[PRECONDITION_FAILED] MAINTENANCE_RETRY:')) return 'maintenanceRetry';
  if (message === PLUGIN_ENGINE_LEAD_ONLY_REFUSAL) return 'pluginEngineLeadOnly';
  if (message === 'session is not active' || message === '[PRECONDITION_FAILED] Session is not active') return 'taskInactive';
  if (message.startsWith('[PRECONDITION_FAILED] HOST_PROFILE_IN_USE_BY_DESKTOP:')) return 'profileInUseByDesktop';
  if (message.startsWith('[UNSUPPORTED_CAPABILITY] ')) return 'inputNotSupported';
  if (message.startsWith('[INVALID_PARAMS] ')) return 'invalidInput';
  if (message.startsWith('[PRECONDITION_FAILED] REMOTE_OPTIMISTIC_INPUT_CLEARED:')) return 'taskClearedBeforeSend';
  if (/^\[NOT_FOUND\] Session \S+ not found$/.test(message)
      || /^\[(?:CHANNEL_NOT_ALLOWED|REMOTE_DISABLED)\] /.test(message)
      || /^\[PRECONDITION_FAILED\] (?:REMOTE_OPTIMISTIC_INPUT_SUPERSEDED:|Account changed before input$|binary_not_ready:)/.test(message)) return 'other';
  return undefined;
}

/** Bound work before querying durable delivery state. No message content is returned. */
export function readInputDeliveryClientIds(
  options: unknown,
): string[] | undefined {
  if (
    !options ||
    typeof options !== "object" ||
    !("deliveryClientIds" in options)
  )
    return undefined;
  const ids = (options as { deliveryClientIds?: unknown }).deliveryClientIds;
  if (
    !Array.isArray(ids) ||
    ids.length > 64 ||
    ids.some((id) => typeof id !== "string" || !id || id.length > 256)
  ) {
    throw new Error(
      "deliveryClientIds must contain at most 64 nonempty IDs (256 characters each)",
    );
  }
  return [...new Set(ids as string[])];
}
