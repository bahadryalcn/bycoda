// @vitest-environment happy-dom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostProject } from "../../../connections/public/protocol";
import { ImportDialog } from "./ImportDialog";
import {
  ACCOUNT,
  asClient,
  bodyText,
  openErrorDetails,
  buttonByText,
  clientMock,
  flush,
  mountHost,
  type ClientMock,
  type MountedHost,
} from "./audienceTestKit";

let host: MountedHost;

beforeEach(() => {
  host = mountHost();
});

afterEach(() => {
  host.unmount();
});

/** A file-like object: the dialog reads only name, size and text(). */
function chooseFile(name: string, content: string) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).toBeTruthy();
  const file = { name, size: content.length, text: async () => content };
  Object.defineProperty(input!, "files", { configurable: true, value: [file] });
  act(() => {
    input!.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function renderDialog(
  mock: ClientMock,
  extra: { account?: typeof ACCOUNT; projectId?: string; projects?: HostProject[] } = {},
) {
  host.render(
    createElement(ImportDialog, {
      client: asClient(mock),
      accounts: [extra.account ?? ACCOUNT],
      projectId: extra.projectId,
      projects: extra.projects,
      lists: [],
      onClose: vi.fn(),
      onImported: vi.fn(),
    }),
  );
}

describe("ImportDialog", () => {
  it("lists the rows that need attention and imports only the valid ones", async () => {
    const mock: ClientMock = clientMock({
      audience: {
        collect: vi.fn(),
        import: vi.fn(async () => ({
          imported: 1,
          rejected: [{ row: 4, issues: ["Unknown account on this computer."] }],
        })),
      },
    });
    renderDialog(mock);
    await flush();

    chooseFile("people.csv", "platformId,name\n1,Ada\n2,\n1,Dup");
    await flush();
    await flush();

    expect(bodyText()).toContain("Row 2: No name in this row.");
    expect(bodyText()).toContain("Row 3: Same platform ID as row 1.");

    const importButton = buttonByText("Import 1 people");
    expect(importButton).toBeTruthy();
    importButton!.click();
    await flush();

    expect(mock.audience.import).toHaveBeenCalledWith(
      expect.objectContaining({
        format: "json",
        accountId: "acc1",
        content: JSON.stringify([{ platformId: "1", name: "Ada" }]),
      }),
    );
    expect(bodyText()).toContain("1 people imported");
    expect(bodyText()).toContain("Row 4: Unknown account on this computer.");
  });

  it("reports Host-rejected rows by their row in the file, not their submitted position", async () => {
    const mock: ClientMock = clientMock({
      audience: {
        collect: vi.fn(),
        import: vi.fn(async () => ({
          imported: 1,
          rejected: [{ row: 2, issues: ["This person opted out."] }],
        })),
      },
    });
    renderDialog(mock);
    await flush();

    chooseFile("people.csv", "platformId,name\n1,Ada\n2,\n3,Cy");
    await flush();
    await flush();
    buttonByText("Import 2 people")!.click();
    await flush();

    expect(bodyText()).toContain("Row 3: This person opted out.");
    expect(bodyText()).not.toContain("Row 2: This person opted out.");
  });

  it("sends the current project for an account granted to several projects", async () => {
    const mock: ClientMock = clientMock({
      audience: { collect: vi.fn(), import: vi.fn(async () => ({ imported: 1, rejected: [] })) },
    });
    const shared = { ...ACCOUNT, grants: { p1: [], p2: [] } } as unknown as typeof ACCOUNT;
    renderDialog(mock, { account: shared, projectId: "p2" });
    await flush();
    chooseFile("people.csv", "platformId,name\n1,Ada");
    await flush();
    await flush();
    buttonByText("Import 1 people")!.click();
    await flush();
    expect(mock.audience.import).toHaveBeenCalledWith(
      expect.objectContaining({
        content: JSON.stringify([{ platformId: "1", name: "Ada", projectIds: ["p2"] }]),
      }),
    );
  });

  it("names the granted projects by their Host names", async () => {
    const shared = { ...ACCOUNT, grants: { p1: [], p2: [] } } as unknown as typeof ACCOUNT;
    const projects = [{ id: "p2", name: "Spring launch" }] as HostProject[];
    renderDialog(clientMock(), { account: shared, projectId: "p2", projects });
    await flush();
    chooseFile("people.csv", "platformId,name\n1,Ada");
    await flush();
    await flush();
    expect(bodyText()).toContain("Spring launch");
  });

  it("refuses a file type it cannot read", async () => {
    renderDialog(clientMock());
    await flush();
    chooseFile("people.pdf", "not a table");
    await flush();
    expect(openErrorDetails()).toContain("Choose a CSV, Excel (.xlsx) or JSON file.");
  });

  it("blocks importing up front when no account exists", async () => {
    const onOpenAccounts = vi.fn();
    host.render(
      createElement(ImportDialog, {
        client: asClient(clientMock()),
        accounts: [],
        lists: [],
        onOpenAccounts,
        onClose: vi.fn(),
        onImported: vi.fn(),
      }),
    );
    await flush();
    expect(bodyText()).toContain("Connect an account before importing people.");
    expect(document.querySelector<HTMLInputElement>('input[type="file"]')?.disabled).toBe(true);
    buttonByText("Connect account")?.click();
    expect(onOpenAccounts).toHaveBeenCalledTimes(1);
  });
});
