import type { ComponentProps, ComponentType, ReactNode } from "react";
import { Block, type BlockProps } from "streamdown";
import { markdownTableChunks } from "./markdownTableChunks";

type Components = NonNullable<BlockProps["components"]>;
type Parts = { Table: ComponentType<ComponentProps<"table">>; head: Components; body: Components };

const Bare = ({ children }: { children?: ReactNode; node?: unknown }) => <>{children}</>;
const Nothing = () => null;
const parts = new WeakMap<Components, Parts>();

/** The same renderers, set up to emit only the head or only the body of a table. */
function tableParts(components: Components): Parts | undefined {
  const Table = components.table as Parts["Table"] | undefined;
  if (!Table) return undefined;
  const known = parts.get(components);
  if (known) return known;
  const result: Parts = {
    Table,
    head: { ...components, table: Bare, tbody: Nothing },
    body: { ...components, table: Bare, thead: Nothing },
  };
  parts.set(components, result);
  return result;
}

/**
 * One markdown block. A pipe table renders as one table whose rows are parsed in groups, so a row
 * that streams in re-renders the last group instead of every row above it. Groups are separate
 * `<tbody>` elements; a table of one group has the same DOM as the plain renderer.
 */
export function ChunkedMarkdownBlock({
  rehypePlugins,
  settledRehypePlugins,
  ...props
}: BlockProps & {
  /** Plugins for the groups above the last one, which no longer change. */
  settledRehypePlugins: BlockProps["rehypePlugins"];
}) {
  const chunks = markdownTableChunks(props.content);
  const table = chunks && props.components ? tableParts(props.components) : undefined;
  if (!chunks || !table) return <Block {...props} rehypePlugins={rehypePlugins} />;
  // Streamdown's table skips an update unless its source position moves.
  const end = { line: chunks.bodies.length, column: props.content.length };
  const node = { position: { start: { line: 1, column: 1 }, end } };
  const last = chunks.bodies.length - 1;
  return (
    <table.Table {...{ node }}>
      <Block
        {...props}
        content={chunks.head}
        components={table.head}
        rehypePlugins={settledRehypePlugins}
        isIncomplete={false}
      />
      {chunks.bodies.map((body, index) => (
        <Block
          key={index}
          {...props}
          content={body}
          components={table.body}
          rehypePlugins={index === last ? rehypePlugins : settledRehypePlugins}
          isIncomplete={index === last && props.isIncomplete}
        />
      ))}
    </table.Table>
  );
}
