/** G/O 与 G/M 共用原消费者的直接信令解析；授权始终来自当前成员与短期许可。 */
import type { Envelope } from "../../packages/device-link-protocol/src/index.ts";
import {
  DIRECT_LINK_SIGNAL,
  parseDirectSignal,
} from "../../packages/device-link/src/directNegotiation.ts";
import { parseTransportAck } from "../../packages/device-link/src/transport.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import type { ProviderDelegations } from "./provider-delegations.ts";
import type { ProviderShareStore, ShareRoute } from "./provider-share-store.ts";
import { record } from "./protocol.ts";

function directSignal(frame: Envelope): boolean {
  return (
    frame.kind === "push" &&
    record(frame.payload) &&
    frame.payload.channel === DIRECT_LINK_SIGNAL
  );
}
function validDirectSignal(frame: Envelope): boolean {
  return (
    directSignal(frame) &&
    record(frame.payload) &&
    !!parseDirectSignal(frame.payload.payload)
  );
}
export function providerDirectRoute(
  store: ProviderShareStore,
  delegations: ProviderDelegations | undefined,
  actor: CloudPrincipal,
  frame: Envelope,
  register = false,
): ShareRoute | null {
  if (directSignal(frame) && (!delegations || !validDirectSignal(frame)))
    return null;
  const ordinary = store.route(
    actor,
    frame,
    register,
    !!delegations && validDirectSignal(frame),
  );
  if (ordinary || !delegations) return ordinary;
  const input = store.delegatedInput(actor, frame);
  if (!input) return null;
  const grant = delegations.authorizePeer(input, actor);
  if (!grant) return null;
  const guest = frame.providerShare!.target.role === "host";
  const kinds = guest
    ? ["link-open", "link-close", "invoke", "push"]
    : ["link-accept", "link-close", "invoke-result", "push"];
  if (!kinds.includes(frame.kind)) return null;
  if (
    guest &&
    frame.kind === "push" &&
    !parseTransportAck(frame) &&
    !validDirectSignal(frame)
  )
    return null;
  return {
    destination: guest ? grant.authority.executor : grant.authority.guest,
    version: grant.generation,
    scope: {
      shareId: input.shareId,
      target: guest
        ? { role: "host" }
        : { role: "guest", memberId: input.memberId },
      source: guest
        ? { role: "guest", memberId: input.memberId }
        : { role: "host" },
    },
  };
}
