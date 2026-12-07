export function validateModelGatewayEndpoint(value: string): string {
  const target = URL.parse(value);
  if (!target || target.protocol !== "https:" || target.username || target.password || target.search ||
      target.hash || target.pathname !== "/gateway") throw new Error("MODEL_GATEWAY_ENDPOINT_INVALID");
  return target.href;
}
