import { t } from "../../../../../shared/i18n";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../../shared/ui/LoadingText";
import type { HostResource } from "./useHostResource";

/** What a connection's row shows while its Host status is missing, unsupported or unreadable. */
export function ConnectionState({ resource }: { resource: Omit<HostResource<unknown>, "set"> }) {
  if (resource.outdated)
    return (
      <InlineMessage tone="warning">
        {t("Update bycoda Host on this computer to use this feature.")}
      </InlineMessage>
    );
  if (resource.problem)
    return (
      <InlineError
        details={resource.problem.details}
        retry={{ onRetry: resource.reload, pending: resource.loading }}
      >
        {resource.problem.message}
      </InlineError>
    );
  return resource.data === null ? <LoadingText /> : null;
}
