/** What running work is busy with, as the owner would name it. Screens translate it themselves. */
export const WORK_STEP_KINDS = [
  "screen",
  "app",
  "web",
  "mail",
  "calendar",
  "home",
  "files",
  "sessions",
  "tasks",
  "notes",
  "social",
  "code",
  "device",
] as const;
export type WorkStepKind = (typeof WORK_STEP_KINDS)[number];

/** Plain words for the talker, which says them in the owner's language. */
const DOING: Record<WorkStepKind, string> = {
  screen: "looking at the screen",
  app: "working in an application",
  web: "reading on the web",
  mail: "working with mail",
  calendar: "working with the calendar",
  home: "working with the devices at home",
  files: "going through files",
  sessions: "working with a coding session",
  tasks: "working on tasks",
  notes: "working with notes",
  social: "working with social accounts",
  code: "running something in the project",
  device: "working with a connected device",
};
const SCREEN =
  /^desktop\.(?:snapshot|find|ocr|screenshot|status|wait|waitFor|(?:windows|apps|monitors)\.list)$/;
const FAMILIES: Record<string, WorkStepKind> = {
  desktop: "app",
  web: "web",
  browser: "web",
  mail: "mail",
  calendar: "calendar",
  home: "home",
  files: "files",
  sessions: "sessions",
  tasks: "tasks",
  epics: "tasks",
  sprints: "tasks",
  automations: "tasks",
  crews: "tasks",
  work: "tasks",
  notes: "notes",
  notebook: "notes",
  social: "social",
  accounts: "social",
  git: "code",
  commands: "code",
  terminals: "code",
  devServers: "code",
  devices: "device",
  remote: "device",
};

/** What a catalog action tells the owner; undefined for internal lookups they need not hear about. */
export function workStep(action: string): { kind: WorkStepKind; doing: string } | undefined {
  const kind = SCREEN.test(action)
    ? "screen"
    : action.startsWith("workspace.sessions.")
      ? "sessions"
      : FAMILIES[action.split(".", 1)[0]!];
  return kind && { kind, doing: DOING[kind] };
}
