import { expect, it } from "vitest";
import { isPublicAddress } from "./public-https";

it.each([
  "127.0.0.1",
  "10.2.3.4",
  "169.254.169.254",
  "172.16.0.1",
  "192.168.0.1",
  "100.64.0.1",
  "0.0.0.0",
  "::1",
  "::ffff:127.0.0.1",
  "::ffff:7f00:1",
  "fc00::1",
  "fe80::1",
  "fec0::1",
  "64:ff9b::a00:1",
  "2002:7f00:1::",
  "2001:db8::1",
  "3fff::1",
  "168.63.129.16",
  "224.0.0.1",
])("blocks reserved address %s", (address) => {
  expect(isPublicAddress(address)).toBe(false);
});
it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])("accepts public address %s", (address) => {
  expect(isPublicAddress(address)).toBe(true);
});
