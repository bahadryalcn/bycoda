import { isIP } from "node:net";
import type { DevServerDetails } from "../../src/features/host-tools/devServerTypes";

export class DevServerAccess {
  constructor(
    private details: (params: Record<string, unknown>) => Promise<DevServerDetails>,
    readonly ownPort: (port: number) => boolean,
  ) {}

  async endpoint(params: Record<string, unknown>) {
    const { server } = await this.details(params);
    const identity = params.identity as { pid?: unknown; startedAt?: unknown } | undefined;
    if (
      !params.projectId ||
      server.projectId !== params.projectId ||
      server.association === "uncertain" ||
      !server.process?.startedAt ||
      identity?.pid !== server.process.pid ||
      identity?.startedAt !== server.process.startedAt
    )
      throw new Error(
        "The development server must belong to this project and its process identity must match.",
      );
    const endpoint = server.endpoints.find(
      (entry) => entry.port === params.port && entry.address === params.address,
    );
    if (!endpoint || this.ownPort(endpoint.port))
      throw new Error("The selected development server endpoint is unavailable.");
    const url = new URL(endpoint.url);
    const address = endpoint.address.replace(/^\[|\]$/g, "");
    // lsof and ss print a socket bound to every interface as "*".
    const wildcard = address === "*";
    if (
      url.protocol !== "http:" ||
      (!wildcard && !isIP(address)) ||
      endpoint.port < 1 ||
      endpoint.port > 65535
    )
      throw new Error(
        "Private browser access requires a discovered HTTP development server. Use the host preview for HTTPS.",
      );
    return {
      ...endpoint,
      connectAddress:
        address === "0.0.0.0" || wildcard ? "127.0.0.1" : address === "::" ? "::1" : address,
    };
  }
}
