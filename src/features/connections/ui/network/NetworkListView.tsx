import { t, useLocale } from "../../../../shared/i18n";
import { CollectionRow } from "../../../../shared/ui/CollectionRow";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { StatusDot } from "../../../../shared/ui/StatusDot";
import { Globe, Laptop, Server, Smartphone } from "../../../../shared/ui/icons";
import type { MeshNode, NetworkMeshGraph } from "../../model/networkMesh";
import { NODE_DOT, nodePresentation } from "./nodePresentation";
import "./network-view.css";

/** The icon of a device or shared link, the same in the list and in the details. */
export function NodeIcon({ node }: { node: MeshNode }) {
  const Icon =
    node.kind === "phone"
      ? Smartphone
      : node.kind === "share"
        ? Globe
        : node.isLocal
          ? Laptop
          : Server;
  return <Icon aria-hidden="true" className="icon-md shrink-0" tone="muted" />;
}

/** The map's devices as plain rows, for a page too narrow to draw them. */
export function NetworkListView({
  graph,
  selectedNodeId,
  onSelectNode,
}: {
  graph: NetworkMeshGraph;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
}) {
  useLocale();
  const sections: { label: string; nodes: MeshNode[] }[] = [
    { label: t("Computers"), nodes: graph.computers },
    { label: t("Phones"), nodes: graph.phones },
    { label: t("Shared links"), nodes: graph.shares },
  ];
  return (
    <div className="network-list">
      {sections.map(({ label, nodes }) =>
        nodes.length ? (
          <section key={label} aria-label={label}>
            <SectionLabel as="h3">{label}</SectionLabel>
            {nodes.map((node) => {
              const { title, label: status, tone } = nodePresentation(node);
              const selected = node.id === selectedNodeId;
              return (
                <CollectionRow
                  key={node.id}
                  leading={<NodeIcon node={node} />}
                  title={title}
                  secondary={node.kind === "share" ? node.machineName : undefined}
                  trailing={
                    <>
                      <StatusDot {...NODE_DOT[tone]} />
                      {status}
                    </>
                  }
                  selected={selected}
                  onOpen={() => onSelectNode(selected ? null : node.id)}
                  primary={{ "aria-pressed": selected, "data-node-id": node.id }}
                />
              );
            })}
          </section>
        ) : null,
      )}
    </div>
  );
}
