import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { observeResize } from "../../../../shared/lib/observeResize";
import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import { Button } from "../../../../shared/ui/Button";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { Maximize2, Minus, Plus } from "../../../../shared/ui/icons";
import type { MeshEdge, MeshLinkState, MeshNode, NetworkMeshGraph } from "../../model/networkMesh";
import { nodePresentation } from "./nodePresentation";
import "./network-view.css";

type NodeRect = { x: number; y: number; w: number; h: number };
type Camera = { zoom: number; panX: number; panY: number };

const NODE_W = 224;
const NODE_H = 52;
const LEFT_GAP = 28;
const RIGHT_GAP = 14;
const TOP_Y = 28;
const GUTTER = 128;
const RAIL_STEP = 14;
const RAIL_CLEARANCE = 20;
const PAD = 20;
/** Below this the text gets hard to read, so the owner gets zoom controls. */
const READABLE_ZOOM = 0.85;
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 1.8;
const ZOOM_STEP = 0.15;

const clampZoom = (value: number) =>
  Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));

/** Centers the whole map; it is never enlarged past its own size, so text stays crisp. */
function fitCamera(viewport: { width: number; height: number }, content: NodeRect): Camera {
  const zoom = clampZoom(
    Math.min(
      1,
      (viewport.width - PAD * 2) / content.w,
      // The page gives the map its own height, so a rounded pixel is no reason to shrink it.
      (viewport.height - PAD * 2 + 1) / content.h,
    ),
  );
  return {
    zoom,
    panX: Math.round((viewport.width - content.w * zoom) / 2),
    panY: Math.round((viewport.height - content.h * zoom) / 2),
  };
}

const legendLabel = (state: MeshLinkState) =>
  ({
    active: t("In use"),
    connecting: t("Connecting"),
    idle: t("Paired"),
    public: t("Public"),
    down: t("Not answering"),
  })[state];

/** What the lines on the map mean; only the ones that are drawn. */
export function MapLegend({ graph }: { graph: NetworkMeshGraph }) {
  useLocale();
  const states = (["active", "connecting", "public", "down", "idle"] as const).filter((state) =>
    graph.edges.some((edge) => edge.state === state),
  );
  if (!states.length) return null;
  return (
    <div role="group" className="network-map-legend" aria-label={t("What the lines mean")}>
      {states.map((state) => (
        <span key={state} className="network-map-legend-item">
          <svg aria-hidden="true" viewBox="0 0 18 8" className="network-map-legend-swatch">
            <line x1="1" y1="4" x2="17" y2="4" className="network-map-edge" data-state={state} />
          </svg>
          <Text size="caption" tone="muted">
            {legendLabel(state)}
          </Text>
        </span>
      ))}
    </div>
  );
}

/** Compact 13px vector glyphs drawn inside SVG nodes. */
function NodeGlyph({ node }: { node: MeshNode }) {
  if (node.kind === "phone")
    return (
      <g className="network-map-node-icon" transform="translate(13, 11.5)">
        <rect x="3" y="1" width="7" height="11" rx="1.6" />
        <path d="M5.7 10h1.6" />
      </g>
    );
  if (node.kind === "share")
    return (
      <g className="network-map-node-icon" transform="translate(13, 11.5)">
        <circle cx="6.5" cy="6.5" r="5.2" />
        <path d="M1.5 6.5h10M6.5 1.3c1.6 1.7 1.6 8.7 0 10.4M6.5 1.3c-1.6 1.7-1.6 8.7 0 10.4" />
      </g>
    );
  if (node.isLocal)
    return (
      <g className="network-map-node-icon" transform="translate(13, 12)">
        <rect x="1.5" y="1.5" width="10" height="7" rx="1.2" />
        <path d="M0.5 11h12" />
      </g>
    );
  return (
    <g className="network-map-node-icon" transform="translate(13, 12)">
      <rect x="1.5" y="1" width="10" height="4.2" rx="1" />
      <rect x="1.5" y="7" width="10" height="4.2" rx="1" />
    </g>
  );
}

/** Where every card goes: computers left, phones and shared links right, and lines between two
 * computers that are not neighbours on rails at the far left. */
function layoutMap(graph: NetworkMeshGraph) {
  const { computers, edges } = graph;
  const index = new Map(computers.map((computer, position) => [computer.id, position]));
  const at = (machineId: string) => index.get(`computer:${machineId}`) ?? 0;
  // Close to the computers they belong to, so lines rarely cross.
  const right: MeshNode[] = [
    ...[...graph.phones].sort((a, b) => {
      const middle = (phone: typeof a) =>
        phone.hostLinks.reduce((sum, link) => sum + at(link.machineId), 0) / phone.hostLinks.length;
      return middle(a) - middle(b);
    }),
    ...[...graph.shares].sort((a, b) => at(a.machineId) - at(b.machineId)),
  ];

  const neighbours: MeshEdge[] = [];
  const rails: MeshEdge[] = [];
  for (const edge of edges) {
    if (edge.relation !== "peer") continue;
    const from = index.get(edge.fromId);
    const to = index.get(edge.toId);
    if (from === undefined || to === undefined) continue;
    (Math.abs(from - to) === 1 ? neighbours : rails).push(edge);
  }

  const leftX = rails.length ? RAIL_CLEARANCE + rails.length * RAIL_STEP : 0;
  const rightX = leftX + NODE_W + GUTTER;
  const height = (count: number, gap: number) => (count ? count * (NODE_H + gap) - gap : 0);
  const leftH = height(computers.length, LEFT_GAP);
  const rightH = height(right.length, RIGHT_GAP);
  const rects = new Map<string, NodeRect>();
  const place = (nodes: readonly MeshNode[], x: number, own: number, other: number, gap: number) =>
    nodes.forEach((node, position) =>
      rects.set(node.id, {
        x,
        y: TOP_Y + Math.max(0, Math.round((other - own) / 2)) + position * (NODE_H + gap),
        w: NODE_W,
        h: NODE_H,
      }),
    );
  place(computers, leftX, leftH, rightH, LEFT_GAP);
  place(right, rightX, rightH, leftH, RIGHT_GAP);
  const content: NodeRect = {
    x: 0,
    y: 0,
    w: right.length ? rightX + NODE_W : leftX + NODE_W,
    h: TOP_Y + Math.max(leftH, rightH, NODE_H),
  };
  return { rects, right, neighbours, rails, leftX, rightX, content };
}

/** The lines from computers to phones and shared links, each with its own end point on a card. */
function crossLines(edges: readonly MeshEdge[], rects: ReadonlyMap<string, NodeRect>) {
  const lines = edges.flatMap((edge) => {
    if (edge.relation === "peer") return [];
    const [computerId, otherId] =
      edge.relation === "share" ? [edge.fromId, edge.toId] : [edge.toId, edge.fromId];
    const from = rects.get(computerId);
    const to = rects.get(otherId);
    return from && to ? [{ edge, from, to }] : [];
  });
  const port = (own: NodeRect, others: NodeRect[], other: NodeRect) => {
    if (others.length < 2) return own.y + own.h / 2;
    const position = [...others].sort((a, b) => a.y - b.y).indexOf(other);
    return own.y + 12 + ((own.h - 24) * position) / (others.length - 1);
  };
  return lines.map(({ edge, from, to }) => {
    const y1 = port(
      from,
      lines.filter((line) => line.from === from).map((line) => line.to),
      to,
    );
    const y2 = port(
      to,
      lines.filter((line) => line.to === to).map((line) => line.from),
      from,
    );
    const x1 = from.x + from.w;
    const bend = (to.x - x1) / 2;
    return {
      edge,
      path: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${to.x - bend} ${y2}, ${to.x} ${y2}`,
    };
  });
}

/**
 * The owner's devices and how they are connected. It is as tall as its content and stands still
 * when everything fits; a map that does not fit can be dragged and zoomed.
 * `Ctrl + Wheel` (or a trackpad pinch) zooms the map instead of the whole app.
 */
export function NetworkMeshCanvas({
  graph,
  selectedNodeId,
  onSelectNode,
}: {
  graph: NetworkMeshGraph;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
}) {
  useLocale();
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 680, height: 352 });
  const [camera, setCamera] = useState<Camera | null>(null);
  const [panning, setPanning] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    panX: number;
    panY: number;
    moved: boolean;
  } | null>(null);

  const { rects, right, neighbours, rails, leftX, rightX, content } = layoutMap(graph);
  const fit = fitCamera(viewport, content);
  const active = camera ?? fit;
  const movable = camera !== null || fit.zoom < READABLE_ZOOM;
  const cameraRef = useRef(active);
  cameraRef.current = active;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Tracks the map's rendered size through the shared ResizeObserver so the map stays centered.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    return observeResize(el, ({ contentRect }) => {
      const width = Math.round(contentRect.width);
      const height = Math.round(contentRect.height);
      if (!width || !height) return;
      setViewport((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    });
  }, []);

  const zoomTo = (base: Camera, zoom: number, x: number, y: number): Camera => {
    const next = clampZoom(zoom);
    const ratio = next / base.zoom;
    return {
      zoom: next,
      panX: x - (x - base.panX) * ratio,
      panY: y - (y - base.panY) * ratio,
    };
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Captures non-passive Ctrl/Meta wheel events so they zoom the map and not the whole app window.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      const bounds = el.getBoundingClientRect();
      const base = cameraRef.current;
      setCamera(
        zoomTo(
          base,
          base.zoom * (event.deltaY < 0 ? 1.12 : 1 / 1.12),
          event.clientX - bounds.left,
          event.clientY - bounds.top,
        ),
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const zoomBy = (delta: number) =>
    setCamera(zoomTo(active, active.zoom + delta, viewport.width / 2, viewport.height / 2));

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as Element | null)?.closest("[data-node-id], .network-map-controls")) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      panX: active.panX,
      panY: active.panY,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPanning(movable);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
    if (drag.moved && movable)
      setCamera({ zoom: active.zoom, panX: drag.panX + dx, panY: drag.panY + dy });
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (!drag.moved && selectedNodeId) onSelectNode(null);
  };

  const handleNodeKeyDown = (event: KeyboardEvent<SVGGElement>, id: string) => {
    if (event.key !== "Enter" && event.key !== " " && !(event.key === "Escape" && selectedNodeId))
      return;
    event.preventDefault();
    event.stopPropagation();
    onSelectNode(event.key === "Escape" || selectedNodeId === id ? null : id);
  };

  // The height only follows the width and the content, never the measured height.
  const heightScale = Math.min(1, (viewport.width - PAD * 2) / content.w);
  const mapStyle = {
    "--network-map-height": `${Math.round(content.h * heightScale + PAD * 2)}px`,
  } as CSSProperties;

  return (
    <div
      ref={viewportRef}
      className="network-map"
      style={mapStyle}
      data-movable={movable || undefined}
      data-panning={panning || undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <svg
        role="region"
        aria-label={t("Map of your devices")}
        viewBox={`0 0 ${viewport.width} ${viewport.height}`}
        className="network-map-svg"
      >
        <g transform={`translate(${active.panX} ${active.panY}) scale(${active.zoom})`}>
          <text x={leftX} y={14} fontSize="11" fontWeight="500" className="network-map-heading">
            {t("Computers")}
          </text>
          {right.length ? (
            <text x={rightX} y={14} fontSize="11" fontWeight="500" className="network-map-heading">
              {graph.shares.length
                ? graph.phones.length
                  ? t("Phones and shared links")
                  : t("Shared links")
                : t("Phones")}
            </text>
          ) : null}

          {neighbours.map((edge) => {
            const [top, bottom] = [rects.get(edge.fromId), rects.get(edge.toId)].sort(
              (a, b) => (a?.y ?? 0) - (b?.y ?? 0),
            );
            if (!top || !bottom) return null;
            const x = top.x + top.w / 2;
            return (
              <line
                key={edge.id}
                data-edge-id={edge.id}
                x1={x}
                y1={top.y + top.h}
                x2={x}
                y2={bottom.y}
                className="network-map-edge"
                data-state={edge.state}
              />
            );
          })}

          {rails.map((edge, rail) => {
            const [top, bottom] = [rects.get(edge.fromId), rects.get(edge.toId)].sort(
              (a, b) => (a?.y ?? 0) - (b?.y ?? 0),
            );
            if (!top || !bottom) return null;
            const x = leftX - RAIL_CLEARANCE - rail * RAIL_STEP;
            const from = top.y + top.h / 2;
            const to = bottom.y + bottom.h / 2;
            const r = 9;
            return (
              <path
                key={edge.id}
                data-edge-id={edge.id}
                d={`M ${leftX} ${from} H ${x + r} Q ${x} ${from} ${x} ${from + r} V ${to - r} Q ${x} ${to} ${x + r} ${to} H ${leftX}`}
                className="network-map-edge"
                data-state={edge.state}
              />
            );
          })}

          {crossLines(graph.edges, rects).map(({ edge, path }) => (
            <path
              key={edge.id}
              data-edge-id={edge.id}
              d={path}
              className="network-map-edge"
              data-state={edge.state}
            />
          ))}

          {[...graph.computers, ...right].map((node) => {
            const rect = rects.get(node.id);
            if (!rect) return null;
            const { title, label, tone } = nodePresentation(node);
            const selected = selectedNodeId === node.id;
            return (
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={`${title}, ${label}`}
                data-node-id={node.id}
                data-node-kind={node.kind}
                data-tone={tone}
                data-selected={selected || undefined}
                className="network-map-node"
                transform={`translate(${rect.x}, ${rect.y})`}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectNode(selected ? null : node.id);
                }}
                onKeyDown={(event) => handleNodeKeyDown(event, node.id)}
              >
                <rect width={rect.w} height={rect.h} rx={8} className="network-map-node-box" />
                <NodeGlyph node={node} />
                <text
                  x={34}
                  y={22}
                  fontSize="12"
                  fontWeight="500"
                  className="network-map-node-title"
                >
                  {truncateGraphemes(title, 27)}
                </text>
                <circle cx={19.5} cy={36.5} r={3} className="network-map-node-dot" />
                <text x={34} y={40} fontSize="11" className="network-map-node-status">
                  {truncateGraphemes(label, 34)}
                </text>
              </g>
            );
          })}
        </g>
      </svg>

      {movable ? (
        <div className="network-map-controls">
          <Surface variant="card" padding="none">
            <div className="network-map-controls-row">
              <Button
                size="xs"
                variant="ghost"
                iconOnly
                label={t("Zoom out")}
                onClick={() => zoomBy(-ZOOM_STEP)}
              >
                <Minus aria-hidden="true" className="icon-xs" />
              </Button>
              <Button
                size="xs"
                variant="ghost"
                iconOnly
                label={t("Zoom in")}
                onClick={() => zoomBy(ZOOM_STEP)}
              >
                <Plus aria-hidden="true" className="icon-xs" />
              </Button>
              <Button
                size="xs"
                variant="ghost"
                iconOnly
                label={t("Fit view")}
                onClick={() => setCamera(null)}
              >
                <Maximize2 aria-hidden="true" className="icon-xs" />
              </Button>
            </div>
          </Surface>
        </div>
      ) : null}
    </div>
  );
}
