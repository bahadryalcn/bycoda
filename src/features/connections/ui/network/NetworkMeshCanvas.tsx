import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { observeResize } from "../../../../shared/lib/observeResize";
import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import { Button } from "../../../../shared/ui/Button";
import { Divider } from "../../../../shared/ui/Divider";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { Maximize2, Minus, Plus } from "../../../../shared/ui/icons";
import {
  focusedMeshSubgraph,
  type MeshComputerNode,
  type MeshEdge,
  type MeshNode,
  type MeshPhoneNode,
  type MeshRouteEntry,
  type MeshRouteState,
  type MeshShareNode,
  type NetworkMeshGraph,
} from "../../model/networkMesh";
import "./network-view.css";

export type NetworkMeshCanvasProps = {
  graph: NetworkMeshGraph;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  /** When true (e.g. user explicitly filtered to Shared), show stopped shares on the canvas too. */
  showAllShares?: boolean;
};

type NodeRect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

type Camera = {
  zoom: number;
  panX: number;
  panY: number;
};

const NODE_W = 224;
const NODE_H = 52;
const LEFT_GAP = 40;
const RIGHT_GAP = 14;
const TOP_Y = 36;
const BOTTOM_PAD = 24;
const MIDDLE_GUTTER = 208;
const RIGHT_PAD = 24;
const BASE_LEFT_X = 24;
const RAIL_STEP = 18;
const RAIL_CLEARANCE = 28;
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 1.8;
const ZOOM_STEP = 0.15;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

function fitCamera(vpW: number, vpH: number, contentW: number, contentH: number): Camera {
  if (vpW <= 0 || vpH <= 0 || contentW <= 0 || contentH <= 0) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
  const padX = 24;
  const padY = 20;
  // Never upscale past 1:1 CSS pixels so typography stays crisp and compact.
  const scale = Math.min(1, (vpW - padX * 2) / contentW, (vpH - padY * 2) / contentH);
  const zoom = clampZoom(scale);
  const panX = Math.round((vpW - contentW * zoom) / 2);
  const panY = Math.round((vpH - contentH * zoom) / 2);
  return { zoom, panX, panY };
}

function computerState(node: MeshComputerNode): MeshRouteState {
  if (!node.enabled || node.status === "disabled") return "blocked";
  if (node.isLocal) return "active";
  if (node.status === "connected" || node.status === "update") return "active";
  if (node.status === "offline" || node.status === "reconnecting") return "offline";
  return "standby";
}

function nodeState(node: MeshNode): MeshRouteState {
  if (node.kind === "computer") return computerState(node);
  if (node.kind === "phone") return node.overallState;
  return node.state;
}

function nodeStatusText(node: MeshNode): string {
  if (node.kind === "computer") {
    if (node.isLocal) return t("This computer");
    if (!node.enabled || node.status === "disabled") return t("Off");
    if (node.status === "connected") return t("Connected");
    if (node.status === "update") return t("Update");
    if (node.status === "reconnecting") return t("Reconnecting");
    return t("Offline");
  }
  if (node.kind === "phone") {
    return node.overallState === "active"
      ? t("Reachable")
      : node.overallState === "public"
        ? t("Public")
        : node.overallState === "blocked"
          ? t("Blocked")
          : node.overallState === "standby"
            ? t("Available")
            : t("Offline");
  }
  return node.stateLabel;
}

function nodeMetaLine(node: MeshNode): string {
  if (node.kind === "computer") {
    const parts: string[] = [];
    if (node.isLocal) parts.push(t("This computer"));
    else parts.push(nodeStatusText(node));
    const routeNames = [...new Set(node.routes.map((route) => route.label))].slice(0, 2);
    if (routeNames.length > 0) parts.push(routeNames.join(" · "));
    if (node.pairedCount > 0) {
      parts.push(
        node.pairedCount === 1 ? t("1 device") : t("{p0} devices", { p0: node.pairedCount }),
      );
    }
    return parts.join(" · ");
  }
  if (node.kind === "phone") {
    const hosts = node.hostLinks.length;
    const duplicates = node.hostLinks.reduce((sum, link) => sum + link.duplicateDevices.length, 0);
    const parts = [hosts === 1 ? t("1 computer") : t("{p0} computers", { p0: hosts })];
    if (duplicates > 0) {
      parts.push(duplicates === 1 ? t("1 stale key") : t("{p0} stale keys", { p0: duplicates }));
    } else {
      const routeNames = [
        ...new Set(node.hostLinks.flatMap((link) => link.routes.map((route) => route.label))),
      ].slice(0, 2);
      if (routeNames.length > 0) parts.push(routeNames.join(" · "));
    }
    return parts.join(" · ");
  }
  const targetDetail =
    node.targetKind === "dev-server" && node.tunnel.localUrl
      ? node.tunnel.localUrl
      : node.providerLabel;
  return `${targetDetail} · ${node.machineName}`;
}

function nodeAriaLabel(node: MeshNode): string {
  const title = node.kind === "share" ? node.title : node.name;
  return `${title}, ${nodeStatusText(node)}, ${nodeMetaLine(node)}`;
}

/** Distinct parallel routes on a peer edge, preferring active/public first, capped at 2 channels. */
function parallelPeerRoutes(edge: MeshEdge): MeshRouteEntry[] {
  const byKind = new Map<string, MeshRouteEntry>();
  for (const route of edge.routes) {
    if (!byKind.has(route.kind)) byKind.set(route.kind, route);
  }
  const unique = [...byKind.values()];
  if (unique.length === 0) {
    return [
      {
        id: `${edge.id}:fallback`,
        kind: "url",
        label: edge.primaryLabel,
        address: "",
        state: edge.primaryState,
        stateLabel: edge.primaryLabel,
      },
    ];
  }
  return unique.slice(0, 2);
}

/** Compact 13px vector glyphs drawn inside SVG nodes. */
function NodeGlyph({
  kind,
  isLocal,
  targetKind,
}: {
  kind: MeshNode["kind"];
  isLocal?: boolean;
  targetKind?: MeshShareNode["targetKind"];
}) {
  if (kind === "computer" && isLocal) {
    return (
      <g className="network-mesh-node-icon" transform="translate(23, 12)">
        <rect x="1.5" y="1.5" width="10" height="7" rx="1.2" />
        <path d="M0.5 11h12" />
      </g>
    );
  }
  if (kind === "computer" || (kind === "share" && targetKind === "host")) {
    return (
      <g className="network-mesh-node-icon" transform="translate(23, 12)">
        <rect x="1.5" y="1" width="10" height="4.2" rx="1" />
        <rect x="1.5" y="7" width="10" height="4.2" rx="1" />
        <circle cx="4" cy="3.1" r="0.5" fill="currentColor" stroke="none" />
        <circle cx="4" cy="9.1" r="0.5" fill="currentColor" stroke="none" />
      </g>
    );
  }
  if (kind === "phone") {
    return (
      <g className="network-mesh-node-icon" transform="translate(23, 11.5)">
        <rect x="3" y="1" width="7" height="11" rx="1.6" />
        <path d="M5.7 10h1.6" />
      </g>
    );
  }
  return (
    <g className="network-mesh-node-icon" transform="translate(23, 11.5)">
      <circle cx="6.5" cy="6.5" r="5.2" />
      <path d="M1.5 6.5h10M6.5 1.3c1.6 1.7 1.6 8.7 0 10.4M6.5 1.3c-1.6 1.7-1.6 8.7 0 10.4" />
    </g>
  );
}

function edgeLabelWidth(text: string): number {
  const shortText = truncateGraphemes(text, 20);
  return Math.max(36, Math.round(shortText.length * 5.8 + 12));
}

/** Compact hairline label anchored on an edge landing segment (zero overlap). */
function EdgeLabel({
  x,
  y,
  text,
  state,
  dimmed,
}: {
  x: number;
  y: number;
  text: string;
  state: MeshRouteState;
  dimmed: boolean;
}) {
  const shortText = truncateGraphemes(text, 20);
  const boxW = edgeLabelWidth(shortText);
  const boxH = 16;
  return (
    <g className="network-mesh-edge-label" data-dimmed={dimmed || undefined}>
      <rect
        x={x - boxW / 2}
        y={y - boxH / 2}
        width={boxW}
        height={boxH}
        rx={4}
        className="network-mesh-edge-label-bg"
        data-state={state}
      />
      <text
        x={x}
        y={y + 3.3}
        textAnchor="middle"
        fontSize="10"
        fontWeight="500"
        className="network-mesh-edge-label-text"
        data-state={state}
      >
        {shortText}
      </text>
    </g>
  );
}

/**
 * Interactive 1:1 pan-and-zoom full-mesh topology canvas.
 * - `Ctrl + Wheel` (or trackpad pinch) zooms only the canvas around the cursor without zooming the app.
 * - Dragging empty canvas pans smoothly; floating controls offer Zoom out / Reset / Zoom in / Fit.
 * - Stopped/offline shares stay collapsed by default so duplicate stopped tunnels never crowd the map.
 * - Edge labels anchor on target landing segments with guaranteed vertical clearance (zero collisions).
 */
export function NetworkMeshCanvas({
  graph,
  selectedNodeId,
  onSelectNode,
  showAllShares = false,
}: NetworkMeshCanvasProps) {
  useLocale();
  const dotPatternId = useId();
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 680, height: 352 });
  const [showStopped, setShowStopped] = useState(false);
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

  const { computers, phones, shares, edges } = graph;
  const activeShares = shares.filter((share) => share.state !== "offline");
  const stoppedShares = shares.filter((share) => share.state === "offline");
  const includeStopped =
    showAllShares ||
    showStopped ||
    (selectedNodeId !== null && stoppedShares.some((share) => share.id === selectedNodeId));
  const visibleShares = includeStopped ? shares : activeShares;

  const computerIndex = new Map<string, number>();
  computers.forEach((computer, index) => computerIndex.set(computer.id, index));

  const peerEdges = edges.filter((edge) => edge.relation === "peer");
  const phoneEdges = edges.filter((edge) => edge.relation === "phone");
  const visibleShareIds = new Set(visibleShares.map((share) => share.id));
  const shareEdges = edges.filter(
    (edge) =>
      edge.relation === "share" &&
      (visibleShareIds.has(edge.toId) || visibleShareIds.has(edge.fromId)),
  );

  const nonAdjacentPeers: MeshEdge[] = [];
  const adjacentPeers: MeshEdge[] = [];
  for (const edge of peerEdges) {
    const a = computerIndex.get(edge.fromId);
    const b = computerIndex.get(edge.toId);
    if (a === undefined || b === undefined) continue;
    if (Math.abs(a - b) === 1) adjacentPeers.push(edge);
    else nonAdjacentPeers.push(edge);
  }

  const leftX =
    nonAdjacentPeers.length > 0
      ? BASE_LEFT_X + RAIL_CLEARANCE + nonAdjacentPeers.length * RAIL_STEP
      : BASE_LEFT_X;
  const rightX = leftX + NODE_W + MIDDLE_GUTTER;

  // Order phones by average index of connected computers so converging curves stay crossing-free.
  const orderedPhones: MeshPhoneNode[] = [...phones].sort((a, b) => {
    const avg = (phone: MeshPhoneNode) => {
      const indices = phone.hostLinks.map(
        (link) => computerIndex.get(`computer:${link.machineId}`) ?? 0,
      );
      return indices.length ? indices.reduce((s, v) => s + v, 0) / indices.length : 0;
    };
    return avg(a) - avg(b);
  });

  const orderedShares: MeshShareNode[] = [...visibleShares].sort(
    (a, b) =>
      (computerIndex.get(`computer:${a.machineId}`) ?? 0) -
      (computerIndex.get(`computer:${b.machineId}`) ?? 0),
  );

  const rightNodes: MeshNode[] = [...orderedPhones, ...orderedShares];
  const hasRightColumn = rightNodes.length > 0;

  const leftTotalH =
    computers.length > 0 ? computers.length * NODE_H + (computers.length - 1) * LEFT_GAP : 0;
  const rightTotalH =
    rightNodes.length > 0 ? rightNodes.length * NODE_H + (rightNodes.length - 1) * RIGHT_GAP : 0;
  const contentH = Math.max(leftTotalH, rightTotalH, NODE_H);
  const leftStartY = TOP_Y + Math.max(0, Math.round((rightTotalH - leftTotalH) / 2));
  const rightStartY = TOP_Y + Math.max(0, Math.round((leftTotalH - rightTotalH) / 2));

  const rects = new Map<string, NodeRect>();
  computers.forEach((computer, index) => {
    rects.set(computer.id, {
      x: leftX,
      y: leftStartY + index * (NODE_H + LEFT_GAP),
      w: NODE_W,
      h: NODE_H,
    });
  });
  rightNodes.forEach((node, index) => {
    rects.set(node.id, {
      x: rightX,
      y: rightStartY + index * (NODE_H + RIGHT_GAP),
      w: NODE_W,
      h: NODE_H,
    });
  });

  const contentWidth = hasRightColumn
    ? rightX + NODE_W + RIGHT_PAD
    : Math.max(460, leftX + NODE_W + 48);
  const contentHeight = TOP_Y + contentH + BOTTOM_PAD;

  const defaultCamera = fitCamera(viewport.width, viewport.height, contentWidth, contentHeight);
  const activeCamera = camera ?? defaultCamera;
  const cameraRef = useRef(activeCamera);
  cameraRef.current = activeCamera;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Tracks the canvas viewport size via the shared ResizeObserver so auto-fit centers the 1:1 mesh cleanly.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const sync = (width: number, height: number) => {
      if (width > 0 && height > 0) {
        setViewport((prev) =>
          Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
            ? prev
            : { width: Math.round(width), height: Math.round(height) },
        );
      }
    };
    const rect = el.getBoundingClientRect();
    sync(rect.width, rect.height);
    return observeResize(el, (entry) => {
      sync(entry.contentRect.width, entry.contentRect.height);
    });
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Captures non-passive Ctrl/Meta wheel events on the Flow viewport to zoom the mesh instead of zooming the entire app window.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      const bounds = el.getBoundingClientRect();
      const cursorX = event.clientX - bounds.left;
      const cursorY = event.clientY - bounds.top;
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setCamera((prev) => {
        const base = prev ?? cameraRef.current;
        const nextZoom = clampZoom(base.zoom * factor);
        if (nextZoom === base.zoom) return base;
        const ratio = nextZoom / base.zoom;
        return {
          zoom: nextZoom,
          panX: cursorX - (cursorX - base.panX) * ratio,
          panY: cursorY - (cursorY - base.panY) * ratio,
        };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  if (computers.length === 0 && phones.length === 0 && shares.length === 0) {
    return (
      <EmptyState
        context="panel"
        kind="empty"
        illustration={false}
        title={t("No network connections yet")}
        description={t(
          "Connect a computer, pair a phone, or create a share link to see your mesh.",
        )}
      />
    );
  }

  type CrossEdge = {
    edge: MeshEdge;
    computerId: string;
    rightId: string;
  };
  const crossEdges: CrossEdge[] = [];
  for (const edge of [...phoneEdges, ...shareEdges]) {
    const computerId = computerIndex.has(edge.fromId) ? edge.fromId : edge.toId;
    const rightId = computerId === edge.fromId ? edge.toId : edge.fromId;
    if (rects.has(computerId) && rects.has(rightId)) {
      crossEdges.push({ edge, computerId, rightId });
    }
  }

  const outPorts = new Map<string, CrossEdge[]>();
  const inPorts = new Map<string, CrossEdge[]>();
  for (const item of crossEdges) {
    const outList = outPorts.get(item.computerId) ?? [];
    outList.push(item);
    outPorts.set(item.computerId, outList);

    const inList = inPorts.get(item.rightId) ?? [];
    inList.push(item);
    inPorts.set(item.rightId, inList);
  }
  for (const list of outPorts.values()) {
    list.sort((a, b) => (rects.get(a.rightId)?.y ?? 0) - (rects.get(b.rightId)?.y ?? 0));
  }
  for (const list of inPorts.values()) {
    list.sort((a, b) => (rects.get(a.computerId)?.y ?? 0) - (rects.get(b.computerId)?.y ?? 0));
  }

  const portY = (rect: NodeRect, index: number, count: number) => {
    if (count <= 1) return rect.y + rect.h / 2;
    // Guarantees >= 22px separation for 2 incoming ports so 16px edge labels never touch.
    const pad = count === 2 ? 15 : 10;
    const span = Math.max(12, rect.h - pad * 2);
    return rect.y + pad + (span * index) / (count - 1);
  };

  const focus =
    selectedNodeId && Object.prototype.hasOwnProperty.call(graph.nodesById, selectedNodeId)
      ? focusedMeshSubgraph(graph, selectedNodeId)
      : null;
  const selectedNode = selectedNodeId ? graph.nodesById[selectedNodeId] : undefined;
  const selectedName = selectedNode
    ? selectedNode.kind === "share"
      ? selectedNode.title
      : selectedNode.name
    : undefined;

  const zoomBy = (delta: number) => {
    const cx = viewport.width / 2;
    const cy = viewport.height / 2;
    setCamera((prev) => {
      const base = prev ?? activeCamera;
      const nextZoom = clampZoom(base.zoom + delta);
      if (nextZoom === base.zoom) return base;
      const ratio = nextZoom / base.zoom;
      return {
        zoom: nextZoom,
        panX: cx - (cx - base.panX) * ratio,
        panY: cy - (cy - base.panY) * ratio,
      };
    });
  };

  const resetFit = () => setCamera(null);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as Element | null)?.closest("[data-node-id], .network-mesh-controls")) {
      return;
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      panX: activeCamera.panX,
      panY: activeCamera.panY,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPanning(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    setCamera({
      zoom: activeCamera.zoom,
      panX: drag.panX + dx,
      panY: drag.panY + dy,
    });
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const wasClick = !drag.moved;
    dragRef.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (wasClick && selectedNodeId) onSelectNode(null);
  };

  const handleNodeKeyDown = (event: KeyboardEvent<SVGGElement>, id: string) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      onSelectNode(selectedNodeId === id ? null : id);
    } else if (event.key === "Escape" && selectedNodeId) {
      event.preventDefault();
      event.stopPropagation();
      onSelectNode(null);
    }
  };

  const allRenderedNodes: MeshNode[] = [...computers, ...rightNodes];
  const zoomPercent = Math.round(activeCamera.zoom * 100);

  return (
    <div className="network-mesh-frame">
      <div
        ref={viewportRef}
        className="network-mesh-viewport"
        data-panning={panning || undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <svg
          role="region"
          aria-label={t("Network topology")}
          viewBox={`0 0 ${viewport.width} ${viewport.height}`}
          width={viewport.width}
          height={viewport.height}
          className="network-mesh-svg"
        >
          <defs>
            <pattern
              id={dotPatternId}
              width="18"
              height="18"
              patternUnits="userSpaceOnUse"
              patternTransform={`translate(${activeCamera.panX % 18} ${activeCamera.panY % 18})`}
            >
              <circle cx="1" cy="1" r="0.85" className="network-mesh-dot" />
            </pattern>
          </defs>

          <rect
            x="0"
            y="0"
            width={viewport.width}
            height={viewport.height}
            fill={`url(#${dotPatternId})`}
          />

          <g
            transform={`translate(${activeCamera.panX} ${activeCamera.panY}) scale(${activeCamera.zoom})`}
          >
            {/* Column captions */}
            <text
              x={leftX}
              y={20}
              fontSize="11"
              fontWeight="500"
              className="network-mesh-col-heading"
            >
              {t("Computers (mesh)")}
            </text>
            {hasRightColumn ? (
              <text
                x={rightX}
                y={20}
                fontSize="11"
                fontWeight="500"
                className="network-mesh-col-heading"
              >
                {t("Phones & public shares")}
              </text>
            ) : null}

            {/* 1. Adjacent computer-to-computer vertical peer channels */}
            {adjacentPeers.map((edge) => {
              const idxA = computerIndex.get(edge.fromId) ?? 0;
              const idxB = computerIndex.get(edge.toId) ?? 0;
              const topId = idxA < idxB ? edge.fromId : edge.toId;
              const bottomId = idxA < idxB ? edge.toId : edge.fromId;
              const topRect = rects.get(topId);
              const bottomRect = rects.get(bottomId);
              if (!topRect || !bottomRect) return null;

              const channels = parallelPeerRoutes(edge);
              const dimmed = Boolean(focus && !focus.edgeIds.has(edge.id));
              const y1 = topRect.y + topRect.h;
              const y2 = bottomRect.y;
              const midY = (y1 + y2) / 2;

              return (
                <g key={edge.id} data-edge-id={edge.id}>
                  {channels.map((route, channelIdx) => {
                    const x =
                      channels.length === 1
                        ? topRect.x + topRect.w * 0.5
                        : topRect.x + topRect.w * (channelIdx === 0 ? 0.3 : 0.7);
                    return (
                      <g key={route.id}>
                        <line
                          x1={x}
                          y1={y1}
                          x2={x}
                          y2={y2}
                          className="network-mesh-edge"
                          data-state={route.state}
                          data-dimmed={dimmed || undefined}
                        />
                        <EdgeLabel
                          x={x}
                          y={midY}
                          text={route.label}
                          state={route.state}
                          dimmed={dimmed}
                        />
                      </g>
                    );
                  })}
                </g>
              );
            })}

            {/* 2. Non-adjacent computer-to-computer outer-left rounded rails */}
            {nonAdjacentPeers.map((edge, railIdx) => {
              const idxA = computerIndex.get(edge.fromId) ?? 0;
              const idxB = computerIndex.get(edge.toId) ?? 0;
              const topRect = rects.get(idxA < idxB ? edge.fromId : edge.toId);
              const bottomRect = rects.get(idxA < idxB ? edge.toId : edge.fromId);
              if (!topRect || !bottomRect) return null;

              const dimmed = Boolean(focus && !focus.edgeIds.has(edge.id));
              const railX = leftX - 22 - railIdx * RAIL_STEP;
              const yTop = topRect.y + topRect.h * 0.5;
              const yBot = bottomRect.y + bottomRect.h * 0.5;
              const r = 9;
              const path = [
                `M ${leftX} ${yTop}`,
                `H ${railX + r}`,
                `Q ${railX} ${yTop} ${railX} ${yTop + r}`,
                `V ${yBot - r}`,
                `Q ${railX} ${yBot} ${railX + r} ${yBot}`,
                `H ${leftX}`,
              ].join(" ");
              const labelText = edge.secondaryLabel
                ? `${edge.primaryLabel} · ${edge.secondaryLabel}`
                : edge.primaryLabel;

              return (
                <g key={edge.id} data-edge-id={edge.id}>
                  <path
                    d={path}
                    className="network-mesh-edge"
                    data-state={edge.primaryState}
                    data-dimmed={dimmed || undefined}
                  />
                  <EdgeLabel
                    x={railX}
                    y={(yTop + yBot) / 2}
                    text={labelText}
                    state={edge.primaryState}
                    dimmed={dimmed}
                  />
                </g>
              );
            })}

            {/* 3. Computer -> Phone and Computer -> Share curves with target-anchored zero-overlap labels */}
            {crossEdges.map((item) => {
              const { edge, computerId, rightId } = item;
              const compRect = rects.get(computerId);
              const rightRect = rects.get(rightId);
              if (!compRect || !rightRect) return null;

              const outList = outPorts.get(computerId) ?? [item];
              const inList = inPorts.get(rightId) ?? [item];
              const outIdx = outList.indexOf(item);
              const inIdx = inList.indexOf(item);

              const x1 = compRect.x + compRect.w;
              const y1 = portY(compRect, outIdx, outList.length);
              const x2 = rightRect.x;
              const y2 = portY(rightRect, inIdx, inList.length);

              const labelText = edge.secondaryLabel
                ? `${edge.primaryLabel} · ${edge.secondaryLabel}`
                : edge.primaryLabel;
              const boxW = edgeLabelWidth(labelText);
              const leadIn = 12;
              const labelCenterX = x2 - leadIn - boxW / 2;
              const curveEndX = Math.max(x1 + 24, x2 - leadIn - boxW - 8);
              const curveSpan = Math.max(24, curveEndX - x1);
              const cx1 = x1 + curveSpan * 0.55;
              const cx2 = curveEndX - curveSpan * 0.35;
              const path = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${curveEndX} ${y2} L ${x2} ${y2}`;
              const dimmed = Boolean(focus && !focus.edgeIds.has(edge.id));

              return (
                <g key={edge.id} data-edge-id={edge.id}>
                  <path
                    d={path}
                    className="network-mesh-edge"
                    data-state={edge.primaryState}
                    data-dimmed={dimmed || undefined}
                  />
                  <circle
                    cx={x1}
                    cy={y1}
                    r={2.75}
                    className="network-mesh-port"
                    data-state={edge.primaryState}
                    data-dimmed={dimmed || undefined}
                  />
                  <circle
                    cx={x2}
                    cy={y2}
                    r={2.75}
                    className="network-mesh-port"
                    data-state={edge.primaryState}
                    data-dimmed={dimmed || undefined}
                  />
                  <EdgeLabel
                    x={labelCenterX}
                    y={y2}
                    text={labelText}
                    state={edge.primaryState}
                    dimmed={dimmed}
                  />
                </g>
              );
            })}

            {/* 4. Compact 2-line collision-free interactive node cards */}
            {allRenderedNodes.map((node) => {
              const rect = rects.get(node.id);
              if (!rect) return null;
              const state = nodeState(node);
              const isSelected = selectedNodeId === node.id;
              const dimmed = Boolean(focus && !focus.nodeIds.has(node.id));
              const title = truncateGraphemes(node.kind === "share" ? node.title : node.name, 26);
              const meta = truncateGraphemes(nodeMetaLine(node), 32);

              return (
                <g
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={nodeAriaLabel(node)}
                  data-node-id={node.id}
                  data-node-kind={node.kind}
                  data-state={state}
                  data-selected={isSelected || undefined}
                  data-dimmed={dimmed || undefined}
                  className="network-mesh-node"
                  transform={`translate(${rect.x}, ${rect.y})`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelectNode(isSelected ? null : node.id);
                  }}
                  onKeyDown={(event) => handleNodeKeyDown(event, node.id)}
                >
                  <rect
                    x={0}
                    y={0}
                    width={rect.w}
                    height={rect.h}
                    rx={8}
                    ry={8}
                    className="network-mesh-node-box"
                  />
                  <circle
                    cx={13}
                    cy={18.5}
                    r={3.2}
                    className="network-mesh-node-dot"
                    data-state={state}
                  />
                  <NodeGlyph
                    kind={node.kind}
                    isLocal={node.kind === "computer" ? node.isLocal : undefined}
                    targetKind={node.kind === "share" ? node.targetKind : undefined}
                  />
                  <text
                    x={42}
                    y={22}
                    fontSize="12"
                    fontWeight="500"
                    className="network-mesh-node-title"
                  >
                    {title}
                  </text>
                  <text
                    x={13}
                    y={40}
                    fontSize="11"
                    fontWeight="400"
                    className="network-mesh-node-meta"
                  >
                    {meta}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        {/* Floating pan/zoom controls */}
        <div className="network-mesh-controls">
          <Surface variant="card" padding="none">
            <div className="network-mesh-controls-row">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                iconOnly
                label={t("Zoom out")}
                onClick={() => zoomBy(-ZOOM_STEP)}
              >
                <Minus aria-hidden="true" className="icon-xs" />
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                label={t("Reset zoom")}
                onClick={resetFit}
              >
                {`${zoomPercent}%`}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                iconOnly
                label={t("Zoom in")}
                onClick={() => zoomBy(ZOOM_STEP)}
              >
                <Plus aria-hidden="true" className="icon-xs" />
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                iconOnly
                label={t("Fit view")}
                onClick={resetFit}
              >
                <Maximize2 aria-hidden="true" className="icon-xs" />
              </Button>
            </div>
          </Surface>
        </div>
      </div>

      <Divider />

      <div className="network-mesh-legend">
        <div
          role="group"
          className="network-mesh-legend-items"
          aria-label={t("Connection state legend")}
        >
          {(
            [
              { state: "active", label: t("In use") },
              { state: "standby", label: t("Standby") },
              { state: "public", label: t("Public") },
              { state: "offline", label: t("Offline") },
              { state: "blocked", label: t("Blocked") },
            ] as const
          ).map((item) => (
            <span key={item.state} className="network-mesh-legend-item">
              <svg aria-hidden="true" viewBox="0 0 18 8" className="network-mesh-legend-swatch">
                <line
                  x1="1"
                  y1="4"
                  x2="17"
                  y2="4"
                  className="network-mesh-edge"
                  data-state={item.state}
                />
              </svg>
              <Text size="caption" tone="muted">
                {item.label}
              </Text>
            </span>
          ))}
        </div>

        <div className="network-mesh-legend-hint">
          {stoppedShares.length > 0 && !showAllShares ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="shrink-0"
              onClick={() => setShowStopped((current) => !current)}
            >
              {includeStopped
                ? t("Hide stopped")
                : t("Show {p0} stopped", { p0: stoppedShares.length })}
            </Button>
          ) : null}
          <Text size="caption" tone="muted">
            {selectedName
              ? t("Focused on {p0} · Click empty canvas to show all", { p0: selectedName })
              : t("Drag to pan · Ctrl + scroll to zoom")}
          </Text>
          {selectedNodeId ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="shrink-0"
              onClick={() => onSelectNode(null)}
            >
              {t("Show all")}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
