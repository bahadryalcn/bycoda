import { useId, type ReactNode, type Ref } from "react";
import { Heading } from "../../../shared/ui/Heading";
import { Surface } from "../../../shared/ui/Surface";

/** One titled card of the Live streaming page. */
export function LiveSection({
  id,
  sectionRef,
  title,
  status,
  children,
}: {
  id?: string;
  sectionRef?: Ref<HTMLElement>;
  title: string;
  /** Quiet state shown at the end of the title row. */
  status?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <Surface
      id={id}
      ref={sectionRef}
      as="section"
      variant="card"
      padding="md"
      tabIndex={sectionRef ? -1 : undefined}
      focusRing={sectionRef ? "inset" : undefined}
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Heading id={titleId} size="section">
          {title}
        </Heading>
        {status ? <div className="ms-auto min-w-0">{status}</div> : null}
      </div>
      {children}
    </Surface>
  );
}
