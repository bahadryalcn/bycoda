import {
  Children,
  cloneElement,
  Fragment,
  isValidElement,
  useEffect,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { useT } from "../../../shared/i18n";
import { CircleAlert } from "../../../shared/ui/icons";
import { chatPathInfo } from "../model/chatPathChecks";
import { FileTypeIcon } from "./FileTypeIcon";
import { fileReferenceKind, splitFileLocation } from "../../../shared/lib/fileReferenceKind";

/** Insert soft wrap opportunities after path separators so long paths wrap at `/` or `\` before breaking a filename. */
function breakablePathText(text: string): ReactNode {
  if (!text.includes("/") && !text.includes("\\")) return text;
  return text.split(/(?<=[/\\])/).map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

function withPathBreakOpportunities(node: ReactNode): ReactNode {
  if (typeof node === "string") return breakablePathText(node);
  if (isValidElement<{ children?: ReactNode }>(node) && typeof node.props.children === "string") {
    const next = breakablePathText(node.props.children);
    return next === node.props.children ? node : cloneElement(node, undefined, next);
  }
  return node;
}

/** Class and kind attribute that give a link or inline code the file reference look (file-references.css). */
export function fileReferenceChip(name: string, isDir: boolean) {
  return { className: "file-ref", "data-file-kind": fileReferenceKind(name, isDir) } as const;
}

/** Marks the label without replacing the file link or its actions. */
export function FileReferenceStatus({
  children,
  missing,
  ref,
}: {
  children: ReactNode;
  missing: boolean;
  ref?: Ref<HTMLSpanElement>;
}) {
  const t = useT();
  return (
    <span ref={ref} data-file-reference-missing={missing ? "" : undefined}>
      {children}
      {missing ? (
        <span className="file-ref-missing-status">
          <CircleAlert aria-hidden className="icon-xs" />
          <span>{t("Missing")}</span>
        </span>
      ) : null}
    </span>
  );
}

/**
 * The inside of a file reference: the file-type icon (a folder icon for a directory), the
 * label, and a trailing line location (`:711`, `#L13`) shown quieter as " · L711". Both the link
 * and the inline code form render it, so a reference looks the same either way.
 */
export function FileReferenceBody({
  name,
  isDir,
  line,
  children,
}: {
  /** File or folder name the icon is chosen by. */
  name: string;
  isDir: boolean;
  /** Target line number from the link href when the label omits `:line` / `#Lline`. */
  line?: number;
  children: ReactNode;
}) {
  const parts = Children.toArray(children);
  const text = parts.every((part) => typeof part === "string") ? parts.join("") : undefined;
  const split = text === undefined ? undefined : splitFileLocation(text);
  const location = split?.location ?? (line && line > 0 ? `L${line}` : undefined);
  const label =
    split?.location !== undefined
      ? breakablePathText(split.name)
      : text !== undefined
        ? breakablePathText(text)
        : withPathBreakOpportunities(children);
  return (
    <>
      <span aria-hidden="true" className="file-ref-icon">
        <FileTypeIcon name={name} isDir={isDir} size="sm" />
      </span>
      <span className="file-ref-label">{label}</span>
      {location ? (
        <span className="file-ref-location">
          <span aria-hidden="true">{"· "}</span>
          {location}
        </span>
      ) : null}
    </>
  );
}

/**
 * Whether a path is a folder, learned from the file system when the text alone cannot say
 * (a trailing slash says it). Unverified paths read as files.
 */
export function useChatPathIsDirectory(path: string | undefined, enabled: boolean): boolean {
  const [dir, setDir] = useState<{ path: string; isDir: boolean }>();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps one batched, cached file system stat in step with the mounted path; unmount drops the answer
  useEffect(() => {
    if (!path || !enabled) return;
    let cancelled = false;
    void chatPathInfo(path)
      .then((info) => {
        if (!cancelled) setDir({ path, isDir: info.isDir });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [path, enabled]);
  return enabled && !!dir && dir.path === path && dir.isDir;
}
