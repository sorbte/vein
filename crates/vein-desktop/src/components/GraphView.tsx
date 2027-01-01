import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ChangeEvent as ReactChangeEvent,
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import { Icon } from "./Icon";
import { useI18n } from "../i18n";
import type { Note } from "../data/workspace";
import type { BackendLinkGraph } from "../lib/backend";
import {
  buildGraphDataset,
  buildGraphDatasetFromLinkGraph,
  buildGraphViewData,
  neighborIds,
  visibleNodeDegree,
} from "../graph/dataset";
import {
  GRAPH_INITIAL_PITCH,
  GRAPH_INITIAL_YAW,
  GRAPH_MAX_NODES_DEFAULT,
  GRAPH_TAU,
  GRAPH_ZOOM_MAX,
  GRAPH_ZOOM_MIN,
  GRAPH_ZOOM_STEP,
  clampPitch,
  clampZoom,
  getCoords,
  homeCamera,
  normalizeGraphMode,
  normalizeGraphMaxNodes,
  panCamera,
} from "../graph/layout";
import { findGraphNodeByQuery } from "../graph/search";
import {
  graphArchivedSummary,
  graphNodeDisplayName,
} from "../graph/archived";
import { GraphEngine } from "../graph/engine";
import type {
  CameraState,
  DrawState,
  GraphPreferences,
  GraphNode,
  GraphNodeKind,
  GraphViewData,
  ThemeName,
} from "../graph/types";
import "../styles/graph.css";

interface GraphViewProps {
  notes: Record<string, Note>;
  archivedNotes?: Record<string, Note>;
  /** Core link graph fetched on demand; absent keeps the demo/in-memory graph. */
  linkGraph?: BackendLinkGraph | null;
  activeNoteId: string | null;
  onOpenNote: (id: string) => void;
  preferences?: GraphPreferences;
  onPreferencesChange?: (preferences: GraphPreferences) => void;
  /** Immersive graph fullscreen; App owns the root class and native window state. */
  fullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
}

interface FlyTarget {
  x: number;
  y: number;
  z: number;
}

interface GraphRuntime {
  yaw: number;
  pitch: number;
  zoom: number;
  cam: CameraState;
  homeCam: CameraState;
  fly: FlyTarget | null;
  hoverId: string;
  keyId: string;
  dragging: boolean;
  dragMoved: boolean;
  pointerId: number | null;
  lastX: number;
  lastY: number;
  panning: boolean;
  animTime: number;
  dustTime: number;
  lastFrame: number;
  coords: Float32Array | null;
  cameraKey: string;
  size: { width: number; height: number };
  reducedMotion: boolean;
  engine: GraphEngine | null;
}

function createRuntime(): GraphRuntime {
  return {
    yaw: GRAPH_INITIAL_YAW,
    pitch: GRAPH_INITIAL_PITCH,
    zoom: 1,
    cam: { x: 0, y: 0, z: 0 },
    homeCam: { x: 0, y: 0, z: 0 },
    fly: null,
    hoverId: "",
    keyId: "",
    dragging: false,
    dragMoved: false,
    pointerId: null,
    lastX: 0,
    lastY: 0,
    panning: false,
    animTime: 0,
    dustTime: 0,
    lastFrame: 0,
    coords: null,
    cameraKey: "",
    size: { width: 0, height: 0 },
    reducedMotion: false,
    engine: null,
  };
}

const KIND_LABEL: Record<GraphNodeKind, string> = {
  knowledge: "知识",
  project: "项目",
  log: "日志",
  unresolved: "未解析引用",
};

function visibleKeyboardOrder(runtime: GraphRuntime, currentView: GraphViewData): string[] {
  const visible = runtime.engine?.visibleNodeIds();
  if (!visible || visible.size === 0) return currentView.keyboardOrder;
  return currentView.keyboardOrder.filter((id) => visible.has(id));
}

function roleLabel(node: GraphNode): string {
  if (node.isFocus) return "当前笔记";
  if (node.broken) return "未解析引用";
  if (node.archived) return "已归档";
  return node.isolated ? "孤立节点" : "相连节点";
}

const NON_GRAPH_SELECTOR =
  "button, input, textarea, select, a, .graph-topbar, .graph-inspector, .graph-options-menu, .graph-zoom, .graph-hint, .graph-empty, .graph-search";

/**
 * Link graph page: a single Canvas-rendered 3D star map over the real
 * workspace notes and their actual wikilinks/backlinks (active + archived).
 * Unresolved references are ghost nodes that can be hidden with the real
 * "显示断链/未解析引用" switch. With a handful of notes every node and label is
 * visible; larger libraries use the same engine with scalable real layouts.
 * Display/filter preferences (including the node limit) are persisted by the
 * app to runtime settings. The layout is always the fixed free-chain layout.
 */
export function GraphView({
  notes,
  archivedNotes,
  linkGraph,
  activeNoteId,
  onOpenNote,
  preferences,
  onPreferencesChange,
  fullscreen = false,
  onFullscreenChange,
}: GraphViewProps) {
  const { locale, t } = useI18n();
  const [showIsolated, setShowIsolated] = useState(preferences?.showIsolated ?? true);
  const [showBroken, setShowBroken] = useState(preferences?.showBroken ?? true);
  const maxNodes = normalizeGraphMaxNodes(preferences?.maxNodes ?? GRAPH_MAX_NODES_DEFAULT);
  const mode = normalizeGraphMode(preferences?.mode ?? "classic");
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searchStatus, setSearchStatus] = useState("");
  const [searchInvalid, setSearchInvalid] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [renderedCount, setRenderedCount] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [announcement, setAnnouncement] = useState("");

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const searchFormRef = useRef<HTMLFormElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const optionsButtonRef = useRef<HTMLButtonElement>(null);
  const optionsMenuRef = useRef<HTMLDivElement>(null);

  const runtimeRef = useRef<GraphRuntime | null>(null);
  if (!runtimeRef.current) runtimeRef.current = createRuntime();

  const focusSearchOnOpenRef = useRef(false);
  const pendingSelectRef = useRef<string | null>(null);

  const dataset = useMemo(
    () =>
      linkGraph
        ? buildGraphDatasetFromLinkGraph(notes, archivedNotes ?? {}, linkGraph)
        : buildGraphDataset(notes, archivedNotes),
    [notes, archivedNotes, linkGraph, locale],
  );
  const view = useMemo(
    () => buildGraphViewData(dataset, { showIsolated, showBroken, focusId: activeNoteId }),
    [dataset, showIsolated, showBroken, activeNoteId],
  );

  // Latest-value refs for the imperative rAF loop and native listeners.
  const datasetRef = useRef(dataset);
  datasetRef.current = dataset;
  const viewRef = useRef(view);
  viewRef.current = view;
  const selectedRef = useRef<string | null>(selectedId);
  selectedRef.current = selectedId;
  const menuOpenRef = useRef(menuOpen);
  menuOpenRef.current = menuOpen;
  const searchOpenRef = useRef(searchOpen);
  searchOpenRef.current = searchOpen;
  const queryRef = useRef(query);
  queryRef.current = query;
  const maxNodesRef = useRef(maxNodes);
  maxNodesRef.current = maxNodes;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const fullscreenRef = useRef(fullscreen);
  fullscreenRef.current = fullscreen;
  const onFullscreenChangeRef = useRef(onFullscreenChange);
  onFullscreenChangeRef.current = onFullscreenChange;

  const zoomTo = useCallback((value: number) => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const next = clampZoom(value);
    runtime.zoom = next;
    setZoom(next);
  }, []);

  const updatePreferences = (patch: Partial<GraphPreferences>) => {
    const next: GraphPreferences = { maxNodes, showIsolated, showBroken, mode, ...patch };
    onPreferencesChange?.(next);
  };

  const flyTo = useCallback((id: string) => {
    const runtime = runtimeRef.current;
    const currentView = viewRef.current;
    if (!runtime || !runtime.coords) return;
    const index = currentView.indexById.get(id);
    if (index === undefined) return;
    const offset = index * 3;
    runtime.fly = {
      x: runtime.coords[offset],
      y: runtime.coords[offset + 1],
      z: runtime.coords[offset + 2],
    };
  }, []);

  const selectNode = useCallback(
    (id: string, options: { preserveFocus?: boolean; focusLayer?: boolean } = {}) => {
      const runtime = runtimeRef.current;
      const currentView = viewRef.current;
      if (!runtime || !currentView.indexById.has(id)) return;
      const preserveFocus = Boolean(options.preserveFocus);
      const focusLayer = options.focusLayer !== false;
      runtime.keyId = preserveFocus ? "" : id;
      selectedRef.current = id;
      setSelectedId(id);
      flyTo(id);
      if (!preserveFocus && focusLayer) layerRef.current?.focus({ preventScroll: true });
    },
    [flyTo],
  );

  const clearSelection = useCallback(
    (options: { keepKey?: boolean; focusLayer?: boolean; keepFly?: boolean } = {}) => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      const previous = selectedRef.current;
      if (!options.keepFly) runtime.fly = null;
      selectedRef.current = null;
      setSelectedId(null);
      if (!options.keepKey) runtime.keyId = "";
      if (options.focusLayer && previous) {
        runtime.keyId = previous;
        const layer = layerRef.current;
        if (layer && document.activeElement !== layer) layer.focus({ preventScroll: true });
      }
    },
    [],
  );

  const closeMenu = useCallback((restoreFocus: boolean = false) => {
    if (!menuOpenRef.current) return;
    menuOpenRef.current = false;
    setMenuOpen(false);
    if (restoreFocus) optionsButtonRef.current?.focus({ preventScroll: true });
  }, []);

  const closeSearch = useCallback((restoreFocus: boolean = false) => {
    if (!searchOpenRef.current) return;
    searchOpenRef.current = false;
    setSearchOpen(false);
    setSearchStatus("");
    setSearchInvalid(false);
    if (restoreFocus) searchToggleRef.current?.focus({ preventScroll: true });
  }, []);

  // Data/filter changes: (re)build free-chain world coordinates, recenter the
  // camera for the current note, and drop stale hover/key/selection.
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const coords = getCoords(view);
    runtime.coords = coords;
    const cameraKey = [mode, view.freeCoords ? "world" : "sparse", activeNoteId ?? ""].join("|");
    if (runtime.cameraKey !== cameraKey) {
      runtime.cameraKey = cameraKey;
      runtime.fly = null;
      runtime.homeCam = homeCamera(view, coords);
      runtime.cam = { ...runtime.homeCam };
      runtime.yaw = GRAPH_INITIAL_YAW;
      runtime.pitch = GRAPH_INITIAL_PITCH;
      runtime.zoom = 1;
      runtime.animTime = 0;
      runtime.dustTime = 0;
      setZoom(1);
    }
    const selected = selectedRef.current;
    if (selected && !view.indexById.has(selected)) {
      selectedRef.current = null;
      setSelectedId(null);
      runtime.fly = null;
      runtime.keyId = "";
    }
    if (runtime.keyId && !view.indexById.has(runtime.keyId)) runtime.keyId = "";
    if (runtime.hoverId && !view.indexById.has(runtime.hoverId)) runtime.hoverId = "";
  }, [view, activeNoteId, mode]);

  // Search may reveal a match hidden by "显示孤立笔记"; select it as soon as
  // the rebuilt view (and its coordinates) exist.
  useEffect(() => {
    const pending = pendingSelectRef.current;
    if (!pending || !view.indexById.has(pending)) return;
    pendingSelectRef.current = null;
    selectNode(pending, { preserveFocus: true, focusLayer: false });
  }, [view, selectNode]);

  useEffect(() => {
    if (!searchOpen || !focusSearchOnOpenRef.current) return;
    focusSearchOnOpenRef.current = false;
    const input = searchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [searchOpen]);

  // ── Canvas engine, native pointer/wheel/keyboard listeners, rAF loop ──
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrapper = wrapperRef.current;
    const runtime = runtimeRef.current;
    if (!canvas || !wrapper || !runtime) return;

    const engine = new GraphEngine(canvas, (count) => setRenderedCount(count));
    runtime.engine = engine;
    const readTheme = (): ThemeName => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");
    engine.setTheme(readTheme());

    const updateSize = () => {
      const rect = wrapper.getBoundingClientRect();
      runtime.size = { width: rect.width, height: rect.height };
    };
    updateSize();
    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(wrapper);

    const themeObserver = new MutationObserver(() => engine.setTheme(readTheme()));
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    runtime.reducedMotion = motionQuery.matches;
    const handleMotionPreference = () => {
      runtime.reducedMotion = motionQuery.matches;
    };
    motionQuery.addEventListener("change", handleMotionPreference);

    const hitAt = (clientX: number, clientY: number) => {
      const rect = wrapper.getBoundingClientRect();
      return engine.hitTest(clientX - rect.left, clientY - rect.top);
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target && target.closest(NON_GRAPH_SELECTOR)) return;
      runtime.dragging = true;
      runtime.dragMoved = false;
      runtime.pointerId = event.pointerId;
      runtime.lastX = event.clientX;
      runtime.lastY = event.clientY;
      runtime.panning = event.ctrlKey || event.metaKey;
      runtime.fly = null;
      // Keep the hovered focus group (and its depth-of-field) alive while the
      // pointer is pressed on a node; clear it only for a pan or a real drag.
      if (runtime.panning && runtime.hoverId) runtime.hoverId = "";
      wrapper.classList.add("is-dragging");
      wrapper.style.cursor = runtime.panning ? "move" : "grabbing";
      try {
        wrapper.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture can be unavailable for synthetic pointer input.
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!runtime.dragging || event.pointerId !== runtime.pointerId) {
        if (runtime.dragging) return;
        const hit = hitAt(event.clientX, event.clientY);
        const id = hit ? hit.node.id : "";
        if (runtime.hoverId !== id) runtime.hoverId = id;
        wrapper.style.cursor = event.ctrlKey || event.metaKey ? "move" : id ? "pointer" : "grab";
        return;
      }
      const dx = event.clientX - runtime.lastX;
      const dy = event.clientY - runtime.lastY;
      runtime.lastX = event.clientX;
      runtime.lastY = event.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 0.5) {
        if (!runtime.dragMoved && runtime.hoverId) runtime.hoverId = "";
        runtime.dragMoved = true;
      }
      if (runtime.panning) {
        panCamera(runtime.cam, dx, dy, {
          width: runtime.size.width,
          height: runtime.size.height,
          yaw: runtime.yaw,
          pitch: runtime.pitch,
          zoom: runtime.zoom,
          mode: modeRef.current,
        });
        return;
      }
      runtime.yaw += dx * 0.0055;
      runtime.pitch = clampPitch(runtime.pitch + dy * 0.0055);
    };

    const handlePointerLeave = () => {
      if (runtime.dragging) return;
      if (runtime.hoverId) runtime.hoverId = "";
      wrapper.style.cursor = "";
    };

    const finishPointer = (event: PointerEvent) => {
      if (!runtime.dragging || event.pointerId !== runtime.pointerId) return;
      const moved = runtime.dragMoved;
      const wasPan = runtime.panning;
      runtime.dragging = false;
      runtime.panning = false;
      runtime.pointerId = null;
      wrapper.classList.remove("is-dragging");
      wrapper.style.cursor = "";
      try {
        wrapper.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore release errors when capture was not established.
      }
      if (event.type === "pointerup" && !moved && !wasPan) {
        const hit = hitAt(event.clientX, event.clientY);
        if (hit) selectNode(hit.node.id);
        else clearSelection();
      }
    };

    const handleWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        target &&
        target.closest(".graph-inspector, .graph-options-menu, .graph-zoom, .graph-topbar, .graph-empty, input, .graph-search")
      ) {
        return;
      }
      if (menuOpenRef.current) return;
      event.preventDefault();
      zoomTo(runtime.zoom * Math.exp(-event.deltaY * 0.001));
    };

    const handleDoubleClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && target.closest("button, .graph-inspector, .graph-options-menu, .graph-empty, input, .graph-topbar")) {
        return;
      }
      if (hitAt(event.clientX, event.clientY)) return;
      runtime.fly = null;
      runtime.cam = { ...runtime.homeCam };
      runtime.yaw = GRAPH_INITIAL_YAW;
      runtime.pitch = GRAPH_INITIAL_PITCH;
      runtime.keyId = "";
      runtime.hoverId = "";
      zoomTo(1);
      clearSelection();
      if (document.activeElement === layerRef.current) layerRef.current?.blur();
    };

    const handleDocumentPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (
        menuOpenRef.current &&
        !optionsMenuRef.current?.contains(target) &&
        !optionsButtonRef.current?.contains(target)
      ) {
        closeMenu();
      }
      if (searchOpenRef.current && !searchFormRef.current?.contains(target)) closeSearch();
    };

    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      // Settings, search overlay and dialogs own Escape/Space while they are open.
      if (document.querySelector(".app-modal-backdrop, .search-backdrop, .dialog-backdrop")) return;
      if (event.key === "Escape" && fullscreenRef.current) {
        event.preventDefault();
        onFullscreenChangeRef.current?.(false);
        return;
      }
      if (event.key === "Escape") {
        if (menuOpenRef.current) {
          event.preventDefault();
          closeMenu(true);
          return;
        }
        if (selectedRef.current) {
          event.preventDefault();
          clearSelection();
        }
        return;
      }
      if (event.key === " " || event.code === "Space") {
        if (menuOpenRef.current || !selectedRef.current) return;
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (
          target.closest(
            "input, textarea, select, button, a, [contenteditable='true'], [role='menu'], .graph-stars, .graph-inspector",
          )
        ) {
          return;
        }
        event.preventDefault();
        clearSelection();
      }
    };

    wrapper.addEventListener("pointerdown", handlePointerDown);
    wrapper.addEventListener("pointermove", handlePointerMove);
    wrapper.addEventListener("pointerup", finishPointer);
    wrapper.addEventListener("pointercancel", finishPointer);
    wrapper.addEventListener("pointerleave", handlePointerLeave);
    wrapper.addEventListener("wheel", handleWheel, { passive: false });
    wrapper.addEventListener("dblclick", handleDoubleClick);
    document.addEventListener("pointerdown", handleDocumentPointerDown, true);
    document.addEventListener("keydown", handleDocumentKeyDown);

    let rafId = 0;
    const tick = (now: number) => {
      rafId = window.requestAnimationFrame(tick);
      const currentEngine = runtime.engine;
      if (!currentEngine) return;
      const delta = runtime.lastFrame ? Math.min(60, Math.max(0, now - runtime.lastFrame)) : 0;
      runtime.lastFrame = now;
      runtime.dustTime += delta / 1000;
      if (runtime.fly) {
        const fly = runtime.fly;
        const cam = runtime.cam;
        cam.x += (fly.x - cam.x) * 0.12;
        cam.y += (fly.y - cam.y) * 0.12;
        cam.z += (fly.z - cam.z) * 0.12;
        if (Math.hypot(fly.x - cam.x, fly.y - cam.y, fly.z - cam.z) < 1) runtime.fly = null;
      }
      const currentView = viewRef.current;
      const canDrift =
        currentView.nodes.length > 0 &&
        !runtime.dragging &&
        !selectedRef.current &&
        !runtime.hoverId &&
        !runtime.keyId &&
        !menuOpenRef.current &&
        !runtime.fly &&
        !runtime.reducedMotion;
      if (canDrift) {
        // 3.15°/s idle drift; glints advance only while the camera is free.
        runtime.yaw += delta * 0.000054978;
        if (Math.abs(runtime.yaw) > GRAPH_TAU) runtime.yaw = ((runtime.yaw % GRAPH_TAU) + GRAPH_TAU) % GRAPH_TAU;
        runtime.animTime += delta / 1000;
      }
      if (!runtime.coords) return;
      const drawState: DrawState = {
        width: runtime.size.width,
        height: runtime.size.height,
        dpr: window.devicePixelRatio || 1,
        maxNodes: maxNodesRef.current,
        mode: modeRef.current,
        yaw: runtime.yaw,
        pitch: runtime.pitch,
        zoom: runtime.zoom,
        cam: runtime.cam,
        animTime: runtime.animTime,
        dustTime: runtime.dustTime,
        reducedMotion: runtime.reducedMotion,
        hoverId: runtime.hoverId,
        keyId: runtime.keyId,
        selectedId: selectedRef.current || "",
      };
      currentEngine.draw(currentView, runtime.coords, drawState);
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      themeObserver.disconnect();
      motionQuery.removeEventListener("change", handleMotionPreference);
      wrapper.removeEventListener("pointerdown", handlePointerDown);
      wrapper.removeEventListener("pointermove", handlePointerMove);
      wrapper.removeEventListener("pointerup", finishPointer);
      wrapper.removeEventListener("pointercancel", finishPointer);
      wrapper.removeEventListener("pointerleave", handlePointerLeave);
      wrapper.removeEventListener("wheel", handleWheel);
      wrapper.removeEventListener("dblclick", handleDoubleClick);
      document.removeEventListener("pointerdown", handleDocumentPointerDown, true);
      document.removeEventListener("keydown", handleDocumentKeyDown);
      runtime.dragging = false;
      runtime.dragMoved = false;
      runtime.pointerId = null;
      runtime.panning = false;
      runtime.lastFrame = 0;
      wrapper.classList.remove("is-dragging");
      wrapper.style.cursor = "";
      engine.dispose();
      runtime.engine = null;
    };
  }, [clearSelection, closeMenu, closeSearch, selectNode, zoomTo]);

  // ── DOM event handlers ──
  const handleSearchToggle = () => {
    if (searchOpenRef.current) {
      closeSearch(true);
      return;
    }
    if (menuOpenRef.current) closeMenu();
    focusSearchOnOpenRef.current = true;
    searchOpenRef.current = true;
    setSearchOpen(true);
  };

  const clearSearchError = () => {
    setSearchStatus("");
    setSearchInvalid(false);
  };

  const handleQueryChange = (event: ReactChangeEvent<HTMLInputElement>) => {
    setQuery(event.target.value);
    if (searchInvalid || searchStatus) clearSearchError();
  };

  const submitSearch = () => {
    const raw = query.trim();
    if (!raw) return;
    clearSearchError();
    pendingSelectRef.current = null;
    const match = findGraphNodeByQuery(dataset.nodes, raw);
    if (!match) {
      setSearchInvalid(true);
      setSearchStatus(
        t("没有找到「{query}」", {
          query: raw.length > 22 ? `${raw.slice(0, 21)}…` : raw,
        }),
      );
      return;
    }
    const currentView = viewRef.current;
    if (!currentView.indexById.has(match.id)) {
      // Search spans the whole graph. Reveal a match hidden by either display
      // filter instead of leaving an invisible pending selection behind; the
      // preference change is persisted through the same callback as the menu.
      const revealBroken = match.broken && !showBroken;
      const matchIndex = dataset.nodes.indexOf(match);
      const degreeAfterBrokenFilter = visibleNodeDegree(dataset, matchIndex, showBroken || revealBroken);
      const revealIsolated = degreeAfterBrokenFilter === 0 && !showIsolated;
      const patch: Partial<GraphPreferences> = {};
      if (revealBroken) {
        setShowBroken(true);
        patch.showBroken = true;
      }
      if (revealIsolated) {
        setShowIsolated(true);
        patch.showIsolated = true;
      }
      if (revealBroken || revealIsolated) {
        updatePreferences(patch);
        pendingSelectRef.current = match.id;
        return;
      }
      setSearchInvalid(true);
      setSearchStatus(
        t("节点「{query}」当前不可显示", {
          query: raw.length > 22 ? `${raw.slice(0, 21)}…` : raw,
        }),
      );
      return;
    }
    selectNode(match.id, { preserveFocus: true, focusLayer: false });
  };

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submitSearch();
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submitSearch();
      return;
    }
    if (event.key !== "Escape") return;
    if (searchInvalid || searchStatus) {
      event.preventDefault();
      event.stopPropagation();
      clearSearchError();
      return;
    }
    if (queryRef.current) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      clearSearchError();
      return;
    }
    if (searchOpenRef.current) {
      event.preventDefault();
      event.stopPropagation();
      closeSearch(true);
    }
  };

  const handleSearchBlur = (event: ReactFocusEvent<HTMLFormElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    if (searchOpenRef.current) closeSearch();
  };

  const handleOptionsToggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (menuOpenRef.current) {
      closeMenu();
      return;
    }
    if (searchOpenRef.current) closeSearch();
    menuOpenRef.current = true;
    setMenuOpen(true);
  };

  const handleFullscreenToggle = () => {
    const next = !fullscreen;
    if (next) {
      if (menuOpenRef.current) closeMenu();
      if (searchOpenRef.current) closeSearch();
      clearSelection();
    }
    onFullscreenChange?.(next);
  };

  const handleLayerFocus = () => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.keyId) return;
    const currentView = viewRef.current;
    const order = visibleKeyboardOrder(runtime, currentView);
    const start = [runtime.hoverId, selectedRef.current].find((id) => id && order.includes(id)) || order[0] || "";
    if (!start) return;
    runtime.keyId = start;
    const index = currentView.indexById.get(start);
    if (index !== undefined) {
      const node = currentView.nodes[index];
      setAnnouncement(
        t("已聚焦：{name}", { name: graphNodeDisplayName(node.title, node.archived) }),
      );
    }
  };

  const handleLayerBlur = () => {
    const runtime = runtimeRef.current;
    if (runtime && runtime.keyId) {
      runtime.keyId = "";
      setAnnouncement("");
    }
  };

  const handleLayerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const handled = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End", "Enter", " "];
    if (!handled.includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const runtime = runtimeRef.current;
    const currentView = viewRef.current;
    if (!runtime) return;
    const order = visibleKeyboardOrder(runtime, currentView);
    if (!order.length) return;
    if (event.key === "Enter" || event.key === " ") {
      const focused = runtime.keyId;
      if (!focused) return;
      if (event.key === " " && selectedRef.current === focused) {
        clearSelection();
        setAnnouncement(t("已取消选中"));
        return;
      }
      selectNode(focused, { focusLayer: false });
      const index = currentView.indexById.get(focused);
      if (index !== undefined) {
        const node = currentView.nodes[index];
        setAnnouncement(
          t("已选中：{name}", { name: graphNodeDisplayName(node.title, node.archived) }),
        );
      }
      return;
    }
    const current = order.indexOf(runtime.keyId);
    let nextIndex = 0;
    if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = order.length - 1;
    else {
      const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
      nextIndex =
        current < 0
          ? step > 0
            ? 0
            : order.length - 1
          : (current + step + order.length) % order.length;
    }
    const nextId = order[nextIndex];
    runtime.keyId = nextId;
    flyTo(nextId);
    const index = currentView.indexById.get(nextId);
    if (index !== undefined) {
      const node = currentView.nodes[index];
      setAnnouncement(
        t("已聚焦：{name}，{degree} 条链接", {
          name: graphNodeDisplayName(node.title, node.archived),
          degree: node.degree,
        }),
      );
    }
  };

  // ── Derived inspector / summary data ──
  const selectedIndex = selectedId !== null ? view.indexById.get(selectedId) : undefined;
  const selectedNode = selectedIndex !== undefined ? view.nodes[selectedIndex] : null;
  const visibleArchivedCount = view.nodes.reduce(
    (count, node) => count + (node.archived ? 1 : 0),
    0,
  );
  const selectedLinks = selectedNode && selectedIndex !== undefined ? neighborIds(view, selectedIndex) : [];
  const neighborNodes: GraphNode[] = [];
  for (const id of selectedLinks.slice(0, 10)) {
    const index = view.indexById.get(id);
    if (index !== undefined) neighborNodes.push(view.nodes[index]);
  }
  const hiddenNeighborCount = Math.max(0, selectedLinks.length - neighborNodes.length);
  const focusedKeyId = runtimeRef.current?.keyId || "";
  const focusedKeyIndex = focusedKeyId ? view.indexById.get(focusedKeyId) : undefined;
  const focusedKeyNode = focusedKeyIndex !== undefined ? view.nodes[focusedKeyIndex] : null;
  const archivedAria = visibleArchivedCount > 0
    ? t("，其中 {count} 个已归档", { count: visibleArchivedCount })
    : "";
  const focusAria = focusedKeyNode?.title
    ? t("。当前焦点：{name}", {
        name: graphNodeDisplayName(focusedKeyNode.title, focusedKeyNode.archived ?? false),
      })
    : "";
  const starsAriaLabel = t(
    "笔记节点：当前显示 {rendered} 个 / 上限 {max} 个{archived}{focus}。方向键在当前显示的节点间切换，Enter 或空格查看详情。",
    { rendered: renderedCount, max: maxNodes, archived: archivedAria, focus: focusAria },
  );

  const emptyCopy =
    view.nodes.length > 0
      ? null
      : dataset.nodes.length === 0
        ? {
            title: t("图谱还是空的"),
            copy: t("新建一篇笔记，或在左侧打开已有笔记，链接关系会出现在这里。"),
          }
        : !showIsolated && view.hiddenIsolated > 0
          ? {
              title: t("当前筛选下没有可显示的节点"),
              copy: t("在右上角的更多菜单里打开「显示孤立笔记」。"),
            }
          : {
              title: t("没有可显示的笔记"),
              copy: t("在右上角的更多菜单里调整筛选条件。"),
            };

  return (
    <main className="paper graph-page" id="paper" aria-label={t("图谱")}>
      <section className="app-page graph-page" id="graphPage" aria-labelledby="graphPageTitle">
        <div className="graph-canvas" id="graphCanvas" role="group" aria-label={t("三维图谱")} ref={wrapperRef}>
          <canvas className="graph-render" id="graphRender" aria-hidden="true" ref={canvasRef} />
          <div
            className="graph-stars is-canvas-nodes"
            id="graphStars"
            role="group"
            tabIndex={0}
            aria-label={starsAriaLabel}
            aria-describedby="graphKeyboardHelp"
            ref={layerRef}
            onFocus={handleLayerFocus}
            onBlur={handleLayerBlur}
            onKeyDown={handleLayerKeyDown}
          />
          <header className="graph-topbar">
            <div className="graph-heading">
              <h1 className="graph-title" id="graphPageTitle">{t("图谱")}</h1>
              <p className="graph-stats" id="graphSummary">
                {t("{nodes} 个节点 · {edges} 条链接 · 当前显示 {rendered} / 上限 {max}", {
                  nodes: view.totalNodes,
                  edges: view.edgeCount,
                  rendered: renderedCount,
                  max: maxNodes,
                })}
                {view.brokenCount > 0 ? t(" · {count} 条未解析引用", { count: view.brokenCount }) : ""}
                {!showBroken && dataset.brokenCount > 0 ? t("（已隐藏 {count} 条）", { count: dataset.brokenCount }) : ""}
                {visibleArchivedCount > 0 ? (
                  <span className="graph-archived-count"> · {graphArchivedSummary(visibleArchivedCount)}</span>
                ) : null}
              </p>
            </div>
            <div className="graph-actions">
              <form
                className={`graph-search${searchOpen ? " is-open" : ""}${searchInvalid ? " has-error" : ""}`}
                id="graphSearchForm"
                role="search"
                autoComplete="off"
                ref={searchFormRef}
                onBlur={handleSearchBlur}
                onSubmit={handleSearchSubmit}
              >
                <button
                  className="graph-search-toggle"
                  id="graphSearchToggle"
                  type="button"
                  aria-label={t("搜索节点")}
                  aria-expanded={searchOpen}
                  aria-controls="graphSearchInput"
                  title={t("搜索节点")}
                  ref={searchToggleRef}
                  onClick={handleSearchToggle}
                >
                  <Icon name="ic-tabler-search-outline" />
                </button>
                <input
                  className="graph-search-input"
                  id="graphSearchInput"
                  type="text"
                  name="graph-search"
                  placeholder={t("搜索后回车，如 笔记标题")}
                  aria-label={t("搜索图谱节点")}
                  autoComplete="off"
                  spellCheck={false}
                  tabIndex={searchOpen ? 0 : -1}
                  aria-hidden={searchOpen ? undefined : true}
                  aria-invalid={searchInvalid ? true : undefined}
                  ref={searchInputRef}
                  value={query}
                  onChange={handleQueryChange}
                  onKeyDown={handleSearchKeyDown}
                />
                <span className="graph-search-status" id="graphSearchStatus" role="status" aria-live="polite">
                  {searchStatus}
                </span>
              </form>
              <button
                className={`graph-options-btn${menuOpen ? " is-active" : ""}`}
                id="graphOptionsBtn"
                type="button"
                aria-label={t("图谱视图选项")}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-controls="graphOptionsMenu"
                title={t("视图选项")}
                ref={optionsButtonRef}
                onClick={handleOptionsToggle}
              >
                <Icon name="ic-tabler-dots-outline" />
              </button>
            </div>
          </header>

          <p className="graph-hint" id="graphHint" hidden={Boolean(selectedNode) || view.nodes.length === 0}>
            {t("拖动旋转 · Ctrl/⌘ 拖动平移 · 滚轮缩放 · 点击节点查看")}
          </p>

          {emptyCopy ? (
            <div className="graph-empty" id="graphEmpty">
              <span className="graph-empty-mark" aria-hidden="true">
                <Icon name="ic-tabler-share-outline" />
              </span>
              <strong>{emptyCopy.title}</strong>
              <p>{emptyCopy.copy}</p>
            </div>
          ) : null}

          {selectedNode ? (
            <aside className="graph-inspector" id="graphDetail" data-size="small" aria-label={t("节点详情")} aria-live="polite">
              <div className="graph-inspector-top">
                <span className="graph-inspector-kind">
                  {t(KIND_LABEL[selectedNode.kind])} · {t(roleLabel(selectedNode))}
                </span>
                <button
                  className="graph-inspector-close"
                  type="button"
                  aria-label={t("关闭节点详情")}
                  title={t("关闭 (Esc)")}
                  onClick={() => clearSelection({ keepKey: true, focusLayer: true })}
                >
                  <Icon name="ic-tabler-x-outline" />
                </button>
              </div>
              <h2 className="graph-inspector-title">{selectedNode.title}</h2>
              <div className="graph-inspector-meta">
                {selectedNode.tags.length ? (
                  selectedNode.tags.map((tag) => (
                    <span className="graph-inspector-tag" key={tag}>
                      {tag === "未分组" || tag === "未解析引用" ? t(tag) : tag}
                    </span>
                  ))
                ) : (
                  <span className="graph-inspector-tag">{t("未分组")}</span>
                )}
                <span>{selectedLinks.length ? t("{count} 条链接", { count: selectedLinks.length }) : t("暂无链接")}</span>
              </div>
              {selectedLinks.length ? (
                <div className="graph-inspector-links" role="group" aria-label={t("相邻笔记")}>
                  {neighborNodes.map((node) => (
                    <button
                      className="graph-neighbor"
                      key={node.id}
                      type="button"
                      onClick={() => selectNode(node.id)}
                    >
                      <Icon name="ic-tabler-link-outline" />
                      <span>{graphNodeDisplayName(node.title, node.archived)}</span>
                    </button>
                  ))}
                  {hiddenNeighborCount > 0 ? (
                    <span className="graph-inspector-more">{t("另有 {count} 个相邻节点", { count: hiddenNeighborCount })}</span>
                  ) : null}
                </div>
              ) : (
                <p className="graph-inspector-empty">{t("还没有与其它笔记建立链接。")}</p>
              )}
              {selectedNode.broken ? (
                <p className="graph-inspector-empty">
                  {t("这条引用没有对应的本地笔记。请检查标题是否正确，或补写同名笔记后重新打开图谱。")}
                </p>
              ) : selectedNode.archived ? (
                <p className="graph-inspector-empty">
                  {t("已归档笔记只能取消归档或删除，请在工作区的归档管理弹窗中操作。")}
                </p>
              ) : (
                <div className="graph-inspector-actions">
                  <button
                    className="graph-open"
                    type="button"
                    onClick={() => onOpenNote(selectedNode.noteId ?? selectedNode.id)}
                  >
                    <span>{t("打开笔记")}</span>
                    <Icon name="ic-tabler-chevron-right-outline" />
                  </button>
                </div>
              )}
            </aside>
          ) : null}

          <div
            className="popover graph-options-menu"
            id="graphOptionsMenu"
            role="menu"
            aria-label={t("图谱选项")}
            hidden={!menuOpen}
            ref={optionsMenuRef}
          >
            <p className="graph-menu-caption">{t("显示")}</p>
            <button
              className={`graph-menu-toggle${showIsolated ? " is-on" : ""}`}
              type="button"
              role="menuitemcheckbox"
              aria-checked={showIsolated}
              data-graph-toggle="showIsolated"
              onClick={() => {
                const next = !showIsolated;
                setShowIsolated(next);
                updatePreferences({ showIsolated: next });
              }}
            >
              <span className="graph-menu-option-text">{t("显示孤立笔记")}</span>
              <span className="graph-menu-switch" aria-hidden="true"><span /></span>
            </button>
            <button
              className={`graph-menu-toggle${showBroken ? " is-on" : ""}`}
              type="button"
              role="menuitemcheckbox"
              aria-checked={showBroken}
              data-graph-toggle="showBroken"
              onClick={() => {
                const next = !showBroken;
                setShowBroken(next);
                updatePreferences({ showBroken: next });
              }}
            >
              <span className="graph-menu-option-text">{t("显示断链/未解析引用")}</span>
              <span className="graph-menu-switch" aria-hidden="true"><span /></span>
            </button>
          </div>

          <div className="graph-zoom" data-size="small" role="group" aria-label={t("图谱视图控制")}>
            <button
              className={`graph-zoom-btn graph-fullscreen-btn${fullscreen ? " is-active" : ""}`}
              id="graphFullscreenBtn"
              type="button"
              aria-label={fullscreen ? t("退出全屏图谱") : t("全屏图谱")}
              aria-pressed={fullscreen}
              title={fullscreen ? t("退出全屏 (Esc)") : t("全屏图谱 (Esc)")}
              onClick={handleFullscreenToggle}
            >
              <Icon name="ic-tabler-arrows-maximize-outline" className="icon graph-fullscreen-enter" />
              <Icon name="ic-tabler-arrows-minimize-outline" className="icon graph-fullscreen-exit" />
            </button>
            <button
              className="graph-zoom-btn"
              id="graphZoomOut"
              type="button"
              aria-label={t("缩小图谱")}
              title={t("缩小")}
              disabled={zoom <= GRAPH_ZOOM_MIN + 0.001}
              onClick={() => zoomTo(zoom / GRAPH_ZOOM_STEP)}
            >
              −
            </button>
            <button
              className="graph-zoom-btn"
              id="graphZoomIn"
              type="button"
              aria-label={t("放大图谱")}
              title={t("放大")}
              disabled={zoom >= GRAPH_ZOOM_MAX - 0.001}
              onClick={() => zoomTo(zoom * GRAPH_ZOOM_STEP)}
            >
              ＋
            </button>
          </div>

          <p className="graph-sr-only" id="graphKeyboardHelp">
            {t("图谱以单个可聚焦图层提供键盘操作：方向键在节点间切换，Home 和 End 跳到首尾，Enter 或空格打开节点详情，再次按空格或 Escape 取消选中；Ctrl 或 Command 加方向拖动可平移视图；全屏时按 Escape 退出全屏。")}
          </p>
          <p className="graph-sr-only" role="status" aria-live="polite">
            {announcement}
            {renderedCount ? ` ${t("当前显示 {count} 个节点。", { count: renderedCount })}` : ""}
          </p>
        </div>
      </section>
    </main>
  );
}
