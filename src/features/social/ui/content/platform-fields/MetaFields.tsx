import { openExternal } from "../../../../../platform/tauri/openExternal";
import { Button } from "../../../../../shared/ui/Button";
import { InfoPopover } from "../../../../../shared/ui/InfoPopover";
import { t } from "../../../../../shared/i18n";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { Select } from "../../../../../shared/ui/Select";
import { SOCIAL_PLATFORM_NAMES } from "../../../model/social";
import type { FacebookDraft } from "../contentDraft";
import type { PlatformFieldProps } from "./PlatformFields";
import { InstagramFields } from "./InstagramFields";

const FACEBOOK_STORY_COMPOSER = "https://www.facebook.com/stories/create";

/** Meta post destinations; carousel rules come from the attachments. */
export function MetaFields(props: PlatformFieldProps) {
  const { account, value, disabled, onChange } = props;
  const name = SOCIAL_PLATFORM_NAMES[account.platform];
  if (account.platform === "instagram" && account.connection !== "browser")
    return <InstagramFields {...props} />;
  if (account.platform !== "facebook") return null;
  const target = value.facebook?.target ?? "feed";
  const api = account.connection !== "browser";
  return (
    <FieldGroup legend={t("{p0} destination", { p0: name })} hideLegend disabled={disabled}>
      <Select
        label={t("{p0} destination", { p0: name })}
        value={target}
        disabled={disabled}
        options={[
          { value: "feed", label: t("Page post") },
          { value: "reel", label: t("Reel") },
          ...(api
            ? [
                { value: "video", label: t("Video") },
                { value: "story", label: t("Story") },
              ]
            : []),
        ]}
        onValueChange={(next) =>
          onChange({
            ...value,
            facebook: {
              target: next as FacebookDraft["target"],
              frameRate: value.facebook?.frameRate,
              ...(value.facebook?.scheduledPublishAt
                ? { scheduledPublishAt: value.facebook.scheduledPublishAt }
                : {}),
            },
          })
        }
      />
      {!api ? (
        // Stories need the Page API connection; a browser-connected Page hands off to the composer.
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              openExternal(FACEBOOK_STORY_COMPOSER).catch(() => undefined);
            }}
          >
            {t("Create a Story on Facebook")}
          </Button>
          <InfoPopover className="shrink-0">
            {t("In Facebook, switch to the Page first so the Story posts as the Page.")}
          </InfoPopover>
        </div>
      ) : null}
    </FieldGroup>
  );
}
