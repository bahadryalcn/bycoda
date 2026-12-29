import { Activity, useState, type ComponentType } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { SubTabs } from "../../../../shared/ui/SubTabs";
import { AnalyticsScreen } from "../analytics/AnalyticsScreen";
import { ContentScreen } from "../content/ContentScreen";
import { LibraryScreen } from "../library/LibraryScreen";
import { LiveScreen } from "../live/LiveScreen";
import {
  SOCIAL_POSTS_VIEWS,
  type SocialPostsTarget,
  type SocialPostsView,
  type SocialScreenProps,
} from "../shell/screens";
import { PostsActionsSlot } from "./PostsActions";

const VIEWS: Record<SocialPostsView, ComponentType<SocialScreenProps>> = {
  calendar: ContentScreen,
  results: AnalyticsScreen,
  library: LibraryScreen,
  live: LiveScreen,
};

function viewLabel(view: SocialPostsView): string {
  switch (view) {
    case "calendar":
      return t("Calendar");
    case "results":
      return t("Results");
    case "library":
      return t("Library");
    case "live":
      return t("Live");
  }
}

/** The tab a navigation target belongs to; undefined keeps the open tab. */
export function postsTargetView(target: unknown): SocialPostsView | undefined {
  if (!target || typeof target !== "object") return undefined;
  const value = target as SocialPostsTarget;
  if (value.view && SOCIAL_POSTS_VIEWS.includes(value.view)) return value.view;
  if (value.campaignId || value.openNew || value.draft || value.calendar || value.at !== undefined)
    return "calendar";
  if (value.range) return "results";
  if (value.librarySection) return "library";
  return undefined;
}

/**
 * Posts: Calendar, Results, Library and Live. An opened tab stays mounted, so a draft, a filter or
 * a running preview survives a look at another tab. A target reaches only the tab it names.
 */
export function PostsScreen({ target, active, ...props }: SocialScreenProps) {
  useLocale();
  const [view, setView] = useState<SocialPostsView>(() => postsTargetView(target) ?? "calendar");
  const [visited, setVisited] = useState<SocialPostsView[]>([view]);
  const [routed, setRouted] = useState<{ view: SocialPostsView; target: unknown }>({
    view,
    target,
  });
  const [seenTarget, setSeenTarget] = useState(target);
  const [slots, setSlots] = useState<Partial<Record<SocialPostsView, HTMLElement>>>({});
  const open = (next: SocialPostsView) => {
    setView(next);
    if (!visited.includes(next)) setVisited([...visited, next]);
  };
  if (target !== seenTarget) {
    setSeenTarget(target);
    if (target) {
      const next = postsTargetView(target) ?? view;
      open(next);
      setRouted({ view: next, target });
    } else setRouted({ ...routed, target: undefined });
  }
  return (
    <div className="social-posts">
      <div className="social-posts-bar">
        <SubTabs
          id="social-posts"
          label={t("Posts")}
          value={view}
          onValueChange={open}
          items={SOCIAL_POSTS_VIEWS.map((value) => ({ value, label: viewLabel(value) }))}
        />
        {visited.map((id) => (
          <div
            key={id}
            className="social-posts-actions"
            hidden={id !== view}
            ref={(node) => {
              if (node) setSlots((all) => (all[id] === node ? all : { ...all, [id]: node }));
            }}
          />
        ))}
      </div>
      {SOCIAL_POSTS_VIEWS.filter((id) => visited.includes(id)).map((id) => {
        const View = VIEWS[id];
        return (
          <Activity key={id} mode={id === view ? "visible" : "hidden"}>
            <div className="social-posts-view" hidden={id !== view}>
              <PostsActionsSlot.Provider value={slots[id] ?? null}>
                <View
                  {...props}
                  active={active && id === view}
                  target={routed.view === id ? routed.target : undefined}
                />
              </PostsActionsSlot.Provider>
            </div>
          </Activity>
        );
      })}
    </div>
  );
}
