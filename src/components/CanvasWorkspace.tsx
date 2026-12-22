"use client";

import React, { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import type {
  DigitizedDesign,
  EditorTool,
  Layer,
  Point2D,
  VectorObject,
  ViewMode,
} from "@/types/embroidery";
import {
  createEllipsePolygon,
  createRectPolygon,
  isPointInShape,
} from "@/lib/clipperService";

import { TRANSLATIONS, type Locale } from "@/lib/i18n";

interface CanvasWorkspaceProps {
  locale: Locale;
  layers: Layer[];
  objects: VectorObject[];
  selectedObjectIds: string[];
  activeLayerId: string;
  tool: EditorTool;
  viewMode: ViewMode;
  targetWidthMm: number;
  targetHeightMm?: number;
  threadThicknessMm?: number;
  digitizedDesign: DigitizedDesign | null;
  previewImageUrl: string | null;
  onSelectObjects: (ids: string[]) => void;
  onInteractionStart?: () => void;
  onUpdateObject: (obj: VectorObject) => void;
  onAddObject: (obj: VectorObject) => void;
  onDeleteSelected: () => void;
}

interface SelectedNode {
  objectId: string;
  ringIndex: number; // -1 = outer, >= 0 = holes[ringIndex]
  pointIndex: number;
}

const BASE_PX_PER_MM = 4.2;

function distPt(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): { dist: number; proj: Point2D } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return { dist: distPt(p, a), proj: a };
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const proj = { x: a.x + t * dx, y: a.y + t * dy };
  return { dist: distPt(p, proj), proj };
}

function shadeHexColor(hex: string, delta: number): string {
  const clean = hex.replace("#", "");
  if (clean.length < 6) return hex;
  const r = Math.max(0, Math.min(255, parseInt(clean.slice(0, 2), 16) + delta));
  const g = Math.max(0, Math.min(255, parseInt(clean.slice(2, 4), 16) + delta));
  const b = Math.max(0, Math.min(255, parseInt(clean.slice(4, 6), 16) + delta));
  return `rgb(${r}, ${g}, ${b})`;
}

export default function CanvasWorkspace({
  locale,
  layers,
  objects,
  selectedObjectIds,
  activeLayerId,
  tool,
  viewMode,
  targetWidthMm,
  targetHeightMm,
  threadThicknessMm = 0.36,
  digitizedDesign,
  previewImageUrl,
  onSelectObjects,
  onInteractionStart,
  onUpdateObject,
  onAddObject,
  onDeleteSelected,
}: CanvasWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bgImgRef = useRef<HTMLImageElement | null>(null);
  const cursorMmRef = useRef<Point2D>({ x: 0, y: 0 });
  const cursorLabelRef = useRef<HTMLSpanElement>(null);

  const [zoomPct, setZoomPct] = useState(100);
  const [pan, setPan] = useState<Point2D>({ x: 0, y: 0 });
  const [draftCursorMm, setDraftCursorMm] = useState<Point2D | null>(null);
  const [darkFabric, setDarkFabric] = useState(true);
  const [containerSize, setContainerSize] = useState({ w: 0, h: 0 });

  // Drawing / dragging state
  const [draftPoints, setDraftPoints] = useState<Point2D[]>([]);
  const [shapeDragStart, setShapeDragStart] = useState<Point2D | null>(null);
  const [shapeDragCurrent, setShapeDragCurrent] = useState<Point2D | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [isSpacePressed, setIsSpacePressed] = useState(false);
  const [panStartScreen, setPanStartScreen] = useState<Point2D>({ x: 0, y: 0 });
  const [panStartOffset, setPanStartOffset] = useState<Point2D>({ x: 0, y: 0 });
  const emptyPanClickRef = useRef(false);
  const panMovedRef = useRef(false);

  // Object move drag
  const [isMovingObjects, setIsMovingObjects] = useState(false);
  const [moveStartMm, setMoveStartMm] = useState<Point2D>({ x: 0, y: 0 });
  const [moveOriginalGeoms, setMoveOriginalGeoms] = useState<Map<string, VectorObject>>(new Map());

  // Node edit drag
  const [selectedNode, setSelectedNode] = useState<SelectedNode | null>(null);
  const [isDraggingNode, setIsDraggingNode] = useState(false);

  const pxPerMm = BASE_PX_PER_MM * (zoomPct / 100);

  // Observe container resize once instead of reallocating canvas on every render
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      setContainerSize((prev) =>
        Math.abs(prev.w - rect.width) < 0.5 && Math.abs(prev.h - rect.height) < 0.5
          ? prev
          : { w: rect.width, h: rect.height }
      );
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  // Pre-compile mm-space Path2D batches per layer whenever digitizedDesign changes
  const compiledLayers = useMemo(() => {
    if (!digitizedDesign) return [];
    return digitizedDesign.layers.map((layer) => {
      const stitches = layer.stitches;
      const stitchPath = new Path2D();
      const highlightPath = new Path2D();
      const jumpPath = new Path2D();
      const needleDots: Point2D[] = [];

      for (let i = 1; i < stitches.length; i++) {
        const prev = stitches[i - 1];
        const curr = stitches[i];
        if (curr.type === "jump" || curr.type === "trim") {
          jumpPath.moveTo(prev.x, prev.y);
          jumpPath.lineTo(curr.x, curr.y);
          continue;
        }
        stitchPath.moveTo(prev.x, prev.y);
        stitchPath.lineTo(curr.x, curr.y);

        // Middle 54% of stitch for cylindrical 3D specular highlight
        const mx0 = prev.x + (curr.x - prev.x) * 0.23;
        const my0 = prev.y + (curr.y - prev.y) * 0.23;
        const mx1 = prev.x + (curr.x - prev.x) * 0.77;
        const my1 = prev.y + (curr.y - prev.y) * 0.77;
        highlightPath.moveTo(mx0, my0);
        highlightPath.lineTo(mx1, my1);

        needleDots.push(curr);
      }

      return {
        colorHex: layer.colorHex,
        bodyColor: shadeHexColor(layer.colorHex, -18),
        brightColor: shadeHexColor(layer.colorHex, 34),
        stitchPath,
        highlightPath,
        jumpPath,
        needleDots,
        stitches,
        hasStitches: stitches.length >= 2,
      };
    });
  }, [digitizedDesign]);

  const playbackCommandCount = useMemo(
    () => digitizedDesign?.layers.reduce((sum, layer) => sum + layer.stitches.length, 0) ?? 0,
    [digitizedDesign]
  );
  const [playbackPosition, setPlaybackPosition] = useState<number | null>(null);
  const [isPlaybackPlaying, setIsPlaybackPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(4);
  const playbackPositionRef = useRef(0);

  useEffect(() => {
    playbackPositionRef.current = 0;
    setPlaybackPosition(null);
    setIsPlaybackPlaying(false);
  }, [digitizedDesign]);

  useEffect(() => {
    if (!isPlaybackPlaying || playbackCommandCount <= 0) return;
    let frame = 0;
    let lastTime = performance.now();
    const advance = (now: number) => {
      const elapsed = Math.min(100, now - lastTime);
      lastTime = now;
      const increment = (playbackCommandCount * playbackSpeed * elapsed) / 60_000;
      const next = playbackPositionRef.current + Math.max(1, increment);
      playbackPositionRef.current = Math.min(playbackCommandCount, next);
      setPlaybackPosition(playbackPositionRef.current);
      if (next >= playbackCommandCount) setIsPlaybackPlaying(false);
      frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [isPlaybackPlaying, playbackCommandCount, playbackSpeed]);

  // Load background preview image when URL changes
  useEffect(() => {
    if (!previewImageUrl) {
      bgImgRef.current = null;
      return;
    }
    const img = new Image();
    img.onload = () => {
      bgImgRef.current = img;
    };
    img.src = previewImageUrl;
  }, [previewImageUrl]);

  const screenToMm = useCallback(
    (clientX: number, clientY: number): Point2D => {
      const canvas = canvasRef.current;
      if (!canvas) return { x: 0, y: 0 };
      const rect = canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const cx = rect.width / 2 + pan.x;
      const cy = rect.height / 2 + pan.y;
      return {
        x: (sx - cx) / pxPerMm,
        y: (sy - cy) / pxPerMm,
      };
    },
    [pan, pxPerMm]
  );

  // Keyboard shortcuts (Delete, Enter, Escape, Zoom, Space-pan)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        setIsSpacePressed(true);
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      if ((mod && e.key === "0") || (!mod && e.key === "0")) {
        e.preventDefault();
        setZoomPct(100);
        setPan({ x: 0, y: 0 });
        return;
      }
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        setZoomPct((z) => Math.min(500, Math.round(z * 1.15)));
        return;
      }
      if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        setZoomPct((z) => Math.max(20, Math.round(z * 0.87)));
        return;
      }

      if (e.key === "Escape") {
        setDraftPoints([]);
        setShapeDragStart(null);
        setShapeDragCurrent(null);
        setSelectedNode(null);
        if (draftPoints.length === 0 && !shapeDragStart) {
          onSelectObjects([]);
        }
      } else if (e.key === "Enter" && draftPoints.length >= 2) {
        finishDraftShape();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (tool === "node_edit" && selectedNode) {
          const obj = objects.find((o) => o.id === selectedNode.objectId);
          if (obj) {
            const ring =
              selectedNode.ringIndex === -1
                ? [...obj.geometry.outer]
                : [...obj.geometry.holes[selectedNode.ringIndex]];
            if (ring.length > 3 || (obj.type === "polyline" && ring.length > 2)) {
              onInteractionStart?.();
              ring.splice(selectedNode.pointIndex, 1);
              const nextGeom =
                selectedNode.ringIndex === -1
                  ? { ...obj.geometry, outer: ring }
                  : {
                      ...obj.geometry,
                      holes: obj.geometry.holes.map((h, i) =>
                        i === selectedNode.ringIndex ? ring : h
                      ),
                    };
              onUpdateObject({ ...obj, geometry: nextGeom });
              setSelectedNode(null);
            }
          }
        } else if (selectedObjectIds.length > 0) {
          onDeleteSelected();
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        setIsSpacePressed(false);
      }
    };

    const handleBlur = () => {
      setIsSpacePressed(false);
      setIsPanning(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  });

  const finishDraftShape = () => {
    if (draftPoints.length < 2) {
      setDraftPoints([]);
      return;
    }
    const layer = layers.find((l) => l.id === activeLayerId) ?? layers[0];
    if (!layer) return;

    const isPoly = tool === "draw_polygon" && draftPoints.length >= 3;
    onAddObject({
      id: `obj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: isPoly ? "Polygon" : "Polyline",
      layerId: layer.id,
      type: isPoly ? "polygon" : "polyline",
      geometry: { outer: draftPoints, holes: [] },
      fillColor: layer.threadColor.hex,
    });
    setDraftPoints([]);
  };

  // Render Canvas loop (throttled to animation frames)
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const rafId = requestAnimationFrame(() => {
      const dpr = window.devicePixelRatio || 1;
      const rect = container.getBoundingClientRect();
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      const w = rect.width;
      const h = rect.height;

      const isDark3D = viewMode === "3d_trueview" && darkFabric;
      const isLight3D = viewMode === "3d_trueview" && !darkFabric;

      // Background (use Wilcom-style neutral gray #dde1e7 in Light 3D so white & black threads both pop)
      ctx.fillStyle = isDark3D ? "#1c1f24" : isLight3D ? "#dde1e7" : "#f1f5f9";
      ctx.fillRect(0, 0, w, h);

      // Subtle diagonal twill fabric weave in Dark 3D TrueView (batched in 1 path)
      if (isDark3D) {
        ctx.save();
        ctx.strokeStyle = "rgba(255,255,255,0.028)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        const step = 6;
        for (let d = -h; d < w + h; d += step) {
          ctx.moveTo(d, 0);
          ctx.lineTo(d - h * 0.5, h);
        }
        ctx.stroke();
        ctx.restore();
      }

      const originX = w / 2 + pan.x;
      const originY = h / 2 + pan.y;

      ctx.translate(originX, originY);

      // Draw subtle mm grid (10mm major, 5mm minor when zoomed)
      const gridStepMm = zoomPct >= 150 ? 5 : 10;
      const minMmX = Math.floor((-originX) / pxPerMm / gridStepMm) * gridStepMm;
      const maxMmX = Math.ceil((w - originX) / pxPerMm / gridStepMm) * gridStepMm;
      const minMmY = Math.floor((-originY) / pxPerMm / gridStepMm) * gridStepMm;
      const maxMmY = Math.ceil((h - originY) / pxPerMm / gridStepMm) * gridStepMm;

      ctx.lineWidth = 1;
      ctx.strokeStyle = isDark3D ? "rgba(255,255,255,0.04)" : "#e2e8f0";
      ctx.beginPath();
      for (let gx = minMmX; gx <= maxMmX; gx += gridStepMm) {
        if (gx === 0) continue;
        ctx.moveTo(gx * pxPerMm, minMmY * pxPerMm);
        ctx.lineTo(gx * pxPerMm, maxMmY * pxPerMm);
      }
      for (let gy = minMmY; gy <= maxMmY; gy += gridStepMm) {
        if (gy === 0) continue;
        ctx.moveTo(minMmX * pxPerMm, gy * pxPerMm);
        ctx.lineTo(maxMmX * pxPerMm, gy * pxPerMm);
      }
      ctx.stroke();

      // Origin axes
      ctx.strokeStyle = isDark3D ? "rgba(255,255,255,0.14)" : "#cbd5e1";
      ctx.beginPath();
      ctx.moveTo(0, minMmY * pxPerMm);
      ctx.lineTo(0, maxMmY * pxPerMm);
      ctx.moveTo(minMmX * pxPerMm, 0);
      ctx.lineTo(maxMmX * pxPerMm, 0);
      ctx.stroke();

      // Target Hoop / Size boundary
      const hoopW = targetWidthMm;
      const hoopH = targetHeightMm ?? targetWidthMm;
      ctx.save();
      ctx.strokeStyle = "#94a3b8";
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.2;
      ctx.strokeRect(
        (-hoopW / 2) * pxPerMm,
        (-hoopH / 2) * pxPerMm,
        hoopW * pxPerMm,
        hoopH * pxPerMm
      );
      ctx.restore();

      // Original Artwork Mode
      if (viewMode === "original" && bgImgRef.current) {
        const img = bgImgRef.current;
        const aspect = img.height / img.width;
        const drawW = targetWidthMm * pxPerMm;
        const drawH = drawW * aspect;
        ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      }

      // Vector / Node View
      if (viewMode === "vector") {
        const layerMap = new Map(layers.map((l) => [l.id, l]));
        const sortedObjs = [...objects].sort((a, b) => {
          const la = layerMap.get(a.layerId)?.order ?? 0;
          const lb = layerMap.get(b.layerId)?.order ?? 0;
          return la - lb;
        });

        for (const obj of sortedObjs) {
          const layer = layerMap.get(obj.layerId);
          if (layer && !layer.visible) continue;

          const color = layer?.threadColor.hex ?? obj.fillColor ?? "#2563eb";
          const isSelected = selectedObjectIds.includes(obj.id);

          ctx.save();
          if (obj.type === "polyline") {
            const pts = obj.geometry.outer;
            if (pts.length >= 2) {
              ctx.beginPath();
              ctx.moveTo(pts[0].x * pxPerMm, pts[0].y * pxPerMm);
              for (let i = 1; i < pts.length; i++) {
                ctx.lineTo(pts[i].x * pxPerMm, pts[i].y * pxPerMm);
              }
              ctx.strokeStyle = color;
              ctx.lineWidth = isSelected ? 3 : 2;
              ctx.stroke();
            }
          } else {
            ctx.beginPath();
            const outer = obj.geometry.outer;
            if (outer.length >= 3) {
              ctx.moveTo(outer[0].x * pxPerMm, outer[0].y * pxPerMm);
              for (let i = 1; i < outer.length; i++) {
                ctx.lineTo(outer[i].x * pxPerMm, outer[i].y * pxPerMm);
              }
              ctx.closePath();
            }
            for (const hole of obj.geometry.holes) {
              if (hole.length < 3) continue;
              ctx.moveTo(hole[0].x * pxPerMm, hole[0].y * pxPerMm);
              for (let i = 1; i < hole.length; i++) {
                ctx.lineTo(hole[i].x * pxPerMm, hole[i].y * pxPerMm);
              }
              ctx.closePath();
            }

            ctx.fillStyle = color;
            ctx.globalAlpha = 0.85;
            ctx.fill("evenodd");
            ctx.globalAlpha = 1;
            ctx.strokeStyle = isSelected ? "#2563eb" : "#64748b88";
            ctx.lineWidth = isSelected ? 2 : 0.9;
            ctx.stroke();

            // Draw per-region stitch direction arrow when selected
            if (isSelected && outer.length >= 3) {
              let cx = 0;
              let cy = 0;
              for (const p of outer) {
                cx += p.x;
                cy += p.y;
              }
              cx = (cx / outer.length) * pxPerMm;
              cy = (cy / outer.length) * pxPerMm;
              const angleDeg =
                obj.stitchOverride?.angleDeg ?? layer?.stitchConfig.angleDeg ?? 45;
              const rad = (angleDeg * Math.PI) / 180;
              const len = 18;
              const dx = Math.cos(rad) * len;
              const dy = Math.sin(rad) * len;

              ctx.save();
              ctx.strokeStyle = "#ef4444";
              ctx.fillStyle = "#ef4444";
              ctx.lineWidth = 2;
              ctx.beginPath();
              ctx.moveTo(cx - dx, cy - dy);
              ctx.lineTo(cx + dx, cy + dy);
              ctx.stroke();

              const head = 6;
              ctx.beginPath();
              ctx.moveTo(cx + dx, cy + dy);
              ctx.lineTo(
                cx + dx - head * Math.cos(rad - 0.5),
                cy + dy - head * Math.sin(rad - 0.5)
              );
              ctx.lineTo(
                cx + dx - head * Math.cos(rad + 0.5),
                cy + dy - head * Math.sin(rad + 0.5)
              );
              ctx.closePath();
              ctx.fill();
              ctx.restore();
            }
          }

          // Draw Node Handles in node_edit mode
          if (tool === "node_edit" && isSelected) {
            const rings = [
              { ringIdx: -1, pts: obj.geometry.outer },
              ...obj.geometry.holes.map((h, idx) => ({ ringIdx: idx, pts: h })),
            ];
            for (const { ringIdx, pts } of rings) {
              for (let pIdx = 0; pIdx < pts.length; pIdx++) {
                const pt = pts[pIdx];
                const isNodeSel =
                  selectedNode?.objectId === obj.id &&
                  selectedNode.ringIndex === ringIdx &&
                  selectedNode.pointIndex === pIdx;
                ctx.fillStyle = isNodeSel ? "#ef4444" : "#ffffff";
                ctx.strokeStyle = "#1d4ed8";
                ctx.lineWidth = 1.5;
                const size = isNodeSel ? 9 : 7;
                ctx.fillRect(
                  pt.x * pxPerMm - size / 2,
                  pt.y * pxPerMm - size / 2,
                  size,
                  size
                );
                ctx.strokeRect(
                  pt.x * pxPerMm - size / 2,
                  pt.y * pxPerMm - size / 2,
                  size,
                  size
                );
              }
            }
          }
          ctx.restore();
        }
      }

      // 2D Stitch View & 3D TrueView (batched Path2D in mm-space -> 3 draw calls per layer)
      if ((viewMode === "2d_stitch" || viewMode === "3d_trueview") && compiledLayers.length > 0) {
        const is3D = viewMode === "3d_trueview";
        const threadWidthPx = Math.max(1.2, threadThicknessMm * pxPerMm);
        const line2DWidthPx = Math.max(0.8, (threadThicknessMm / 0.36) * 1.2);

        ctx.save();
        ctx.scale(pxPerMm, pxPerMm);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        let commandOffset = 0;
        for (const lc of compiledLayers) {
          const layerCommandOffset = commandOffset;
          commandOffset += lc.stitches.length;
          if (!lc.hasStitches) continue;

          if (is3D) {
            // 1. Drop shadow pass
            ctx.save();
            ctx.translate(0.5 / pxPerMm, 0.9 / pxPerMm);
            ctx.strokeStyle = "rgba(0,0,0,0.38)";
            ctx.lineWidth = (threadWidthPx + 0.9) / pxPerMm;
            ctx.stroke(lc.stitchPath);
            ctx.restore();

            // 2. Thread body pass
            ctx.strokeStyle = lc.bodyColor;
            ctx.lineWidth = threadWidthPx / pxPerMm;
            ctx.stroke(lc.stitchPath);

            // 3. Cylindrical specular highlight pass
            ctx.strokeStyle = lc.brightColor;
            ctx.lineWidth = Math.max(0.8, threadWidthPx * 0.46) / pxPerMm;
            ctx.stroke(lc.highlightPath);
          } else {
            if (playbackPosition === null) {
              // Static preview uses the cached full-design paths.
              ctx.save();
              ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
              ctx.lineWidth = 0.6 / pxPerMm;
              ctx.setLineDash([3 / pxPerMm, 3 / pxPerMm]);
              ctx.stroke(lc.jumpPath);
              ctx.restore();
              ctx.strokeStyle = lc.colorHex;
              ctx.lineWidth = line2DWidthPx / pxPerMm;
              ctx.stroke(lc.stitchPath);
              if (zoomPct >= 220 && lc.needleDots.length > 0) {
                const dotSize = 1.4 / pxPerMm;
                const half = dotSize * 0.5;
                ctx.fillStyle = "rgba(15, 23, 42, 0.28)";
                ctx.beginPath();
                for (const pt of lc.needleDots) {
                  ctx.rect(pt.x - half, pt.y - half, dotSize, dotSize);
                }
                ctx.fill();
              }
            } else {
              // Reveal stitches in machine order, including jump travel, as
              // the playback cursor advances through the layer sequence.
              const visibleCommands = Math.min(
                lc.stitches.length,
                Math.max(0, Math.floor(playbackPosition - layerCommandOffset))
              );
              const sewnPath = new Path2D();
              const travelPath = new Path2D();
              for (let i = 1; i < visibleCommands; i++) {
                const prev = lc.stitches[i - 1];
                const curr = lc.stitches[i];
                const path = curr.type === "jump" || curr.type === "trim" ? travelPath : sewnPath;
                path.moveTo(prev.x, prev.y);
                path.lineTo(curr.x, curr.y);
              }
              ctx.save();
              ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
              ctx.lineWidth = 0.6 / pxPerMm;
              ctx.setLineDash([3 / pxPerMm, 3 / pxPerMm]);
              ctx.stroke(travelPath);
              ctx.restore();
              ctx.strokeStyle = lc.colorHex;
              ctx.lineWidth = line2DWidthPx / pxPerMm;
              ctx.stroke(sewnPath);

              if (visibleCommands > 0) {
                const current = lc.stitches[visibleCommands - 1];
                if (current.type !== "trim" && current.type !== "color_change" && current.type !== "end") {
                  ctx.fillStyle = lc.colorHex;
                  ctx.strokeStyle = "#ffffff";
                  ctx.lineWidth = 0.35 / pxPerMm;
                  ctx.beginPath();
                  ctx.arc(current.x, current.y, 0.9 / pxPerMm, 0, Math.PI * 2);
                  ctx.fill();
                  ctx.stroke();
                }
              }
            }
          }
        }
        ctx.restore();
      }

      // Draft polygon/polyline preview
      if (draftPoints.length > 0) {
        const cur = draftCursorMm ?? cursorMmRef.current;
        ctx.save();
        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(draftPoints[0].x * pxPerMm, draftPoints[0].y * pxPerMm);
        for (let i = 1; i < draftPoints.length; i++) {
          ctx.lineTo(draftPoints[i].x * pxPerMm, draftPoints[i].y * pxPerMm);
        }
        ctx.lineTo(cur.x * pxPerMm, cur.y * pxPerMm);
        ctx.stroke();

        for (const p of draftPoints) {
          ctx.fillStyle = "#2563eb";
          ctx.beginPath();
          ctx.arc(p.x * pxPerMm, p.y * pxPerMm, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Draft rect/ellipse preview
      if (shapeDragStart && shapeDragCurrent) {
        ctx.save();
        ctx.strokeStyle = "#2563eb";
        ctx.fillStyle = "rgba(37, 99, 235, 0.18)";
        ctx.lineWidth = 1.5;
        const x = shapeDragStart.x * pxPerMm;
        const y = shapeDragStart.y * pxPerMm;
        const rw = (shapeDragCurrent.x - shapeDragStart.x) * pxPerMm;
        const rh = (shapeDragCurrent.y - shapeDragStart.y) * pxPerMm;
        if (tool === "draw_rect") {
          ctx.fillRect(x, y, rw, rh);
          ctx.strokeRect(x, y, rw, rh);
        } else if (tool === "draw_ellipse") {
          ctx.beginPath();
          ctx.ellipse(
            x + rw / 2,
            y + rh / 2,
            Math.abs(rw / 2),
            Math.abs(rh / 2),
            0,
            0,
            Math.PI * 2
          );
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }

      ctx.restore();
    });

    return () => cancelAnimationFrame(rafId);
  }, [
    layers,
    objects,
    selectedObjectIds,
    tool,
    viewMode,
    targetWidthMm,
    targetHeightMm,
    compiledLayers,
    playbackPosition,
    zoomPct,
    pan,
    pxPerMm,
    draftPoints,
    draftCursorMm,
    shapeDragStart,
    shapeDragCurrent,
    selectedNode,
    darkFabric,
    containerSize,
    threadThicknessMm,
  ]);

  // Unified pointer handlers (mouse + single-finger touch)
  const handlePointerDown = (clientX: number, clientY: number, button: number, shiftKey: boolean) => {
    const mm = screenToMm(clientX, clientY);

    // Middle click, pan tool, or Space + left click
    if (button === 1 || tool === "pan" || (button === 0 && isSpacePressed)) {
      emptyPanClickRef.current = false;
      panMovedRef.current = false;
      setIsPanning(true);
      setPanStartScreen({ x: clientX, y: clientY });
      setPanStartOffset({ ...pan });
      return;
    }

    if (button !== 0) return;

    if (tool === "draw_polygon" || tool === "draw_polyline") {
      if (
        tool === "draw_polygon" &&
        draftPoints.length >= 3 &&
        distPt(mm, draftPoints[0]) * pxPerMm < 10
      ) {
        finishDraftShape();
      } else {
        setDraftPoints((prev) => [...prev, mm]);
      }
      return;
    }

    if (tool === "draw_rect" || tool === "draw_ellipse") {
      setShapeDragStart(mm);
      setShapeDragCurrent(mm);
      return;
    }

    if (tool === "node_edit") {
      // 1. Check if clicking an existing node on selected objects
      const hitThresholdMm = 8 / pxPerMm;
      for (const objId of selectedObjectIds) {
        const obj = objects.find((o) => o.id === objId);
        if (!obj) continue;
        const rings = [
          { ringIdx: -1, pts: obj.geometry.outer },
          ...obj.geometry.holes.map((h, idx) => ({ ringIdx: idx, pts: h })),
        ];
        for (const { ringIdx, pts } of rings) {
          for (let pIdx = 0; pIdx < pts.length; pIdx++) {
            if (distPt(mm, pts[pIdx]) <= hitThresholdMm) {
              onInteractionStart?.();
              setSelectedNode({ objectId: obj.id, ringIndex: ringIdx, pointIndex: pIdx });
              setIsDraggingNode(true);
              return;
            }
          }
        }
      }

      // 2. Check if clicking on an edge to insert a new node
      for (const objId of selectedObjectIds) {
        const obj = objects.find((o) => o.id === objId);
        if (!obj) continue;
        const pts = obj.geometry.outer;
        const count = obj.type === "polygon" ? pts.length : pts.length - 1;
        for (let i = 0; i < count; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          const { dist: d, proj } = pointToSegmentDist(mm, a, b);
          if (d <= hitThresholdMm) {
            onInteractionStart?.();
            const nextOuter = [...pts];
            nextOuter.splice(i + 1, 0, proj);
            onUpdateObject({
              ...obj,
              geometry: { ...obj.geometry, outer: nextOuter },
            });
            setSelectedNode({ objectId: obj.id, ringIndex: -1, pointIndex: i + 1 });
            setIsDraggingNode(true);
            return;
          }
        }
      }
    }

    // Select / Move tool (or fallback object pick in node_edit)
    const layerMap = new Map(layers.map((l) => [l.id, l]));
    const hitObj = [...objects].reverse().find((obj) => {
      const layer = layerMap.get(obj.layerId);
      if (layer && (!layer.visible || layer.locked)) return false;
      if (obj.type === "polygon") return isPointInShape(mm, obj.geometry);
      for (let i = 0; i < obj.geometry.outer.length - 1; i++) {
        if (pointToSegmentDist(mm, obj.geometry.outer[i], obj.geometry.outer[i + 1]).dist < 4 / pxPerMm) {
          return true;
        }
      }
      return false;
    });

    if (hitObj) {
      let nextSelection = selectedObjectIds;
      if (shiftKey) {
        nextSelection = selectedObjectIds.includes(hitObj.id)
          ? selectedObjectIds.filter((id) => id !== hitObj.id)
          : [...selectedObjectIds, hitObj.id];
        onSelectObjects(nextSelection);
      } else {
        if (!selectedObjectIds.includes(hitObj.id)) {
          nextSelection = [hitObj.id];
          onSelectObjects(nextSelection);
        }
      }

      if (tool === "select") {
        onInteractionStart?.();
        setIsMovingObjects(true);
        setMoveStartMm(mm);
        const snap = new Map<string, VectorObject>();
        for (const o of objects) {
          if (nextSelection.includes(o.id)) {
            snap.set(o.id, structuredClone(o));
          }
        }
        setMoveOriginalGeoms(snap);
      }
    } else if (!shiftKey) {
      // Left-click & drag on empty canvas pans the view; plain click deselects
      if (tool === "select") {
        emptyPanClickRef.current = true;
        panMovedRef.current = false;
        setIsPanning(true);
        setPanStartScreen({ x: clientX, y: clientY });
        setPanStartOffset({ ...pan });
      } else {
        onSelectObjects([]);
        setSelectedNode(null);
      }
    }
  };

  const handlePointerMove = (clientX: number, clientY: number) => {
    const mm = screenToMm(clientX, clientY);
    cursorMmRef.current = mm;
    if (cursorLabelRef.current) {
      cursorLabelRef.current.textContent = `X: ${mm.x.toFixed(1)}mm, Y: ${mm.y.toFixed(1)}mm`;
    }
    if (draftPoints.length > 0) {
      setDraftCursorMm(mm);
    }

    if (isPanning) {
      const dx = clientX - panStartScreen.x;
      const dy = clientY - panStartScreen.y;
      if (Math.hypot(dx, dy) > 3) {
        panMovedRef.current = true;
      }
      setPan({
        x: panStartOffset.x + dx,
        y: panStartOffset.y + dy,
      });
      return;
    }

    if (shapeDragStart) {
      setShapeDragCurrent(mm);
      return;
    }

    if (isDraggingNode && selectedNode) {
      const obj = objects.find((o) => o.id === selectedNode.objectId);
      if (!obj) return;
      if (selectedNode.ringIndex === -1) {
        const nextOuter = [...obj.geometry.outer];
        nextOuter[selectedNode.pointIndex] = mm;
        onUpdateObject({
          ...obj,
          geometry: { ...obj.geometry, outer: nextOuter },
        });
      } else {
        const nextHoles = obj.geometry.holes.map((h, rIdx) => {
          if (rIdx !== selectedNode.ringIndex) return h;
          const copy = [...h];
          copy[selectedNode.pointIndex] = mm;
          return copy;
        });
        onUpdateObject({
          ...obj,
          geometry: { ...obj.geometry, holes: nextHoles },
        });
      }
      return;
    }

    if (isMovingObjects && moveOriginalGeoms.size > 0) {
      const dx = mm.x - moveStartMm.x;
      const dy = mm.y - moveStartMm.y;
      for (const [, orig] of moveOriginalGeoms.entries()) {
        onUpdateObject({
          ...orig,
          geometry: {
            outer: orig.geometry.outer.map((p) => ({ x: p.x + dx, y: p.y + dy })),
            holes: orig.geometry.holes.map((h) =>
              h.map((p) => ({ x: p.x + dx, y: p.y + dy }))
            ),
          },
        });
      }
    }
  };

  const handleMouseUp = () => {
    if (isPanning && emptyPanClickRef.current && !panMovedRef.current) {
      onSelectObjects([]);
      setSelectedNode(null);
    }
    emptyPanClickRef.current = false;
    panMovedRef.current = false;
    setIsPanning(false);
    setIsMovingObjects(false);
    setIsDraggingNode(false);

    if (shapeDragStart && shapeDragCurrent) {
      const dx = shapeDragCurrent.x - shapeDragStart.x;
      const dy = shapeDragCurrent.y - shapeDragStart.y;
      if (Math.abs(dx) > 0.8 && Math.abs(dy) > 0.8) {
        const layer = layers.find((l) => l.id === activeLayerId) ?? layers[0];
        if (layer) {
          const geom =
            tool === "draw_rect"
              ? createRectPolygon(shapeDragStart.x, shapeDragStart.y, dx, dy)
              : createEllipsePolygon(
                  shapeDragStart.x + dx / 2,
                  shapeDragStart.y + dy / 2,
                  dx / 2,
                  dy / 2
                );
          onAddObject({
            id: `obj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: tool === "draw_rect" ? "Rectangle" : "Ellipse",
            layerId: layer.id,
            type: "polygon",
            geometry: geom,
            fillColor: layer.threadColor.hex,
          });
        }
      }
      setShapeDragStart(null);
      setShapeDragCurrent(null);
    }
  };

  // Smooth cursor-centered wheel zoom (non-passive to prevent browser scroll/zoom)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const w = rect.width;
      const h = rect.height;

      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const nextZoom = Math.max(20, Math.min(500, Math.round(zoomPct * factor)));
      if (nextZoom === zoomPct) return;

      const oldPxPerMm = BASE_PX_PER_MM * (zoomPct / 100);
      const newPxPerMm = BASE_PX_PER_MM * (nextZoom / 100);

      const mmX = (sx - (w / 2 + pan.x)) / oldPxPerMm;
      const mmY = (sy - (h / 2 + pan.y)) / oldPxPerMm;

      setZoomPct(nextZoom);
      setPan({
        x: sx - w / 2 - mmX * newPxPerMm,
        y: sy - h / 2 - mmY * newPxPerMm,
      });
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [zoomPct, pan]);

  const t = TRANSLATIONS[locale].canvas;
  const displayedCommandPosition = playbackPosition ?? playbackCommandCount;
  const playedStitchCount = useMemo(() => {
    if (playbackPosition === null || !digitizedDesign) {
      return digitizedDesign?.totalStitches ?? 0;
    }
    let remaining = Math.floor(playbackPosition);
    let count = 0;
    for (const layer of digitizedDesign.layers) {
      const limit = Math.min(remaining, layer.stitches.length);
      for (let i = 0; i < limit; i++) {
        if (layer.stitches[i].type === "stitch") count++;
      }
      remaining -= limit;
      if (remaining <= 0) break;
    }
    return count;
  }, [digitizedDesign, playbackPosition]);

  return (
    <div className="relative flex-1 flex flex-col bg-slate-100 overflow-hidden">
      {/* Top Canvas Control Strip */}
      <div className="h-11 bg-white border-b border-slate-200 px-3 flex items-center justify-between text-xs shrink-0">
        <div className="flex items-center gap-2 text-slate-600">
          <span className="font-medium text-slate-800">
            {t.hoop}: {targetWidthMm} × {targetHeightMm ?? targetWidthMm} mm
          </span>
          <span className="text-slate-300">|</span>
          <span ref={cursorLabelRef} className="font-mono text-[11px] text-slate-500">
            X: 0.0mm, Y: 0.0mm
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {viewMode === "3d_trueview" && (
            <button
              onClick={() => setDarkFabric((v) => !v)}
              className={`px-2.5 py-1 rounded border text-[11px] font-medium mr-1 ${
                darkFabric
                  ? "bg-slate-800 text-white border-slate-700"
                  : "bg-white text-slate-700 border-slate-200 hover:bg-slate-100"
              }`}
            >
              {darkFabric ? "Dark Fabric" : "Light Fabric"}
            </button>
          )}
          <button
            onClick={() => setZoomPct((z) => Math.max(20, z - 20))}
            className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-100 text-slate-700 font-medium"
          >
            −
          </button>
          <span className="w-12 text-center font-mono text-slate-700">{zoomPct}%</span>
          <button
            onClick={() => setZoomPct((z) => Math.min(500, z + 20))}
            className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-100 text-slate-700 font-medium"
          >
            +
          </button>
          <button
            onClick={() => {
              setZoomPct(100);
              setPan({ x: 0, y: 0 });
            }}
            className="px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-100 text-slate-700 font-medium ml-1"
          >
            {t.reset}
          </button>
        </div>
      </div>

      {/* Main Interactive Canvas */}
      <div ref={containerRef} className="relative flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          onMouseDown={(e) => handlePointerDown(e.clientX, e.clientY, e.button, e.shiftKey)}
          onMouseMove={(e) => handlePointerMove(e.clientX, e.clientY)}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onTouchStart={(e) => {
            if (e.touches.length === 1) {
              handlePointerDown(e.touches[0].clientX, e.touches[0].clientY, 0, false);
            }
          }}
          onTouchMove={(e) => {
            if (e.touches.length === 1) {
              handlePointerMove(e.touches[0].clientX, e.touches[0].clientY);
            }
          }}
          onTouchEnd={handleMouseUp}
          onDoubleClick={finishDraftShape}
          className={`w-full h-full block touch-none ${
            tool === "pan" || isPanning || isSpacePressed
              ? "cursor-grab active:cursor-grabbing"
              : tool === "select"
              ? "cursor-default"
              : "cursor-crosshair"
          }`}
        />

        {/* Tool Hint Overlay */}
        {tool === "node_edit" && (
          <div className="absolute bottom-3 left-3 bg-white/90 backdrop-blur border border-slate-200 rounded-md px-2.5 py-1 text-[11px] text-slate-600 shadow-sm pointer-events-none">
            {t.nodeEditHint}
          </div>
        )}
        {(tool === "draw_polygon" || tool === "draw_polyline") && (
          <div className="absolute bottom-3 left-3 bg-white/90 backdrop-blur border border-slate-200 rounded-md px-2.5 py-1 text-[11px] text-slate-600 shadow-sm pointer-events-none">
            {t.drawHint}
          </div>
        )}
      </div>

      {viewMode === "2d_stitch" && playbackCommandCount > 0 && (
        <div className="h-12 shrink-0 border-t border-slate-200 bg-white px-3 flex items-center gap-3">
          <button
            type="button"
            aria-label={isPlaybackPlaying ? (locale === "vi" ? "Tạm dừng" : "Pause") : (locale === "vi" ? "Phát mô phỏng" : "Play simulation")}
            title={isPlaybackPlaying ? (locale === "vi" ? "Tạm dừng" : "Pause") : (locale === "vi" ? "Phát mô phỏng" : "Play simulation")}
            onClick={() => {
              if (isPlaybackPlaying) {
                setIsPlaybackPlaying(false);
                return;
              }
              let startAt = playbackPosition ?? 0;
              if (startAt >= playbackCommandCount) startAt = 0;
              playbackPositionRef.current = startAt;
              setPlaybackPosition(startAt);
              setIsPlaybackPlaying(true);
            }}
            className="h-8 w-8 shrink-0 rounded-full bg-blue-600 text-white flex items-center justify-center hover:bg-blue-700"
          >
            {isPlaybackPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-[1px]" />}
          </button>
          <button
            type="button"
            aria-label={locale === "vi" ? "Phát lại từ đầu" : "Restart playback"}
            title={locale === "vi" ? "Phát lại từ đầu" : "Restart playback"}
            onClick={() => {
              setIsPlaybackPlaying(false);
              playbackPositionRef.current = 0;
              setPlaybackPosition(0);
            }}
            className="h-8 w-8 shrink-0 rounded flex items-center justify-center text-slate-500 hover:bg-slate-100"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <input
            aria-label={locale === "vi" ? "Vị trí phát mũi thêu" : "Stitch playback position"}
            type="range"
            min={0}
            max={playbackCommandCount}
            step={1}
            value={displayedCommandPosition}
            onChange={(event) => {
              const position = Number(event.target.value);
              setIsPlaybackPlaying(false);
              playbackPositionRef.current = position;
              setPlaybackPosition(position);
            }}
            className="min-w-12 flex-1 accent-blue-600"
          />
          <span className="min-w-[118px] text-right font-mono text-[11px] text-slate-600">
            {playedStitchCount.toLocaleString()} / {(digitizedDesign?.totalStitches ?? 0).toLocaleString()}
          </span>
          <select
            aria-label={locale === "vi" ? "Tốc độ mô phỏng" : "Playback speed"}
            value={playbackSpeed}
            onChange={(event) => setPlaybackSpeed(Number(event.target.value))}
            className="h-8 rounded border border-slate-200 bg-white px-2 text-xs text-slate-700"
          >
            {[1, 2, 4, 8].map((speed) => (
              <option key={speed} value={speed}>{speed}×</option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
