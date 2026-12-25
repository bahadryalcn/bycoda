import { expect, it, vi } from "vitest";
import { pairingProblem, PairingProblem, sshAddProblem } from "./pairingProblem";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));

it.each([
  ["ssh: connect to host studio port 22: Connection refused", "does not accept SSH connections"],
  ["ssh: connect to host studio port 22: Connection timed out", "Studio did not answer."],
  ["ssh: Could not resolve hostname studio", "No computer was found at this address."],
  ["me@studio: Permission denied (publickey,password).", "did not accept the user name"],
  ["Host key verification failed.", "has a different SSH key than before"],
  ["something nobody foresaw", "bycoda could not be set up on Studio. Try again."],
])("explains %s with one next step and keeps it in details", (raw, sentence) => {
  const problem = sshAddProblem(raw, "Studio");
  expect(problem.title).toContain(sentence);
  expect(problem.details).toBeTruthy();
});

it("tells an ended link from an unreachable, busy or different computer", () => {
  const title = (raw: string, via: "link" | "account" = "link") =>
    pairingProblem(new Error(raw), "Studio", via).title;
  const expired =
    "This computer refused the pairing: Mobile pairing ticket is invalid or expired. Create a new QR code.";
  expect(title(expired)).toContain("Copy a new one on Studio.");
  expect(title(expired, "account")).toBe("Studio did not accept the request. Try again.");
  expect(
    title("The connection ended before this computer answered the pairing. Create a new code."),
  ).toContain("Copy a new one on Studio.");
  expect(
    title("This computer refused the pairing: Too many pairing attempts. Try again shortly."),
  ).toContain("Wait a minute");
  expect(title("Could not reach this computer on its published address")).toContain(
    "Studio did not answer.",
  );
  expect(title("This address belongs to a different computer")).toContain(
    "Another computer answered",
  );
  expect(pairingProblem(new PairingProblem("Say this."), "Studio", "link")).toEqual({
    title: "Say this.",
  });
});
