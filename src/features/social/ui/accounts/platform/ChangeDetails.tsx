import { useT } from "../../../../../shared/i18n";
import { DescriptionItem, DescriptionList } from "../../../../../shared/ui/DescriptionList";

export function ChangeDetails({ values }: { values: Record<string, unknown> }) {
  return (
    <DescriptionList size="sm">
      <ChangeItems values={values} />
    </DescriptionList>
  );
}

export function ChangeItems({ values }: { values: Record<string, unknown> }) {
  const t = useT();
  const labels: Record<string, string> = {
    name: t("Name"),
    username: t("Username"),
    bio: t("Bio"),
    website: t("Website"),
    avatar: t("Profile photo"),
    avatarUploadId: t("Profile photo"),
    phone: t("Phone"),
    id: t("Highlight ID"),
    expectedName: t("Current name"),
    storyIds: t("Story IDs"),
    handle: t("Username"),
    text: t("Message"),
    postUrl: t("Instagram post URL"),
    caption: t("Caption"),
    about: t("About"),
    description: t("Description"),
    emails: t("Email addresses"),
    hours: t("Hours"),
    coverPhotoId: t("Cover photo ID"),
    avatarPhotoId: t("Profile photo ID"),
    privateAccount: t("Private account"),
    comments: t("Comments"),
    duet: t("Duet"),
    stitch: t("Stitch"),
  };
  const scopes: Record<string, string> = {
    everyone: t("Everyone"),
    followers: t("Followers"),
    friends: t("Friends"),
    nobody: t("Nobody"),
  };
  return (
    <>
      {Object.entries(values).map(([field, value]) => {
        if (value === undefined) return null;
        if (
          value &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          Object.keys(value).length
        ) {
          return <ChangeItems key={field} values={value as Record<string, unknown>} />;
        }
        const text = Array.isArray(value)
          ? value.join(", ")
          : typeof value === "boolean"
            ? value
              ? t("Yes")
              : t("No")
            : typeof value === "object"
              ? ""
              : String(value);
        return (
          <DescriptionItem key={field} term={labels[field] ?? field}>
            {(["comments", "duet", "stitch"].includes(field) &&
            Object.prototype.hasOwnProperty.call(scopes, text)
              ? scopes[text]
              : text) || t("Remove")}
          </DescriptionItem>
        );
      })}
    </>
  );
}
