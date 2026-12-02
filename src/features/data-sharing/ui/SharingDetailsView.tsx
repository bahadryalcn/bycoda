import { t } from "../../../shared/i18n";
import { Code } from "../../../shared/ui/Code";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { FileScript } from "../../../shared/ui/icons";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { Text } from "../../../shared/ui/Text";
import type { SharingKind, SharingFile } from "../model/transfers";

export function sharingTitle(kind: SharingKind) {
  switch (kind) {
    case "diagnostics":
      return t("Diagnostic report");
    case "activity":
      return t("Active time");
    case "statistics":
      return t("Anonymous usage statistics");
    case "tokens":
      return t("Anonymous token totals");
  }
}

export function SharingDetailsView({
  destination,
  linkedToAccount,
  files,
}: {
  destination: string;
  linkedToAccount: boolean;
  files?: readonly SharingFile[];
}) {
  return (
    <div className="grid gap-4">
      <DescriptionList>
        <DescriptionItem term={t("Destination")}>
          <Code size="caption" className="wrap-anywhere">
            {destination}
          </Code>
          {linkedToAccount && (
            <Text as="p" size="caption" tone="secondary">
              {t("Linked to your Bycoda account")}
            </Text>
          )}
        </DescriptionItem>
      </DescriptionList>
      {files?.length ? (
        <div className="grid gap-2">
          {files.map((file) => (
            <Disclosure
              key={file.name}
              summary={
                <span className="flex min-w-0 items-center gap-2">
                  <FileScript className="icon-sm shrink-0" aria-hidden />
                  <Code size="caption" className="min-w-0 wrap-anywhere">
                    {file.name}
                  </Code>
                </span>
              }
              variant="row"
              chevron="end"
            >
              <OutputBlock frame="filled" scroll className="max-h-64" tabIndex={0}>
                {file.text}
              </OutputBlock>
            </Disclosure>
          ))}
        </div>
      ) : null}
    </div>
  );
}
