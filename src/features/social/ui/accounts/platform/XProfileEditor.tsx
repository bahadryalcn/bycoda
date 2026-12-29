import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";

import { TextareaField } from "../../../../../shared/ui/TextareaField";
import { TextField } from "../../../../../shared/ui/TextField";
import { DisabledReason, gateProps, type ActionGate } from "../../common/DisabledReason";
import type { XProfilePatch, XProfileState } from "../../../model/socialBrowser";
import type { SocialClient } from "../../../model/socialClient";
import { useAccountWrite } from "../useAccountWrite";
import "../accounts.css";
import "./x.css";

export type XProfileEditorProps = {
  client: SocialClient;
  accountId: string;
  followOnly?: boolean;
  disabled?: boolean;
};

type TextFieldName = "name" | "bio" | "location" | "website";

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

/** The public X profile fields and the follow action. Reads happen on request, never on open. */
export function XProfileEditor({
  client,
  accountId,
  followOnly = false,
  disabled = false,
}: XProfileEditorProps) {
  const [saved, setSaved] = useState<XProfileState>();
  const [values, setValues] = useState<XProfileState>();
  const [handle, setHandle] = useState("");
  const [followed, setFollowed] = useState<{
    handle: string;
    following: boolean;
  }>();
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The profile could not be verified. Read the profile again before saving."),
  );

  const patch: XProfilePatch = {};
  if (saved && values)
    for (const field of ["name", "bio", "location", "website"] as TextFieldName[])
      if (saved[field] !== values[field]) patch[field] = values[field];
  const changed = Object.keys(patch).length > 0;
  // An unchanged form needs no reason; only the missing name is explained.
  const saveReason = values && !values.name.trim() ? t("Enter a profile name.") : undefined;
  const followGate: ActionGate =
    !disabled && HANDLE.test(handle)
      ? { disabled: false }
      : {
          disabled: true,
          disabledReason: t("Enter an X username of 1 to 15 letters, digits or underscores."),
        };

  const read = () =>
    void write("read", async () => {
      const profile = await client.xProfileRead(accountId);
      setSaved(profile);
      setValues(profile);
    }).catch(() => undefined);
  const save = () =>
    void write("save", () => client.xProfileUpdate(accountId, patch))
      .then((profile) => {
        if (!profile) return;
        setSaved(profile);
        setValues(profile);
      })
      .catch(() => undefined);
  const follow = () =>
    void write("follow", () => client.xProfileFollow(accountId, handle))
      .then((result) => {
        if (result) setFollowed({ handle: result.handle, following: result.following });
      })
      .catch(() => undefined);

  const field = (name: TextFieldName, label: string, max: number) => (
    <TextField
      key={name}
      label={label}
      maxLength={max}
      value={values?.[name] ?? ""}
      disabled={!values || is("save")}
      onChange={(event) => {
        const next = event.currentTarget.value;
        setValues((current) => current && { ...current, [name]: next });
      }}
    />
  );

  return (
    <div className="social-x-group">
      {!followOnly ? (
        <>
          <Button
            variant="secondary"
            size="sm"
            className="self-start"
            disabled={disabled || changed || is("save")}
            disabledReason={
              changed ? t("Save or discard your changes before reading again.") : undefined
            }
            loading={is("read")}
            onClick={read}
          >
            {t("Read profile")}
          </Button>
          {values ? (
            <form
              className="social-x-group"
              onSubmit={(event) => {
                event.preventDefault();
                if (!disabled && changed && !saveReason) save();
              }}
            >
              {field("name", t("Profile name"), 50)}
              <TextareaField
                label={t("About")}
                maxLength={160}
                value={values.bio}
                disabled={is("save")}
                onChange={(event) => {
                  const next = event.currentTarget.value;
                  setValues((current) => current && { ...current, bio: next });
                }}
              />
              <div className="social-x-grid">
                {field("location", t("Location"), 30)}
                {field("website", t("Website"), 100)}
              </div>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={is("save")}
                disabled={disabled || !changed || !!saveReason}
                disabledReason={saveReason}
              >
                {t("Save profile")}
              </Button>
              {changed ? (
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  disabled={is("save")}
                  disabledReason={t("Wait for the current operation to finish")}
                  onClick={() => setValues(saved)}
                >
                  {t("Discard changes")}
                </Button>
              ) : null}
            </form>
          ) : null}
        </>
      ) : (
        <>
          <div className="social-field-row">
            <TextField
              label={t("X username to follow")}
              value={handle}
              maxLength={16}
              placeholder="@username"
              disabled={is("follow")}
              onChange={(event) => setHandle(event.currentTarget.value.replace(/^@/, ""))}
            />
            <DisabledReason
              variant="secondary"
              size="sm"
              loading={is("follow")}
              onClick={follow}
              {...gateProps(followGate)}
            >
              {t("Follow")}
            </DisabledReason>
          </div>
          {followed ? (
            <InlineMessage tone="info" live="off">
              {followed.following
                ? t("Following @{p0}", { p0: followed.handle })
                : t("Not following @{p0}", { p0: followed.handle })}
            </InlineMessage>
          ) : null}
        </>
      )}
      {failureTitle ? (
        <InlineError
          details={details}
          retry={
            changed || disabled || followOnly
              ? undefined
              : { onRetry: read, label: t("Read profile") }
          }
        >
          {t("The profile could not be verified. Read the profile again before saving.")}
        </InlineError>
      ) : null}
    </div>
  );
}
