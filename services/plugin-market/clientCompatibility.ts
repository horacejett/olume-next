import type { IncomingHttpHeaders } from "node:http";
import type { Release } from "./state.ts";
import {
  compareCindyVersions,
  isValidCindyVersion,
  supportsCindyVersion,
} from "./upstream/protocol/src/manifest.js";

export const LEGACY_DESKTOP_PLUGIN_FEATURE = "legacy-desktop-plugins-v1";

// Public market IDs from the December 10 release ledger. A shared ghostId does not imply the same publisher.
const legacyDesktopPlugins = new Set([
  "c3145fa38bd1e7f8e5ed081a1", // Meetings
  "cfbf4fd96b76d1aefd9770310", // Knowledge Bases
  "cf56e1fe6715100c79160fb8d", // Connectors
]);

export interface MarketClientCompatibility {
  version: string;
  legacyDesktopPlugins: boolean;
}

export function marketClientCompatibility(
  headers: IncomingHttpHeaders,
): MarketClientCompatibility {
  const olumeVersion = headers["x-olume-version"];
  const version = olumeVersion ?? headers["x-cindy-version"];
  const features = headers["x-olume-host-features"];
  return {
    version: typeof version === "string" ? version : "",
    legacyDesktopPlugins:
      isValidCindyVersion(olumeVersion) &&
      typeof features === "string" &&
      features.length <= 512 &&
      features
        .split(",")
        .some((feature) => feature.trim() === LEGACY_DESKTOP_PLUGIN_FEATURE),
  };
}

export function supportsMarketRelease(
  client: MarketClientCompatibility,
  release: Pick<Release, "pluginId" | "version"> & {
    manifest: Pick<Release["manifest"], "minCindyVersion">;
  },
): boolean {
  if (!supportsCindyVersion(client.version, release.manifest.minCindyVersion))
    return false;
  if (
    !legacyDesktopPlugins.has(release.pluginId) ||
    client.legacyDesktopPlugins
  )
    return true;

  // -0 is the lowest valid pre-release of 0.2.0. Protect candidates from the same line as well.
  const comparison = compareCindyVersions(release.version, "0.2.0-0");
  return comparison !== null && comparison < 0;
}
