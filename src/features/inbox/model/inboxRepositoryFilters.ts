import { isRemoteProjectPath, pathKey, projectName } from "../../../shared/lib/paths";
import { peekGithubRepositories } from "./githubRepositories";

export function githubRepositoryFilterKey(repo: string): string {
  return `github:${repo.trim().toLowerCase()}`;
}

export type GithubRepositoryOption = {
  path: string;
  name: string;
  logoPath: null;
  aliases: string[];
};

export function githubRepositoryOptions(
  projects: readonly { path: string }[],
): GithubRepositoryOption[] {
  const options = new Map<string, GithubRepositoryOption>();
  for (const project of projects) {
    for (const repo of peekGithubRepositories(project.path) ?? []) {
      const key = githubRepositoryFilterKey(repo);
      const option = options.get(key);
      if (option) option.aliases.push(project.path);
      else options.set(key, { path: key, name: repo, logoPath: null, aliases: [project.path] });
    }
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Local repository choices for the GitHub filter picker.
 * Uses discovered `owner/repo` names when known, and falls back to the local project folder
 * name for projects that have not been queried yet so the picker always lists every local project.
 */
export function githubLocalRepositoryOptions(
  projects: readonly { path: string }[],
): GithubRepositoryOption[] {
  const options = new Map<string, GithubRepositoryOption>();
  for (const project of projects) {
    if (!project.path.trim() || isRemoteProjectPath(project.path) || /^remote:/i.test(project.path))
      continue;
    const repos = peekGithubRepositories(project.path);
    if (repos && repos.length > 0) {
      for (const repo of repos) {
        const key = githubRepositoryFilterKey(repo);
        const option = options.get(key);
        if (option) option.aliases.push(project.path);
        else options.set(key, { path: key, name: repo, logoPath: null, aliases: [project.path] });
      }
    } else if (repos === undefined) {
      const key = pathKey(project.path);
      if (!options.has(key)) {
        options.set(key, {
          path: project.path,
          name: projectName(project.path),
          logoPath: null,
          aliases: [],
        });
      }
    }
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Default GitHub Inbox selection: pick 1 local repository (preferring the first local project,
 * which is the active workspace) and hide the rest until the user customizes the selection.
 */
export function defaultGithubHiddenProjects(
  projects: readonly { path: string }[],
  options: readonly GithubRepositoryOption[],
): string[] {
  if (options.length <= 1) return [];
  const firstLocal = projects.find(
    (project) =>
      project.path.trim() && !isRemoteProjectPath(project.path) && !/^remote:/i.test(project.path),
  );
  const preferredKey = firstLocal ? pathKey(firstLocal.path) : "";
  const chosen =
    (preferredKey
      ? options.find(
          (option) =>
            pathKey(option.path) === preferredKey ||
            option.aliases.some((alias) => pathKey(alias) === preferredKey),
        )
      : undefined) ?? options[0]!;
  return options.filter((option) => option !== chosen).map((option) => option.path);
}

/** Whether a local project checkout is included in the current GitHub repository filter. */
export function isGithubProjectSelected(
  projectPath: string,
  hiddenProjects: readonly string[],
): boolean {
  if (hiddenProjects.length === 0) return true;
  const hiddenKeys = new Set(hiddenProjects.map(pathKey));
  if (hiddenKeys.has(pathKey(projectPath))) return false;
  const repos = peekGithubRepositories(projectPath);
  if (!repos || repos.length === 0) return true;
  const hiddenRepos = hiddenGithubRepositories(hiddenProjects);
  return repos.some((repo) => !hiddenRepos.has(githubRepositoryFilterKey(repo)));
}

/** Old checkout filters still hide the same repository after checkout order changes. */
export function hiddenGithubRepositories(hiddenProjects: Iterable<string>): Set<string> {
  const hidden = new Set<string>();
  for (const path of hiddenProjects) {
    if (path.startsWith("github:")) hidden.add(path.toLowerCase());
    else
      for (const repo of peekGithubRepositories(path) ?? [])
        hidden.add(githubRepositoryFilterKey(repo));
  }
  return hidden;
}

export function repositorySelectionHidden(
  option: { path: string; aliases?: readonly string[] },
  hiddenProjects: readonly string[],
): boolean {
  const keys = new Set(hiddenProjects.map(pathKey));
  return (
    keys.has(pathKey(option.path)) || !!option.aliases?.some((path) => keys.has(pathKey(path)))
  );
}

export function hiddenAfterRepositorySelection(
  options: readonly { path: string; aliases?: readonly string[] }[],
  selected: readonly string[],
  previous: readonly string[],
): string[] {
  const represented = new Set(
    options.flatMap((option) => [option.path, ...(option.aliases ?? [])]).map(pathKey),
  );
  return [
    ...previous.filter((path) => !represented.has(pathKey(path))),
    ...options.filter((option) => !selected.includes(option.path)).map((option) => option.path),
  ];
}
