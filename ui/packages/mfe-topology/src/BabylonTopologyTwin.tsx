import { useEffect, useMemo, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { ActionManager } from '@babylonjs/core/Actions/actionManager';
import { ExecuteCodeAction } from '@babylonjs/core/Actions/directActions';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import '@babylonjs/core/Culling/ray';
import { Engine } from '@babylonjs/core/Engines/engine';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateLines } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { Scene } from '@babylonjs/core/scene';
import { Badge } from '@zenvora/design-system';
import type { ResolvedTheme } from '@zenvora/shell';
import type { TopologyEdge, TopologyNode } from './topologyApi';
import { topologyStyles } from './topology.stylex';

export interface BabylonTopologyTwinProps {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  theme: ResolvedTheme;
  selectedNodeId: string | null;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (id: string | null) => void;
}

function isJsdomEnvironment(): boolean {
  return typeof navigator !== 'undefined' && /\bjsdom\b/i.test(navigator.userAgent);
}

function hasWebGLContext(): boolean {
  if (isJsdomEnvironment() || typeof document === 'undefined') {
    return false;
  }
  try {
    const probe = document.createElement('canvas');
    return Boolean(
      probe.getContext('webgl2', { antialias: true }) ||
        probe.getContext('webgl', { antialias: true }),
    );
  } catch {
    return false;
  }
}

function nodeSeverityHex(node: TopologyNode): string {
  if (node.severity === 'critical' || (node.incident_count ?? 0) > 1) {
    return '#EF4444';
  }
  if (node.severity === 'warning' || (node.incident_count ?? 0) === 1) {
    return '#F59E0B';
  }
  if (node.severity === 'ok' || node.severity === 'info') {
    return '#10B981';
  }
  return '#38BDF8';
}

function tierY(entityType: string): number {
  const normalized = entityType.toLowerCase();
  if (normalized.includes('gateway') || normalized.includes('ingress')) {
    return 2.4;
  }
  if (normalized.includes('service') || normalized.includes('api')) {
    return 0.4;
  }
  if (normalized.includes('database') || normalized.includes('db') || normalized.includes('store')) {
    return -1.8;
  }
  return -0.6;
}

function computeNodePositions3D(nodes: TopologyNode[]): Map<string, Vector3> {
  const positions = new Map<string, Vector3>();
  const count = Math.max(nodes.length, 1);
  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  const spacing = 3.4;

  nodes.forEach((node, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = (col - (cols - 1) / 2) * spacing;
    const z = (row - (Math.ceil(count / cols) - 1) / 2) * spacing;
    const y = tierY(node.entity_type);
    positions.set(node.id, new Vector3(x, y, z));
  });

  return positions;
}

export function BabylonTopologyTwin({
  nodes,
  edges,
  theme,
  selectedNodeId,
  onSelectNode,
  onSelectEdge,
}: BabylonTopologyTwinProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fallbackCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<Engine | null>(null);
  const onSelectNodeRef = useRef(onSelectNode);
  const onSelectEdgeRef = useRef(onSelectEdge);
  onSelectNodeRef.current = onSelectNode;
  onSelectEdgeRef.current = onSelectEdge;

  const [webglUnavailable, setWebglUnavailable] = useState(false);

  useEffect(() => {
    return () => {
      const eng = engineRef.current;
      engineRef.current = null;
      if (eng) {
        try {
          eng.stopRenderLoop();
          eng.dispose();
        } catch {
          // Ignore WebGL context teardown errors.
        }
      }
    };
  }, []);

  const blastRadiusNodeIds = useMemo(() => {
    const neighbors = new Set<string>();
    if (!selectedNodeId) {
      return neighbors;
    }
    for (const edge of edges) {
      if (edge.source === selectedNodeId) {
        neighbors.add(edge.target);
      } else if (edge.target === selectedNodeId) {
        neighbors.add(edge.source);
      }
    }
    return neighbors;
  }, [edges, selectedNodeId]);

  useEffect(() => {
    if (webglUnavailable) {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    if (!engineRef.current && !hasWebGLContext()) {
      setWebglUnavailable(true);
      return;
    }

    let engine = engineRef.current;
    let scene: Scene | null = null;
    let resizeObserver: ResizeObserver | null = null;

    try {
      if (!engine) {
        engine = new Engine(canvas, true, {
          preserveDrawingBuffer: false,
          stencil: false,
          failIfMajorPerformanceCaveat: false,
        });
        engineRef.current = engine;
      }
      scene = new Scene(engine);
      scene.clearColor =
        theme === 'dark'
          ? new Color4(0x12 / 255, 0x14 / 255, 0x17 / 255, 1)
          : new Color4(0xf5 / 255, 0xf6 / 255, 0xf8 / 255, 1);

      const camera = new ArcRotateCamera(
        'topo-3d-camera',
        -Math.PI / 3,
        Math.PI / 3,
        16,
        Vector3.Zero(),
        scene,
      );
      camera.lowerRadiusLimit = 6;
      camera.upperRadiusLimit = 32;
      camera.attachControl(canvas, true);

      const hemi = new HemisphericLight('topo-3d-hemi', new Vector3(0, 1, 0), scene);
      hemi.intensity = theme === 'dark' ? 0.85 : 0.95;

      const positions = computeNodePositions3D(nodes);

      nodes.forEach((node) => {
        if (!scene) return;
        const pos = positions.get(node.id) ?? Vector3.Zero();
        const isSelected = node.id === selectedNodeId;
        const isNeighbor = blastRadiusNodeIds.has(node.id);
        const scale = isSelected ? 1.3 : isNeighbor ? 1.12 : 1.0;

        const isService = node.entity_type.toLowerCase().includes('service');
        const mesh = isService
          ? CreateSphere(`node-${node.id}`, { diameter: 1.3 * scale }, scene)
          : CreateBox(`node-${node.id}`, { size: 1.2 * scale }, scene);
        mesh.position = pos;

        const mat = new StandardMaterial(`node-mat-${node.id}`, scene);
        const baseColor = Color3.FromHexString(nodeSeverityHex(node));
        mat.diffuseColor = baseColor;
        mat.emissiveColor = isSelected
          ? baseColor.scale(0.55)
          : isNeighbor
            ? baseColor.scale(0.35)
            : baseColor.scale(0.12);
        mesh.material = mat;

        mesh.actionManager = new ActionManager(scene);
        mesh.actionManager.registerAction(
          new ExecuteCodeAction(ActionManager.OnPickTrigger, () => {
            onSelectNodeRef.current(node.id);
          }),
        );
      });

      edges.forEach((edge) => {
        if (!scene) return;
        const from = positions.get(edge.source);
        const to = positions.get(edge.target);
        if (!from || !to) return;

        const isBlastEdge =
          selectedNodeId !== null &&
          (edge.source === selectedNodeId || edge.target === selectedNodeId);
        const line = CreateLines(
          `edge-${edge.id}`,
          { points: [from, to] },
          scene,
        );
        line.color = isBlastEdge
          ? Color3.FromHexString('#14B8A6')
          : theme === 'dark'
            ? Color3.FromHexString('#475569')
            : Color3.FromHexString('#94A3B8');
        line.actionManager = new ActionManager(scene);
        line.actionManager.registerAction(
          new ExecuteCodeAction(ActionManager.OnPickTrigger, () => {
            onSelectEdgeRef.current(edge.id);
          }),
        );
      });

      const reducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      engine.runRenderLoop(() => {
        if (!scene) return;
        if (!reducedMotion) {
          camera.alpha += 0.0014;
        }
        scene.render();
      });

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => {
          engine?.resize();
        });
        resizeObserver.observe(canvas);
      }
    } catch {
      try {
        engine?.stopRenderLoop();
        scene?.dispose();
      } catch {
        // Ignore WebGL cleanup errors.
      }
      setWebglUnavailable(true);
      return;
    }

    return () => {
      resizeObserver?.disconnect();
      try {
        engine?.stopRenderLoop();
        scene?.dispose();
      } catch {
        // Ignore WebGL cleanup errors.
      }
    };
  }, [blastRadiusNodeIds, edges, nodes, selectedNodeId, theme, webglUnavailable]);

  useEffect(() => {
    if (!webglUnavailable || isJsdomEnvironment()) {
      return;
    }
    const canvas2d = fallbackCanvasRef.current;
    if (!canvas2d) {
      return;
    }

    try {
      const ctx = canvas2d.getContext('2d');
      if (!ctx) {
        return;
      }

      const width = canvas2d.width;
      const height = canvas2d.height;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = theme === 'dark' ? '#050505' : '#F5F6F8';
      ctx.fillRect(0, 0, width, height);

      const nodePoints = new Map<string, { x: number; y: number }>();
      const count = Math.max(nodes.length, 1);
      nodes.forEach((node, idx) => {
        const x = Math.round(((idx + 0.5) / count) * (width - 80) + 40);
        const y = Math.round(height / 2 + (idx % 2 === 0 ? -24 : 24));
        nodePoints.set(node.id, { x, y });
      });

      edges.forEach((edge) => {
        const from = nodePoints.get(edge.source);
        const to = nodePoints.get(edge.target);
        if (!from || !to) return;
        const isBlastEdge =
          selectedNodeId !== null &&
          (edge.source === selectedNodeId || edge.target === selectedNodeId);
        ctx.strokeStyle = isBlastEdge
          ? '#14B8A6'
          : theme === 'dark'
            ? '#475569'
            : '#94A3B8';
        ctx.lineWidth = isBlastEdge ? 2.5 : 1.5;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
      });

      nodes.forEach((node) => {
        const pt = nodePoints.get(node.id);
        if (!pt) return;
        const isSelected = node.id === selectedNodeId;
        const isNeighbor = blastRadiusNodeIds.has(node.id);
        ctx.fillStyle = nodeSeverityHex(node);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isSelected ? 12 : isNeighbor ? 10 : 8, 0, Math.PI * 2);
        ctx.fill();
        if (isSelected || isNeighbor) {
          ctx.strokeStyle = theme === 'dark' ? '#F8FAFC' : '#0F172A';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      });
    } catch {
      // Ignore 2D canvas draw errors in non-canvas environments.
    }
  }, [blastRadiusNodeIds, edges, nodes, selectedNodeId, theme, webglUnavailable]);

  if (webglUnavailable) {
    return (
      <div
        data-testid="topology-3d-fallback"
        {...stylex.props(topologyStyles.fallbackBox)}
      >
        <div {...stylex.props(topologyStyles.fallbackHeader)}>
          <Badge tone="warn">2D Fallback · WebGL unavailable</Badge>
          <span {...stylex.props(topologyStyles.subtitle)}>
            {nodes.length} entities · {edges.length} links
            {selectedNodeId ? ` · ${blastRadiusNodeIds.size} blast-radius neighbors` : ''}
          </span>
        </div>

        <canvas
          ref={fallbackCanvasRef}
          width={640}
          height={140}
          aria-label="2D Service Topology Fallback Canvas"
          {...stylex.props(topologyStyles.fallbackCanvas)}
        />

        <div {...stylex.props(topologyStyles.fallbackNodeList)}>
          {nodes.map((node) => {
            const isSelected = node.id === selectedNodeId;
            const isNeighbor = blastRadiusNodeIds.has(node.id);
            return (
              <button
                key={node.id}
                type="button"
                aria-pressed={isSelected}
                data-blast-neighbor={isNeighbor ? 'true' : undefined}
                onClick={() => onSelectNode(node.id)}
                {...stylex.props(
                  topologyStyles.fallbackNodeBtn,
                  isSelected && topologyStyles.fallbackNodeBtnActive,
                  isNeighbor && topologyStyles.fallbackBlastNeighbor,
                )}
              >
                <span {...stylex.props(topologyStyles.fallbackNodeName)}>{node.label}</span>
                <span {...stylex.props(topologyStyles.fallbackNodeMeta)}>
                  {node.entity_type} · {node.severity ?? 'ok'}
                  {isNeighbor ? ' · blast-radius' : ''}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      data-testid="topology-3d-canvas"
      aria-label="3D Service Topology Twin"
      {...stylex.props(topologyStyles.graphCanvas)}
    />
  );
}
