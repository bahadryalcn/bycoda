import { MarkdownDocumentPreview } from "../../sessions/ui/MarkdownDocumentPreview";
import { SurfaceSelection } from "../../sessions/ui/SurfaceSelection";
import { useT } from "../../../shared/i18n";

/** Keep the skill's YAML header readable without interpreting it as Markdown. */
export function SkillDocumentPreview({
  text,
  className,
  cwd,
  documentPath,
}: {
  text: string;
  className?: string;
  cwd?: string;
  documentPath?: string;
}) {
  const t = useT();
  return (
    <SurfaceSelection contentVersion={text} className={className} cwd={cwd}>
      <MarkdownDocumentPreview
        text={text}
        metadataLabel={t("Skill metadata")}
        cwd={cwd}
        documentPath={documentPath}
      />
    </SurfaceSelection>
  );
}
