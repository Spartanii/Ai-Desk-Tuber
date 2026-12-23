import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  RadialNode,
  RadialPointerTick,
  RadialSessionPayload,
} from './types/radialMenu';
import {
  BACK_NODE_ID,
  DEAD_ZONE_R,
  buildLayerLayout,
  clampCenter,
  wrapAngleRad,
} from './radialMenuGeometry';

const SUBMENU_DWELL_MS = 190;
const BACK_DWELL_MS = 170;
const DANGER_DWELL_MS = 600;

interface RingLayer {
  key: string;
  title: string;
  icon: string;
  accent: string;
  cx: number;
  cy: number;
  /** Raw children without injected back node (preserved so popping back re-injects cleanly) */
  rawNodes: RadialNode[];
  /** Displayed nodes (for depth >= 2, includes dedicated __radial_back__ wedge at returnAngleRad) */
  nodes: RadialNode[];
  anglesRad: number[];
  openedAtMs: number;
  spawnCursorX: number;
  spawnCursorY: number;
}

export default function RadialMenuApp() {
  const [session, setSession] = useState<RadialSessionPayload | null>(null);
  const [layers, setLayers] = useState<RingLayer[]>([]);
  const [cursor, setCursor] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [hoveredIdx, setHoveredIdx] = useState<number>(-1);
  const [dwellProgress, setDwellProgress] = useState<number>(0);
  const [closingState, setClosingState] = useState<{
    mode: 'execute' | 'cancel';
    executedId: string | null;
  } | null>(null);
  const [burstKey, setBurstKey] = useState<number>(0);

  const sessionRef = useRef<RadialSessionPayload | null>(null);
  sessionRef.current = session;
  const layersRef = useRef<RingLayer[]>([]);
  layersRef.current = layers;
  const cursorRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  cursorRef.current = cursor;
  const hoveredIdxRef = useRef<number>(-1);
  hoveredIdxRef.current = hoveredIdx;
  const closingRef = useRef<boolean>(false);
  const hoverStartMsRef = useRef<number>(0);
  const rmbSeenDownRef = useRef<boolean>(false);
  const closeTimerRef = useRef<number | null>(null);
  /** Requires deliberate cursor motion after an edge-clamped recenter before selection arms */
  const armedAfterSpawnRef = useRef<boolean>(true);

  const activeLayer = layers.length > 0 ? layers[layers.length - 1] : null;
  const ringRadius = useMemo(() => {
    if (!activeLayer) return 106;
    if (activeLayer.nodes.length >= 9) return 128;
    if (activeLayer.nodes.length >= 7) return 118;
    return 106;
  }, [activeLayer]);

  const triggerClose = useCallback((mode: 'execute' | 'cancel', executedId: string | null) => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosingState({ mode, executedId });
    if (mode === 'execute' && executedId) {
      window.petAPI?.executeRadialAction?.(executedId);
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setSession(null);
      setLayers([]);
      setClosingState(null);
      closingRef.current = false;
      window.petAPI?.closeRadialMenu?.();
    }, mode === 'execute' ? 170 : 120);
  }, []);

  const pushSubmenuLayer = useCallback(
    (parentNode: RadialNode, entryAngleRad: number, atX: number, atY: number) => {
      const sess = sessionRef.current;
      const stack = layersRef.current;
      if (!sess || !parentNode.children || parentNode.children.length === 0 || stack.length === 0) {
        return;
      }
      const { cx, cy } = clampCenter(atX, atY, sess.screenWidth, sess.screenHeight);
      // Place `↩ 返回上层` in the exact opposite direction of the flick that entered this submenu!
      const returnAngleRad = wrapAngleRad(entryAngleRad + Math.PI);
      const layout = buildLayerLayout(parentNode.children, returnAngleRad);

      // If edge-clamping shifted (cx, cy) more than DEAD_ZONE_R away from cursor, wait for 12px deliberate move
      const clampedOffset = Math.hypot(atX - cx, atY - cy);
      armedAfterSpawnRef.current = clampedOffset < DEAD_ZONE_R;

      const nextLayer: RingLayer = {
        key: `${parentNode.id}-${Date.now()}`,
        title: parentNode.shortLabel || parentNode.label,
        icon: parentNode.icon,
        accent: parentNode.accent || '#C084FC',
        cx,
        cy,
        rawNodes: parentNode.children,
        nodes: layout.nodes,
        anglesRad: layout.anglesRad,
        openedAtMs: performance.now(),
        spawnCursorX: atX,
        spawnCursorY: atY,
      };
      setLayers([...stack, nextLayer]);
      hoveredIdxRef.current = -1;
      setHoveredIdx(-1);
      setDwellProgress(0);
      hoverStartMsRef.current = 0;
      setBurstKey((k) => k + 1);
    },
    []
  );

  const popLayerRecentered = useCallback((atX: number, atY: number) => {
    const sess = sessionRef.current;
    const stack = layersRef.current;
    if (!sess || stack.length <= 1) return;

    const nextStack = stack.slice(0, -1);
    const parent = nextStack[nextStack.length - 1];
    // Recenter the parent ring right at the cursor so cursor lands inside the safe dead-zone (r ≈ 0)!
    const { cx, cy } = clampCenter(atX, atY, sess.screenWidth, sess.screenHeight);
    const clampedOffset = Math.hypot(atX - cx, atY - cy);
    armedAfterSpawnRef.current = clampedOffset < DEAD_ZONE_R;

    const refreshedParent: RingLayer = {
      ...parent,
      key: `${parent.key}-back-${Date.now()}`,
      cx,
      cy,
      openedAtMs: performance.now(),
      spawnCursorX: atX,
      spawnCursorY: atY,
    };
    nextStack[nextStack.length - 1] = refreshedParent;

    setLayers(nextStack);
    hoveredIdxRef.current = -1;
    setHoveredIdx(-1);
    setDwellProgress(0);
    hoverStartMsRef.current = 0;
    setBurstKey((k) => k + 1);
  }, []);

  // Subscribe to main-process radial session & 100Hz pointer stream
  useEffect(() => {
    const api = window.petAPI;
    if (!api) return;

    const offSession = api.onRadialSession
      ? api.onRadialSession((payload: RadialSessionPayload) => {
          if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
          }
          closingRef.current = false;
          rmbSeenDownRef.current = true;
          setClosingState(null);
          setSession(payload);
          const { cx, cy } = clampCenter(
            payload.anchorX,
            payload.anchorY,
            payload.screenWidth,
            payload.screenHeight
          );
          const clampedOffset = Math.hypot(payload.anchorX - cx, payload.anchorY - cy);
          armedAfterSpawnRef.current = clampedOffset < DEAD_ZONE_R;

          const layout = buildLayerLayout(payload.nodes, null);
          setCursor({ x: payload.anchorX, y: payload.anchorY });
          setLayers([
            {
              key: `root-${payload.sessionId}`,
              title: '星辉轮盘',
              icon: '✦',
              accent: '#C084FC',
              cx,
              cy,
              rawNodes: payload.nodes,
              nodes: layout.nodes,
              anglesRad: layout.anglesRad,
              openedAtMs: performance.now(),
              spawnCursorX: payload.anchorX,
              spawnCursorY: payload.anchorY,
            },
          ]);
          hoveredIdxRef.current = -1;
          setHoveredIdx(-1);
          setDwellProgress(0);
          hoverStartMsRef.current = 0;
          setBurstKey((k) => k + 1);
        })
      : () => {};

    const offPointer = api.onRadialPointer
      ? api.onRadialPointer((tick: RadialPointerTick) => {
          const sess = sessionRef.current;
          if (!sess || tick.sessionId !== sess.sessionId || closingRef.current) return;

          if (tick.escPressed) {
            triggerClose('cancel', null);
            return;
          }

          setCursor({ x: tick.x, y: tick.y });

          const stack = layersRef.current;
          if (stack.length === 0) return;
          const layer = stack[stack.length - 1];
          const angles = layer.anglesRad;
          const rRing = layer.nodes.length >= 9 ? 128 : layer.nodes.length >= 7 ? 118 : 106;

          // Disarm protection when edge-clamping offset the spawn center: wait for 12px intentional motion
          if (!armedAfterSpawnRef.current) {
            const movedSinceSpawn = Math.hypot(
              tick.x - layer.spawnCursorX,
              tick.y - layer.spawnCursorY
            );
            if (movedSinceSpawn >= 12) {
              armedAfterSpawnRef.current = true;
            }
          }

          const dx = tick.x - layer.cx;
          const dy = tick.y - layer.cy;
          const r = Math.hypot(dx, dy);

          let nextIdx = -1;
          if (armedAfterSpawnRef.current && r >= DEAD_ZONE_R && angles.length > 0) {
            const theta = Math.atan2(dy, dx);
            let bestDiff = Infinity;
            for (let i = 0; i < angles.length; i++) {
              const diff = Math.abs(wrapAngleRad(theta - angles[i]));
              if (diff < bestDiff) {
                bestDiff = diff;
                nextIdx = i;
              }
            }
          }

          if (nextIdx !== hoveredIdxRef.current) {
            hoveredIdxRef.current = nextIdx;
            setHoveredIdx(nextIdx);
            hoverStartMsRef.current = nextIdx >= 0 ? performance.now() : 0;
            setDwellProgress(0);
          }

          // Fast Maya outer-flick immediate dive / back-pop (only when actively moving ≥ 24px since spawn)
          const movedFromSpawn = Math.hypot(
            tick.x - layer.spawnCursorX,
            tick.y - layer.spawnCursorY
          );
          if (
            tick.rmbPressed &&
            armedAfterSpawnRef.current &&
            nextIdx >= 0 &&
            performance.now() - layer.openedAtMs > 90 &&
            movedFromSpawn >= 32 &&
            r >= rRing + 46
          ) {
            const candidate = layer.nodes[nextIdx];
            if (candidate && !candidate.disabled) {
              if (candidate.id === BACK_NODE_ID) {
                popLayerRecentered(tick.x, tick.y);
                return;
              }
              if (candidate.kind === 'submenu') {
                pushSubmenuLayer(candidate, angles[nextIdx], tick.x, tick.y);
                return;
              }
            }
          }

          // Release-to-Execute ("松手即执行")
          if (tick.rmbPressed) {
            rmbSeenDownRef.current = true;
          } else if (rmbSeenDownRef.current) {
            if (nextIdx >= 0) {
              const chosen = layer.nodes[nextIdx];
              // Releasing on `↩ 返回上层` safely pops back? Remember: user requested pure release-to-execute,
              // so if RMB is already released, menu session ends — releasing on `↩ 返回上层` safely cancels without misfiring!
              if (
                chosen &&
                chosen.id !== BACK_NODE_ID &&
                !chosen.disabled &&
                chosen.kind !== 'submenu'
              ) {
                if (chosen.danger) {
                  const heldMs =
                    hoverStartMsRef.current > 0 ? performance.now() - hoverStartMsRef.current : 0;
                  if (heldMs >= DANGER_DWELL_MS) {
                    triggerClose('execute', chosen.id);
                  } else {
                    triggerClose('cancel', null);
                  }
                } else {
                  triggerClose('execute', chosen.id);
                }
                return;
              }
            }
            triggerClose('cancel', null);
          }
        })
      : () => {};

    api.notifyRadialReady?.();

    return () => {
      offSession();
      offPointer();
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, [popLayerRecentered, pushSubmenuLayer, triggerClose]);

  // Smooth RAF loop for submenu 190ms dwell, dedicated back-wedge 170ms dwell, & danger 600ms ring
  useEffect(() => {
    if (!session || layers.length === 0) return;
    let rafId = 0;
    const tick = () => {
      if (!closingRef.current) {
        const now = performance.now();
        const idx = hoveredIdxRef.current;
        const layer = layersRef.current[layersRef.current.length - 1];
        const node = layer && idx >= 0 ? layer.nodes[idx] : null;
        if (node && !node.disabled && hoverStartMsRef.current > 0) {
          const elapsed = now - hoverStartMsRef.current;
          if (node.id === BACK_NODE_ID && now - layer.openedAtMs > 80) {
            const p = Math.min(1, elapsed / BACK_DWELL_MS);
            setDwellProgress(p);
            if (elapsed >= BACK_DWELL_MS) {
              popLayerRecentered(cursorRef.current.x, cursorRef.current.y);
            }
          } else if (node.kind === 'submenu' && now - layer.openedAtMs > 80) {
            const p = Math.min(1, elapsed / SUBMENU_DWELL_MS);
            setDwellProgress(p);
            if (elapsed >= SUBMENU_DWELL_MS) {
              pushSubmenuLayer(
                node,
                layer.anglesRad[idx] ?? -Math.PI / 2,
                cursorRef.current.x,
                cursorRef.current.y
              );
            }
          } else if (node.danger) {
            setDwellProgress(Math.min(1, elapsed / DANGER_DWELL_MS));
          } else {
            setDwellProgress(0);
          }
        } else {
          setDwellProgress(0);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [layers.length, popLayerRecentered, pushSubmenuLayer, session]);

  if (!session || !activeLayer) {
    return null;
  }

  const hoveredNode = hoveredIdx >= 0 ? activeLayer.nodes[hoveredIdx] ?? null : null;
  const cursorDx = cursor.x - activeLayer.cx;
  const cursorDy = cursor.y - activeLayer.cy;
  const cursorDist = Math.hypot(cursorDx, cursorDy);
  const rayLen = Math.min(cursorDist, ringRadius + 38);
  const rayEndX =
    cursorDist > 2 ? activeLayer.cx + (cursorDx / cursorDist) * rayLen : activeLayer.cx;
  const rayEndY =
    cursorDist > 2 ? activeLayer.cy + (cursorDy / cursorDist) * rayLen : activeLayer.cy;

  const isImploding = Boolean(closingState);

  return (
    <div className="fixed inset-0 pointer-events-none select-none overflow-hidden">
      <style>{`
        @keyframes radialShockwave {
          0% { transform: translate(-50%, -50%) scale(0.18); opacity: 0.95; }
          100% { transform: translate(-50%, -50%) scale(1.38); opacity: 0; }
        }
        @keyframes radialSparkBurst {
          0% { transform: translate(-50%, -50%) rotate(var(--ang)) translateX(12px) scale(0.5); opacity: 1; }
          100% { transform: translate(-50%, -50%) rotate(var(--ang)) translateX(132px) scale(0.1); opacity: 0; }
        }
        @keyframes radialNodePop {
          0% {
            transform: translate(-50%, -50%) translate(0px, 0px) scale(0.22);
            opacity: 0;
          }
          68% {
            transform: translate(-50%, -50%) translate(calc(var(--tx) * 1.07), calc(var(--ty) * 1.07)) scale(1.05);
            opacity: 1;
          }
          100% {
            transform: translate(-50%, -50%) translate(var(--tx), var(--ty)) scale(1);
            opacity: 1;
          }
        }
        @keyframes radialHubPop {
          0% { transform: translate(-50%, -50%) scale(0.45); opacity: 0; }
          100% { transform: translate(-50%, -50%) scale(1); opacity: 1; }
        }
      `}</style>

      {/* Full-screen SVG layer for orbit halo & Maya direction ray */}
      <svg
        width={session.screenWidth}
        height={session.screenHeight}
        className="fixed inset-0 pointer-events-none"
      >
        <defs>
          <linearGradient id="radialRayGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FDE68A" stopOpacity="0.15" />
            <stop offset="100%" stopColor={hoveredNode?.accent || '#E9D5FF'} stopOpacity="0.92" />
          </linearGradient>
        </defs>

        {/* Outer subtle orbit halo */}
        <circle
          cx={activeLayer.cx}
          cy={activeLayer.cy}
          r={ringRadius}
          fill="none"
          stroke="rgba(216, 180, 254, 0.22)"
          strokeWidth="1.2"
          strokeDasharray="3 5"
          style={{
            opacity: isImploding ? 0 : 1,
            transition: 'opacity 130ms ease-out',
          }}
        />

        {/* Maya marking direction ray from center to cursor */}
        {!isImploding && cursorDist >= 14 && (
          <>
            <line
              x1={activeLayer.cx}
              y1={activeLayer.cy}
              x2={rayEndX}
              y2={rayEndY}
              stroke="url(#radialRayGrad)"
              strokeWidth={cursorDist >= DEAD_ZONE_R ? 2.6 : 1.5}
              strokeLinecap="round"
            />
            <circle
              cx={rayEndX}
              cy={rayEndY}
              r={cursorDist >= DEAD_ZONE_R ? 4 : 2.5}
              fill="#FEF08A"
            />
          </>
        )}
      </svg>

      {/* Center Explosion Shockwave & 8 Star Sparks on open / recenter */}
      <div key={`burst-${burstKey}`} className="fixed inset-0 pointer-events-none">
        <div
          className="fixed rounded-full"
          style={{
            left: activeLayer.cx,
            top: activeLayer.cy,
            width: ringRadius * 2,
            height: ringRadius * 2,
            border: `2px solid ${activeLayer.accent}`,
            boxShadow: `0 0 24px ${activeLayer.accent}`,
            animation: 'radialShockwave 320ms cubic-bezier(0.16, 1, 0.3, 1) forwards',
          }}
        />
        {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
          <span
            key={deg}
            className="fixed text-[13px] text-amber-200 drop-shadow-[0_0_6px_rgba(253,224,71,0.95)]"
            style={
              {
                left: activeLayer.cx,
                top: activeLayer.cy,
                '--ang': `${deg}deg`,
                animation: 'radialSparkBurst 360ms cubic-bezier(0.16, 1, 0.3, 1) forwards',
              } as React.CSSProperties
            }
          >
            ✦
          </span>
        ))}
      </div>

      {/* Radial Ring Nodes (Explosion Spring-Out from Center) */}
      {activeLayer.nodes.map((node, idx) => {
        const angle = activeLayer.anglesRad[idx] ?? -Math.PI / 2;
        const isHovered = hoveredIdx === idx;
        const isBackNode = node.id === BACK_NODE_ID;
        const isExecuted =
          closingState?.mode === 'execute' && closingState.executedId === node.id;
        const pushOut = isHovered ? 8 : 0;
        const tx = Math.round(Math.cos(angle) * (ringRadius + pushOut));
        const ty = Math.round(Math.sin(angle) * (ringRadius + pushOut));
        const accent = node.accent || '#C084FC';

        const pillBg = isBackNode
          ? isHovered
            ? 'linear-gradient(135deg, rgba(238, 242, 255, 0.96), rgba(224, 231, 255, 0.94))'
            : 'linear-gradient(135deg, rgba(30, 27, 75, 0.78), rgba(49, 46, 129, 0.74))'
          : node.danger
            ? isHovered
              ? 'linear-gradient(135deg, rgba(254, 226, 226, 0.97), rgba(254, 202, 202, 0.95))'
              : 'linear-gradient(135deg, rgba(69, 10, 10, 0.88), rgba(127, 29, 29, 0.84))'
            : isHovered
              ? 'linear-gradient(135deg, rgba(255, 255, 255, 0.97), rgba(243, 232, 255, 0.95))'
              : 'linear-gradient(135deg, rgba(24, 22, 58, 0.88), rgba(46, 32, 92, 0.85))';

        const textColor = isBackNode
          ? isHovered
            ? '#3730A3'
            : '#C7D2FE'
          : node.danger
            ? isHovered
              ? '#991B1B'
              : '#FECACA'
            : isHovered
              ? '#3B0764'
              : '#F8FAFC';

        return (
          <div
            key={`${activeLayer.key}-${node.id}`}
            className="fixed"
            style={
              {
                left: activeLayer.cx,
                top: activeLayer.cy,
                '--tx': `${tx}px`,
                '--ty': `${ty}px`,
                animation: isImploding
                  ? undefined
                  : `radialNodePop 250ms cubic-bezier(0.34, 1.56, 0.64, 1) ${idx * 16}ms both`,
                transform: isImploding
                  ? isExecuted
                    ? `translate(-50%, -50%) translate(${tx}px, ${ty}px) scale(1.22)`
                    : 'translate(-50%, -50%) translate(0px, 0px) scale(0.18)'
                  : undefined,
                opacity: isImploding ? (isExecuted ? 1 : 0) : node.disabled ? 0.42 : 1,
                transition: isImploding
                  ? 'transform 145ms cubic-bezier(0.4, 0, 1, 1), opacity 135ms ease-in'
                  : undefined,
                zIndex: isHovered ? 30 : 20,
              } as React.CSSProperties
            }
          >
            <div
              className="relative flex flex-col items-center justify-center min-w-[68px] px-2.5 py-1.5 rounded-[18px] transition-all duration-120"
              style={{
                background: pillBg,
                border: isExecuted
                  ? '2px solid #FDE047'
                  : isBackNode
                    ? isHovered
                      ? '2px solid #818CF8'
                      : '1.4px dashed rgba(165, 180, 252, 0.62)'
                    : isHovered
                      ? `2px solid ${accent}`
                      : '1.3px solid rgba(216, 180, 254, 0.38)',
                boxShadow: isExecuted
                  ? '0 0 24px rgba(253, 224, 71, 0.95)'
                  : isHovered
                    ? `0 6px 20px ${accent}66, inset 0 2px 3px rgba(255,255,255,0.9)`
                    : '0 4px 14px rgba(15, 23, 42, 0.5)',
                color: textColor,
                transform: isHovered && !isImploding ? 'scale(1.09)' : 'scale(1)',
                backdropFilter: 'blur(10px)',
              }}
            >
              {/* Toggle status indicator dot */}
              {node.kind === 'toggle' && (
                <span
                  className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full"
                  style={{
                    background: node.checked ? '#34D399' : 'transparent',
                    border: node.checked
                      ? '1px solid #A7F3D0'
                      : '1.3px solid rgba(148, 163, 184, 0.75)',
                    boxShadow: node.checked ? '0 0 6px rgba(52, 211, 153, 0.9)' : 'none',
                  }}
                />
              )}

              {/* Submenu chevron indicator (not shown on Back wedge) */}
              {node.kind === 'submenu' && !isBackNode && (
                <span
                  className="absolute top-1 right-1.5 text-[9px] font-bold"
                  style={{ color: isHovered ? '#7E22CE' : '#E9D5FF' }}
                >
                  ▸
                </span>
              )}

              <span className="text-[17px] leading-none mb-0.5">{node.icon}</span>
              <span className="text-[10.5px] font-semibold leading-tight whitespace-nowrap">
                {node.shortLabel || node.label}
              </span>

              {/* Dwell progress bar for submenu auto-dive, back-wedge pop, or danger confirm */}
              {isHovered &&
                dwellProgress > 0.04 &&
                (node.kind === 'submenu' || isBackNode || node.danger) && (
                  <div className="w-full h-1 rounded-full bg-black/15 overflow-hidden mt-1">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.round(dwellProgress * 100)}%`,
                        background: node.danger ? '#EF4444' : isBackNode ? '#818CF8' : accent,
                      }}
                    />
                  </div>
                )}
            </div>
          </div>
        );
      })}

      {/* Center Hub Medallion (Dead-Zone = Cancel on Release) */}
      <div
        key={`hub-${activeLayer.key}`}
        className="fixed flex flex-col items-center justify-center rounded-full text-center px-2"
        style={{
          left: activeLayer.cx,
          top: activeLayer.cy,
          width: DEAD_ZONE_R * 2,
          height: DEAD_ZONE_R * 2,
          animation: isImploding ? undefined : 'radialHubPop 200ms ease-out both',
          transform: isImploding
            ? 'translate(-50%, -50%) scale(0.35)'
            : 'translate(-50%, -50%) scale(1)',
          opacity: isImploding ? 0 : 1,
          transition: isImploding ? 'all 130ms ease-in' : undefined,
          background:
            hoveredIdx === -1
              ? 'radial-gradient(circle at 35% 30%, rgba(250, 245, 255, 0.95), rgba(233, 213, 255, 0.9))'
              : 'radial-gradient(circle at 35% 30%, rgba(30, 27, 75, 0.94), rgba(49, 46, 129, 0.9))',
          border:
            hoveredIdx === -1
              ? '2px solid rgba(192, 132, 252, 0.9)'
              : `1.8px solid ${hoveredNode?.accent || 'rgba(216, 180, 254, 0.7)'}`,
          boxShadow: '0 4px 18px rgba(15, 23, 42, 0.55), inset 0 2px 4px rgba(255,255,255,0.45)',
          color: hoveredIdx === -1 ? '#581C87' : '#F8FAFC',
          zIndex: 25,
        }}
      >
        {hoveredNode ? (
          <>
            <span className="text-[14px] leading-none">{hoveredNode.icon}</span>
            <span className="text-[9px] font-semibold leading-tight mt-0.5 line-clamp-2">
              {hoveredNode.id === BACK_NODE_ID
                ? '返回上层'
                : hoveredNode.danger && dwellProgress < 1
                  ? '按住确认'
                  : hoveredNode.kind === 'submenu'
                    ? '展开子轮盘'
                    : hoveredNode.shortLabel || hoveredNode.label}
            </span>
          </>
        ) : (
          <>
            <span className="text-[12px] leading-none font-bold">{activeLayer.icon}</span>
            <span className="text-[9px] font-semibold leading-tight mt-0.5">
              {layers.length > 1 ? `${activeLayer.title}` : '松手取消'}
            </span>
          </>
        )}
      </div>

      {/* Floating Full-Detail Caption Pill right above/below the wheel when hovering an item */}
      {hoveredNode && !isImploding && (
        <div
          className="fixed px-3 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap"
          style={{
            left: activeLayer.cx,
            top:
              activeLayer.cy > 220
                ? activeLayer.cy - ringRadius - 48
                : activeLayer.cy + ringRadius + 46,
            transform: 'translate(-50%, -50%)',
            background: 'rgba(15, 23, 42, 0.9)',
            border: `1.2px solid ${hoveredNode.accent || 'rgba(196, 181, 253, 0.6)'}`,
            boxShadow: '0 4px 14px rgba(15, 23, 42, 0.5)',
            color: '#F8FAFC',
            zIndex: 35,
          }}
        >
          {hoveredNode.icon} {hoveredNode.label}
          {hoveredNode.kind === 'toggle'
            ? hoveredNode.checked
              ? ' · 当前已开启'
              : ' · 当前已关闭'
            : ''}
        </div>
      )}
    </div>
  );
}
