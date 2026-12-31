import {
  GRAPH_DUST,
  GRAPH_DUST_WORLD_SCALE,
  GRAPH_FOCUS_BLUR,
  GRAPH_MAX_NODES_DEFAULT,
  GRAPH_MODE_WANDER,
  GRAPH_TAU,
  pickGraphNode,
  projectVisiblePoints,
} from "./layout";
import type { ProjectOptions } from "./layout";
import { buildGraphPalette, createGlowSprite, mixRgb, rgb } from "./palette";
import { graphNodeLabel } from "./archived";
import type { DrawState, GraphPalette, GraphViewData, ThemeName, VisiblePoint } from "./types";

/**
 * Canvas renderer for the unified link graph.
 *
 * One renderer serves every view: opaque palette colours flattened against the
 * canvas surface, thin gradient edges with sparse glints, blue halos for hot
 * nodes, 81 camera-relative dust motes, a single 6px depth-of-field rule for
 * hover / keyboard focus / selection, and canvas-drawn labels with collision
 * rejection. The visible set is cull-capped by the configured node limit
 * (default 200): 经典星团 uses its 420-unit sphere, 无界漫游 uses the window.
 */
export class GraphEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly onRenderedCount: (count: number) => void;
  private palette: GraphPalette;
  private glowSprite: HTMLCanvasElement | null = null;
  private blurCanvas: HTMLCanvasElement | null = null;
  private visiblePoints: VisiblePoint[] = [];
  private renderedCount = -1;

  constructor(canvas: HTMLCanvasElement, onRenderedCount: (count: number) => void) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onRenderedCount = onRenderedCount;
    this.palette = buildGraphPalette("light", {});
  }

  /** Read the live theme tokens; called on mount and whenever data-theme changes. */
  setTheme(theme: ThemeName): void {
    const root = getComputedStyle(document.documentElement);
    this.palette = buildGraphPalette(theme, {
      textSoft: root.getPropertyValue("--text-soft"),
      background: root.getPropertyValue("--tab-active-bg"),
      fontUi: root.getPropertyValue("--font-ui"),
      text2xs: root.getPropertyValue("--text-2xs"),
    });
    this.glowSprite = null;
  }

  /** Screen-space picking against the last drawn frame (CSS pixels). */
  hitTest(x: number, y: number): VisiblePoint | null {
    return pickGraphNode(this.visiblePoints, x, y);
  }

  /** Node ids actually drawn in the latest frame (respects the node cap). */
  visibleNodeIds(): Set<string> {
    return new Set(this.visiblePoints.map((point) => point.node.id));
  }

  dispose(): void {
    this.visiblePoints = [];
    this.blurCanvas = null;
    this.glowSprite = null;
  }

  draw(view: GraphViewData, coords: Float32Array, state: DrawState): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const width = state.width;
    const height = state.height;
    if (width < 2 || height < 2) return;
    const dpr = Math.min(2, Math.max(1, state.dpr || 1));
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.filter = "none";
    ctx.clearRect(0, 0, width, height);

    const palette = this.palette;
    if (!this.glowSprite) this.glowSprite = createGlowSprite(palette);
    const glowSprite = this.glowSprite;

    const projectOptions: ProjectOptions = {
      width,
      height,
      yaw: state.yaw,
      pitch: state.pitch,
      zoom: state.zoom,
      cam: state.cam,
      mode: state.mode,
      priorityIds: [state.selectedId, state.keyId, state.hoverId].filter(Boolean),
    };
    const points = projectVisiblePoints(view, coords, projectOptions, state.maxNodes ?? GRAPH_MAX_NODES_DEFAULT);
    this.visiblePoints = points;
    if (this.renderedCount !== points.length) {
      this.renderedCount = points.length;
      this.onRenderedCount(points.length);
    }
    if (!points.length) {
      // Keep the ambient dust layer visible even when no node lands in view.
      this.drawDust(ctx, state, palette);
      return;
    }

    const hoverId = state.hoverId;
    const keyId = state.keyId;
    const selectedId = state.selectedId;
    const focusId = hoverId || keyId || selectedId;
    const blurActive = Boolean(focusId);

    const neighborsOf = (nodeIndex: number): number[] => {
      const result: number[] = [];
      const edgeA = view.edgeA;
      const edgeB = view.edgeB;
      for (let edge = 0; edge < edgeA.length; edge += 1) {
        if (edgeA[edge] === nodeIndex) result.push(edgeB[edge]);
        else if (edgeB[edge] === nodeIndex) result.push(edgeA[edge]);
      }
      return result;
    };

    // One depth-of-field rule for hover, keyboard focus and selection: the
    // focused node and its direct neighbours stay sharp; when another node is
    // selected, that node's own group stays sharp too (union).
    let crispIndexes: Set<number> | null = null;
    let focusNeighborIndexes: number[] = [];
    if (blurActive) {
      crispIndexes = new Set<number>();
      const focusIndex = view.indexById.get(focusId);
      if (focusIndex !== undefined) {
        crispIndexes.add(focusIndex);
        focusNeighborIndexes = neighborsOf(focusIndex);
        for (const neighbor of focusNeighborIndexes) crispIndexes.add(neighbor);
      }
      if (selectedId && selectedId !== focusId) {
        const selectedIndex = view.indexById.get(selectedId);
        if (selectedIndex !== undefined) {
          crispIndexes.add(selectedIndex);
          for (const neighbor of neighborsOf(selectedIndex)) crispIndexes.add(neighbor);
        }
      }
    }
    const crisp = (nodeIndex: number): boolean => !blurActive || Boolean(crispIndexes && crispIndexes.has(nodeIndex));
    const crispPoints = blurActive ? points.filter((point) => crisp(point.index)) : points;

    const drawHalos = (target: CanvasRenderingContext2D, list: readonly VisiblePoint[]): void => {
      if (!glowSprite) return;
      const haloPoints = list
        .filter((point) => (blurActive ? crisp(point.index) : true))
        .filter(
          (point) =>
            !point.node.archived &&
            ((point.node.degree || 0) >= 4 ||
              point.node.id === focusId ||
              point.node.id === selectedId ||
              point.node.isFocus),
        )
        .sort((a, b) => (a.node.degree || 0) - (b.node.degree || 0) || b.depth - a.depth);
      for (const point of haloPoints) {
        const halo = point.radius * 4;
        target.drawImage(glowSprite, point.x - halo, point.y - halo, halo * 2, halo * 2);
      }
    };

    const drawEdges = (
      target: CanvasRenderingContext2D,
      list: readonly VisiblePoint[],
      includeEdge: ((aIndex: number, bIndex: number, visible: Map<number, VisiblePoint>) => boolean) | null,
      includeActive: boolean,
      withFlows: boolean,
    ): void => {
      const visible = new Map<number, VisiblePoint>();
      for (const point of list) visible.set(point.index, point);
      const lightFactor = palette.light ? 0.92 : 1;
      const flows: Array<{ from: VisiblePoint; to: VisiblePoint; index: number; active: boolean; perspective: number }> = [];
      target.globalAlpha = 1;
      const edgeA = view.edgeA;
      const edgeB = view.edgeB;
      for (let index = 0; index < edgeA.length; index += 1) {
        const aIndex = edgeA[index];
        const bIndex = edgeB[index];
        if (includeEdge && !includeEdge(aIndex, bIndex, visible)) continue;
        const from = visible.get(aIndex);
        const to = visible.get(bIndex);
        if (!from || !to) continue;
        const brokenEdge = Boolean(from.node.broken || to.node.broken);
        const active = Boolean(includeActive && focusId && (from.node.id === focusId || to.node.id === focusId));
        const dimmed = Boolean(focusId) && !active;
        const perspective = Math.min(1.12, Math.max(0.72, (from.perspective + to.perspective) / 2));
        const brokenAlpha = brokenEdge ? 0.78 : 1;
        const startAlpha = (focusId ? (active ? 0.56 : 0.035) : 0.25) * perspective * lightFactor * brokenAlpha;
        const endAlpha = (focusId ? (active ? 0.22 : 0.02) : 0.08) * perspective * lightFactor * brokenAlpha;
        const gradient = target.createLinearGradient(from.x, from.y, to.x, to.y);
        gradient.addColorStop(0, rgb(mixRgb(palette.background, palette.edge, startAlpha)));
        gradient.addColorStop(1, rgb(mixRgb(palette.background, palette.edge, endAlpha)));
        target.beginPath();
        target.moveTo(from.x, from.y);
        target.lineTo(to.x, to.y);
        target.strokeStyle = gradient;
        target.lineWidth = active ? 1.25 : 1;
        if (brokenEdge) target.setLineDash([4, 3.5]);
        target.stroke();
        if (brokenEdge) target.setLineDash([]);
        if (dimmed || brokenEdge) continue;
        if (withFlows && (active || index % 9 === 0) && flows.length < 150) {
          flows.push({ from, to, index, active, perspective });
        }
      }
      for (const flow of flows) {
        const progress = (((state.animTime * 1000) / 2500 + flow.index * 0.137) % 1 + 1) % 1;
        const fx = flow.from.x + (flow.to.x - flow.from.x) * progress;
        const fy = flow.from.y + (flow.to.y - flow.from.y) * progress;
        const alpha = (flow.active ? 0.88 : 0.5) * flow.perspective;
        target.beginPath();
        target.arc(fx, fy, flow.active ? 1.85 : 1.15, 0, GRAPH_TAU);
        target.fillStyle = rgb(mixRgb(palette.background, palette.ink, alpha));
        target.fill();
      }
    };

    const drawNodes = (target: CanvasRenderingContext2D, list: readonly VisiblePoint[], mutedAll: boolean): void => {
      for (const point of list) {
        const node = point.node;
        const selected = node.id === selectedId;
        const active = node.id === focusId;
        const degree = node.degree || 0;
        const muted = mutedAll || degree === 0;
        if (node.broken) {
          target.beginPath();
          target.arc(point.x, point.y, point.radius, 0, GRAPH_TAU);
          target.fillStyle = rgb(palette.background);
          target.fill();
          target.beginPath();
          target.arc(point.x, point.y, point.radius, 0, GRAPH_TAU);
          target.strokeStyle = rgb(mutedAll ? palette.dotIsolated : palette.dotIdle);
          target.lineWidth = Math.max(1, 1.25 * point.s);
          target.setLineDash([2.5 * point.s, 2 * point.s]);
          target.stroke();
          target.setLineDash([]);
          continue;
        }
        if (node.archived) {
          // Archived notes remain in the graph so their links resolve, but a
          // hollow solid ring plus the muted "已归档 ·" label distinguishes
          // them from active solid dots and from dashed unresolved references.
          target.beginPath();
          target.arc(point.x, point.y, point.radius, 0, GRAPH_TAU);
          target.fillStyle = rgb(palette.background);
          target.fill();
          target.beginPath();
          target.arc(point.x, point.y, point.radius, 0, GRAPH_TAU);
          target.strokeStyle = rgb(palette.labelSoft);
          target.lineWidth = Math.max(1.15, 1.45 * point.s);
          target.stroke();
          continue;
        }
        target.beginPath();
        target.arc(point.x, point.y, point.radius, 0, GRAPH_TAU);
        target.fillStyle = rgb(muted ? palette.dotIsolated : active || selected ? palette.dotActive : palette.dotIdle);
        target.fill();
        if (degree === 0) {
          target.beginPath();
          target.arc(point.x, point.y, point.radius + 2.8 * point.s, 0, GRAPH_TAU);
          target.strokeStyle = rgb(palette.ringMuted);
          target.lineWidth = 0.8;
          target.stroke();
        }
      }
    };

    if (blurActive && crispIndexes) {
      // Pass 1: opaque blurred backdrop (non-focus nodes, halos and defocused
      // edges), composited back with a single 6px blur filter.
      const blurCanvas = this.blurCanvas || (this.blurCanvas = document.createElement("canvas"));
      if (blurCanvas.width !== pixelWidth || blurCanvas.height !== pixelHeight) {
        blurCanvas.width = pixelWidth;
        blurCanvas.height = pixelHeight;
      }
      const bctx = blurCanvas.getContext("2d");
      if (bctx) {
        bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        bctx.globalAlpha = 1;
        bctx.filter = "none";
        bctx.fillStyle = rgb(palette.background);
        bctx.fillRect(0, 0, width, height);
        drawHalos(bctx, points);
        drawEdges(
          bctx,
          points,
          (aIndex, bIndex, visible) => {
            const a = visible.get(aIndex);
            const b = visible.get(bIndex);
            if (!a || !b) return false;
            return !(crisp(a.index) && crisp(b.index));
          },
          false,
          false,
        );
        drawNodes(bctx, points.filter((point) => !crisp(point.index)), true);
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.filter = `blur(${GRAPH_FOCUS_BLUR}px)`;
        ctx.drawImage(blurCanvas, 0, 0, width, height);
        ctx.restore();
        ctx.globalAlpha = 1;
        ctx.filter = "none";
      }
    }

    // Camera-relative ambient dust sits behind every graph mark, in every
    // view, on the solid layer above the blurred backdrop.
    this.drawDust(ctx, state, palette);

    // Pass 2: crisp foreground (whole scene when nothing is focused).
    ctx.globalAlpha = 1;
    if (!blurActive) drawHalos(ctx, crispPoints);
    drawEdges(ctx, crispPoints, null, true, true);
    drawNodes(ctx, crispPoints, false);
    ctx.globalAlpha = 1;

    const visibleMap = new Map<string, VisiblePoint>();
    for (const point of points) visibleMap.set(point.node.id, point);

    if (focusId) {
      const labelPoints: VisiblePoint[] = [];
      const focusPoint = visibleMap.get(focusId);
      if (focusPoint) labelPoints.push(focusPoint);
      for (const neighborIndex of focusNeighborIndexes) {
        if (labelPoints.length >= 21) break;
        const point = visibleMap.get(view.nodes[neighborIndex].id);
        if (point && !labelPoints.includes(point)) labelPoints.push(point);
      }
      const selectedPoint = selectedId ? visibleMap.get(selectedId) : undefined;
      if (selectedPoint && !labelPoints.includes(selectedPoint) && labelPoints.length < 22) {
        labelPoints.push(selectedPoint);
      }
      this.drawLabels(ctx, labelPoints, focusId, width, height, selectedId);
    } else {
      const labelAll = view.totalNodes <= 60;
      const topPoints = points
        .filter((point) => labelAll || point.node.isHot || point.node.isFocus)
        .slice()
        .sort((a, b) => (b.node.degree || 0) - (a.node.degree || 0) || b.depth - a.depth)
        .slice(0, labelAll ? 60 : 18);
      const currentPoint = points.find((point) => point.node.isFocus);
      if (currentPoint && !topPoints.includes(currentPoint)) {
        topPoints.pop();
        topPoints.push(currentPoint);
      }
      this.drawLabels(ctx, topPoints, focusId, width, height, selectedId);
    }

    // Rings sit above nodes and labels.
    const selectedPoint = selectedId ? visibleMap.get(selectedId) : undefined;
    if (selectedPoint) {
      ctx.beginPath();
      ctx.arc(selectedPoint.x, selectedPoint.y, selectedPoint.radius + 7.2, 0, GRAPH_TAU);
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = rgb(palette.ringSelected);
      ctx.stroke();
    }
    const focusPoint = focusId ? visibleMap.get(focusId) : undefined;
    if (focusPoint && focusId !== selectedId) {
      ctx.beginPath();
      ctx.arc(focusPoint.x, focusPoint.y, focusPoint.radius + 6.4, 0, GRAPH_TAU);
      ctx.lineWidth = 1;
      ctx.strokeStyle = rgb(palette.ringFocus);
      ctx.stroke();
    }
  }

  private drawLabels(
    ctx: CanvasRenderingContext2D,
    labelPoints: readonly VisiblePoint[],
    focusId: string,
    width: number,
    height: number,
    selectedId: string,
  ): void {
    if (!labelPoints.length) return;
    const palette = this.palette;
    const selected = selectedId || "";
    const strongFor = (point: VisiblePoint): boolean =>
      point.node.id === focusId || point.node.id === selected || point.node.isFocus;
    const byPriority = labelPoints.slice().sort(
      (a, b) =>
        Number(strongFor(b)) - Number(strongFor(a)) ||
        (b.node.degree || 0) - (a.node.degree || 0) ||
        (a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0),
    );
    const placed: Array<{ left: number; right: number; top: number; bottom: number }> = [];
    const chosen: Array<{
      point: VisiblePoint;
      strong: boolean;
      label: string;
      maxWidth: number;
      labelY: number;
    }> = [];
    const lineHeight = palette.labelSize * 1.45;
    // While the bottom-centre gesture hint is visible, keep ordinary landmark
    // labels out of its band so canvas text and DOM chrome never overlap.
    // Strong labels (current / focused / selected / hovered) still take priority.
    const hintReserved = !selectedId;
    const hintBand =
      hintReserved && height > 100
        ? { left: width / 2 - 190, right: width / 2 + 190, top: height - 48, bottom: height - 12 }
        : null;
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = rgb(palette.background);
    for (const point of byPriority) {
      const strong = strongFor(point);
      ctx.font = `${strong ? 500 : 400} ${palette.labelSize}px ${palette.labelFont}`;
      const label = graphNodeLabel(point.node.title, point.node.archived);
      const maxWidth = point.node.archived ? 220 : 180;
      const textWidth = Math.min(maxWidth, ctx.measureText(label).width);
      const centerX = point.x;
      const labelY = point.y + point.radius + 4;
      const left = centerX - textWidth / 2 - 5;
      const right = centerX + textWidth / 2 + 5;
      const top = labelY - 2;
      const bottom = labelY + lineHeight + 1;
      if (left < 2 || right > width - 2 || top < 2 || bottom > height - 2) continue;
      if (
        hintBand &&
        !strong &&
        left < hintBand.right &&
        right > hintBand.left &&
        top < hintBand.bottom &&
        bottom > hintBand.top
      ) {
        continue;
      }
      if (
        !strong &&
        placed.some((box) => left < box.right && right > box.left && top < box.bottom && bottom > box.top)
      ) {
        continue;
      }
      placed.push({ left, right, top, bottom });
      chosen.push({ point, strong, label, maxWidth, labelY });
    }
    // Strong labels are painted last so they sit above their neighbours.
    chosen.sort((a, b) => Number(a.strong) - Number(b.strong));
    for (const item of chosen) {
      ctx.font = `${item.strong ? 500 : 400} ${palette.labelSize}px ${palette.labelFont}`;
      ctx.fillStyle = rgb(
        item.strong && !item.point.node.archived ? palette.text : palette.labelSoft,
      );
      ctx.strokeText(item.label, item.point.x, item.labelY, item.maxWidth);
      ctx.fillText(item.label, item.point.x, item.labelY, item.maxWidth);
    }
    ctx.restore();
  }

  private drawDust(ctx: CanvasRenderingContext2D, state: DrawState, palette: GraphPalette): void {
    const width = state.width;
    const height = state.height;
    const cy = Math.cos(state.yaw);
    const sy = Math.sin(state.yaw);
    const cx = Math.cos(state.pitch);
    const sx = Math.sin(state.pitch);
    const base = (Math.min(width, height) / 800) * state.zoom;
    const motion = state.mode === GRAPH_MODE_WANDER && !state.reducedMotion;
    for (const dust of GRAPH_DUST) {
      const phase = motion ? dust.phase + state.dustTime * dust.speed : 0;
      const drift = motion ? dust.drift : 0;
      const pulse = motion ? Math.sin(phase * dust.breath) : 0;
      const breath = 1 + 0.08 * pulse;
      const dx = dust.x * GRAPH_DUST_WORLD_SCALE + (motion ? Math.cos(phase) * drift : 0);
      const dy = dust.y * GRAPH_DUST_WORLD_SCALE + (motion ? Math.sin(phase * 0.83 + dust.phase * 0.6) * drift * 0.8 : 0);
      const dz = dust.z * GRAPH_DUST_WORLD_SCALE + (motion ? Math.sin(phase * 0.61 + 1.1) * drift * 0.7 : 0);
      const x1 = dx * cy + dz * sy;
      const z1 = dz * cy - dx * sy;
      const y2 = dy * cx - z1 * sx;
      const z2 = dy * sx + z1 * cx;
      const perspective = 1 / Math.max(0.35, 1 + (z2 / GRAPH_DUST_WORLD_SCALE) * 0.16);
      const s = perspective * base;
      const px = width / 2 + x1 * s;
      const py = height / 2 + y2 * s;
      if (px < -8 || px > width + 8 || py < -8 || py > height + 8) continue;
      const depth = Math.min(1, Math.max(0.38, perspective * 0.82));
      ctx.beginPath();
      ctx.arc(px, py, dust.size * (0.72 + perspective * 0.28) * breath, 0, GRAPH_TAU);
      ctx.fillStyle = rgb(mixRgb(palette.background, palette.ink, Math.min(0.32, dust.alpha * depth * (motion ? 1 + 0.18 * pulse : 1))));
      ctx.fill();
    }
  }
}
