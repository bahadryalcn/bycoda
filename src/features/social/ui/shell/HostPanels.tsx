import { Activity, useMemo, type ComponentType } from "react";
import { socialClient } from "../../model/socialClient";
import { AccountsScreen } from "../accounts/AccountsScreen";
import { AudienceScreen } from "../audience/AudienceScreen";
import { InboxScreen } from "../inbox/InboxScreen";
import { OverviewScreen } from "../overview/OverviewScreen";
import { PostsScreen } from "../posts/PostsScreen";
import { RulesScreen } from "../rules/RulesScreen";
import {
  SOCIAL_SCREEN_IDS,
  type SocialScreenId,
  type SocialScreenProps,
  type SocialShellState,
} from "./screens";

const SCREENS: Record<SocialScreenId, ComponentType<SocialScreenProps>> = {
  overview: OverviewScreen,
  posts: PostsScreen,
  inbox: InboxScreen,
  people: AudienceScreen,
  rules: RulesScreen,
  accounts: AccountsScreen,
};

export type HostPanelsProps = {
  machineId: string;
  /** This Host is the one on screen. */
  active: boolean;
  screen: SocialScreenId;
  target?: unknown;
  visited: SocialScreenId[];
  projectId?: string;
  projects: SocialScreenProps["projects"];
  shellState: SocialShellState;
  setup?: SocialScreenProps["setup"];
  onNavigate: SocialScreenProps["onNavigate"];
  thisComputer?: SocialScreenProps["thisComputer"];
  openChat?: SocialScreenProps["openChat"];
  turnOnSending?: SocialScreenProps["turnOnSending"];
};

/**
 * Every section one Host has opened, kept mounted so drafts survive navigation and Host switches.
 * Only the current section of the active Host is visible; `active` tells it to pause timers.
 * Hidden sections sit in `Activity` hidden mode: their state is kept, but their effects are
 * paused and their re-renders are deferred, so an invisible list does not render on every
 * shell change.
 */
export function HostPanels({
  machineId,
  active,
  screen,
  target,
  visited,
  projectId,
  projects,
  shellState,
  setup,
  onNavigate,
  thisComputer,
  openChat,
  turnOnSending,
}: HostPanelsProps) {
  const client = useMemo(() => socialClient(machineId), [machineId]);
  return (
    <div className="social-shell-host" hidden={!active}>
      {SOCIAL_SCREEN_IDS.filter((id) => visited.includes(id)).map((id) => {
        const Screen = SCREENS[id];
        const current = active && id === screen;
        return (
          <Activity key={id} mode={current ? "visible" : "hidden"}>
            <div className="social-shell-panel" hidden={!current}>
              <Screen
                client={client}
                machineId={machineId}
                projectId={projectId}
                projects={projects}
                shellState={shellState}
                setup={setup}
                active={current}
                target={id === screen ? target : undefined}
                onNavigate={onNavigate}
                thisComputer={thisComputer}
                openChat={openChat}
                turnOnSending={turnOnSending}
              />
            </div>
          </Activity>
        );
      })}
    </div>
  );
}
