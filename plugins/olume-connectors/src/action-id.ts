// Upstream services are lowercase. Action names can preserve camel case and namespace segments.
export const connectorProviderId = /^[a-z0-9][a-z0-9_-]{0,79}$/;
export const connectorActionId = /^[a-z0-9][a-z0-9_-]{0,79}\.(?=[A-Za-z0-9_.-]{1,128}$)[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
