import type { CRDTStore } from '../store/crdt';
import type { CanvasElement, ConnectorStyle, ConnectorType } from '../types/canvas';
import type { WorkflowTemplate, WorkflowTemplateNode } from '../workflow/generator';

export interface StudioTemplateNode extends WorkflowTemplateNode {
  fontFamily?: string;
  fontSize?: number;
  textAlign?: 'left' | 'center' | 'right';
  borderStyle?: 'solid' | 'dashed' | 'none';
  borderColor?: string;
}

export interface StudioTemplateConnection {
  fromIndex: number;
  toIndex: number;
  label?: string;
  color?: string;
  connectorType?: ConnectorType;
  connectorStyle?: ConnectorStyle;
  arrowStart?: boolean;
  arrowEnd?: boolean;
}

export interface StudioTemplate extends WorkflowTemplate {
  nodes: StudioTemplateNode[];
  connections: StudioTemplateConnection[];
}

export const STUDIO_TEMPLATE_IDS = [
  'mobile_app_planning',
  'system_architecture',
  'kanban',
  'product_moodboard'
] as const;

export const TEMPLATES_GALLERY: Record<string, StudioTemplate> = {
  mobile_app_planning: {
    title: 'Mobile App Planning',
    description: 'End-to-end iOS/Android roadmap with Onboarding frames, CRDT core, and Release flow',
    category: 'Product & Mobile',
    nodes: [
      {
        type: 'frame',
        title: '1. Onboarding & Auth',
        color: '#1e293b',
        x: -540,
        y: -180,
        w: 320,
        h: 360
      },
      {
        type: 'sticky',
        title: 'Biometric FaceID + Magic Link Sign-In Flow',
        color: '#fef08a',
        x: -515,
        y: -135,
        w: 270,
        h: 115
      },
      {
        type: 'rectangle',
        title: 'OAuth Token Refresh + Workspace Picker',
        color: '#bfdbfe',
        x: -515,
        y: 25,
        w: 270,
        h: 110,
        borderColor: '#3b82f6'
      },
      {
        type: 'frame',
        title: '2. Core Studio & Offline Sync',
        color: '#1e293b',
        x: -160,
        y: -180,
        w: 340,
        h: 360
      },
      {
        type: 'rectangle',
        title: '60 FPS Mobile Canvas Viewport + Gestures',
        color: '#bbf7d0',
        x: -130,
        y: -135,
        w: 280,
        h: 115,
        borderColor: '#10b981'
      },
      {
        type: 'sticky',
        title: 'Offline Yjs IndexedDB Queue & Conflict UI',
        color: '#ddd6fe',
        x: -130,
        y: 25,
        w: 280,
        h: 115
      },
      {
        type: 'frame',
        title: '3. QA & Release Train',
        color: '#1e293b',
        x: 240,
        y: -180,
        w: 310,
        h: 360
      },
      {
        type: 'sticky',
        title: 'TestFlight Beta + Telemetry Frame Budget (<16ms)',
        color: '#fed7aa',
        x: 265,
        y: -135,
        w: 260,
        h: 115
      },
      {
        type: 'circle',
        title: 'v2.0 App Store Launch',
        color: '#fbcfe8',
        x: 325,
        y: 20,
        w: 140,
        h: 140,
        textAlign: 'center',
        borderColor: '#ec4899'
      }
    ],
    connections: [
      {
        fromIndex: 1,
        toIndex: 4,
        label: 'session ready',
        color: '#3b82f6',
        connectorType: 'curved',
        connectorStyle: 'solid',
        arrowEnd: true
      },
      {
        fromIndex: 2,
        toIndex: 5,
        label: 'auth keys',
        color: '#8b5cf6',
        connectorType: 'elbow',
        connectorStyle: 'dashed',
        arrowEnd: true
      },
      {
        fromIndex: 4,
        toIndex: 7,
        label: 'release build',
        color: '#10b981',
        connectorType: 'curved',
        connectorStyle: 'solid',
        arrowEnd: true
      },
      {
        fromIndex: 7,
        toIndex: 8,
        label: 'ship',
        color: '#ec4899',
        connectorType: 'straight',
        connectorStyle: 'solid',
        arrowEnd: true
      }
    ]
  },

  system_architecture: {
    title: 'System Architecture',
    description: 'Hybrid WebGL client, Web Worker media pipeline, Yjs relay, and durable disk storage',
    category: 'Engineering',
    nodes: [
      {
        type: 'frame',
        title: 'Browser Client (60 FPS)',
        color: '#1e293b',
        x: -500,
        y: -160,
        w: 310,
        h: 320
      },
      {
        type: 'rectangle',
        title: 'PixiJS v8 #gpu-stage + Overlay',
        color: '#bfdbfe',
        x: -475,
        y: -115,
        w: 260,
        h: 95,
        fontFamily: "'Space Grotesk', sans-serif",
        borderColor: '#3b82f6'
      },
      {
        type: 'sticky',
        title: 'OffscreenCanvas WebP Media Worker',
        color: '#fef08a',
        x: -475,
        y: 20,
        w: 260,
        h: 100
      },
      {
        type: 'frame',
        title: 'Backend Relay & Persistence',
        color: '#1e293b',
        x: -90,
        y: -160,
        w: 580,
        h: 320
      },
      {
        type: 'rectangle',
        title: 'Node.js Yjs WebSocket Relay + Media API',
        color: '#bbf7d0',
        x: -60,
        y: -50,
        w: 250,
        h: 110,
        borderColor: '#10b981'
      },
      {
        type: 'sticky',
        title: '100ms Binary Journal + 500-op Snapshot Compaction',
        color: '#ddd6fe',
        x: 240,
        y: -115,
        w: 220,
        h: 100,
        fontFamily: "'JetBrains Mono', Consolas, monospace",
        fontSize: 12
      },
      {
        type: 'sticky',
        title: 'Static /uploads/<uuid>.webp Asset Store',
        color: '#fed7aa',
        x: 240,
        y: 25,
        w: 220,
        h: 100
      }
    ],
    connections: [
      {
        fromIndex: 1,
        toIndex: 4,
        label: 'Yjs binary delta',
        color: '#3b82f6',
        connectorType: 'curved',
        connectorStyle: 'solid',
        arrowStart: true,
        arrowEnd: true
      },
      {
        fromIndex: 2,
        toIndex: 4,
        label: 'POST /api/upload',
        color: '#f59e0b',
        connectorType: 'elbow',
        connectorStyle: 'dashed',
        arrowEnd: true
      },
      {
        fromIndex: 4,
        toIndex: 5,
        label: 'journal flush',
        color: '#8b5cf6',
        connectorType: 'straight',
        arrowEnd: true
      },
      {
        fromIndex: 4,
        toIndex: 6,
        label: 'write webp',
        color: '#10b981',
        connectorType: 'straight',
        arrowEnd: true
      }
    ]
  },

  kanban: {
    title: 'Sprint Kanban',
    description: 'Agile sprint board with Backlog, In Progress, Review, and Done swimlanes',
    category: 'Agile',
    nodes: [
      { type: 'frame', title: 'Backlog', color: '#1e293b', x: -510, y: -170, w: 290, h: 350 },
      { type: 'sticky', title: 'Wire Media Tab Drag-and-Drop Upload', color: '#fef08a', x: -485, y: -125, w: 240, h: 110 },
      { type: 'sticky', title: 'Add SVG Connector Label Export', color: '#bfdbfe', x: -485, y: 15, w: 240, h: 110 },

      { type: 'frame', title: 'In Progress', color: '#1e293b', x: -170, y: -170, w: 290, h: 350 },
      { type: 'sticky', title: '7 Google Fonts WebGL Text Refresh', color: '#fed7aa', x: -145, y: -125, w: 240, h: 110 },
      { type: 'sticky', title: 'Atomic Template Placement & Undo', color: '#ddd6fe', x: -145, y: 15, w: 240, h: 110 },

      { type: 'frame', title: 'Done', color: '#1e293b', x: 170, y: -170, w: 290, h: 350 },
      { type: 'sticky', title: 'PixiJS v8 SpatialGrid(320) Culling', color: '#bbf7d0', x: 195, y: -125, w: 240, h: 110 },
      { type: 'sticky', title: 'Dark-Mode Studio Chrome & Modals', color: '#bbf7d0', x: 195, y: 15, w: 240, h: 110 }
    ],
    connections: [
      {
        fromIndex: 1,
        toIndex: 4,
        label: 'next',
        color: '#3b82f6',
        connectorType: 'curved',
        connectorStyle: 'dashed',
        arrowEnd: true
      },
      {
        fromIndex: 4,
        toIndex: 7,
        label: 'verified',
        color: '#10b981',
        connectorType: 'curved',
        connectorStyle: 'solid',
        arrowEnd: true
      }
    ]
  },

  product_moodboard: {
    title: 'Product Moodboard',
    description: 'Visual identity board combining editorial typography, palette chips, and studio notes',
    category: 'Creative Studio',
    nodes: [
      {
        type: 'frame',
        title: 'Studio Visual Direction',
        color: '#1e293b',
        x: -440,
        y: -190,
        w: 880,
        h: 390
      },
      {
        type: 'rectangle',
        title: 'Editorial Serif Headline — Playfair Display',
        color: '#ffffff',
        x: -410,
        y: -145,
        w: 390,
        h: 115,
        fontFamily: "'Playfair Display', Georgia, serif",
        fontSize: 20,
        borderColor: '#0f172a'
      },
      {
        type: 'sticky',
        title: 'Warm tactile drafting paper meets crisp dark studio chrome.',
        color: '#fef08a',
        x: -410,
        y: 0,
        w: 390,
        h: 150,
        fontFamily: "'Caveat', cursive",
        fontSize: 20
      },
      {
        type: 'circle',
        title: 'Accent #FF4D00',
        color: '#fed7aa',
        x: 30,
        y: -140,
        w: 135,
        h: 135,
        textAlign: 'center',
        borderColor: '#FF4D00'
      },
      {
        type: 'circle',
        title: 'Slate #0F172A',
        color: '#bfdbfe',
        x: 210,
        y: -140,
        w: 135,
        h: 135,
        textAlign: 'center',
        borderColor: '#0f172a'
      },
      {
        type: 'rectangle',
        title: 'Spec Token: border-radius 8px · 60 FPS GPU Stage',
        color: '#bbf7d0',
        x: 30,
        y: 35,
        w: 370,
        h: 115,
        fontFamily: "'JetBrains Mono', Consolas, monospace",
        fontSize: 13,
        borderStyle: 'dashed',
        borderColor: '#10b981'
      }
    ],
    connections: [
      {
        fromIndex: 1,
        toIndex: 3,
        label: 'accent pairing',
        color: '#FF4D00',
        connectorType: 'curved',
        arrowEnd: true
      },
      {
        fromIndex: 2,
        toIndex: 5,
        label: 'design token',
        color: '#10b981',
        connectorType: 'elbow',
        connectorStyle: 'dotted',
        arrowEnd: true
      }
    ]
  },

  brainstorming: {
    title: 'Collaborative Brainstorming Board',
    description: 'Divergent idea generation across 4 themed quadrants with voting dots',
    category: 'Ideation',
    nodes: [
      { type: 'rectangle', title: '💡 Theme 1: 10x Product Features', color: '#bfdbfe', x: -350, y: -200, w: 260, h: 60 },
      { type: 'sticky', title: 'Local-first offline CRDT sync without lag', color: '#bfdbfe', x: -350, y: -120, w: 260, h: 100 },
      { type: 'rectangle', title: '⚡ Theme 2: Developer Experience', color: '#bbf7d0', x: -50, y: -200, w: 260, h: 60 },
      { type: 'sticky', title: 'Spatial indexing for 10,000+ nodes', color: '#bbf7d0', x: -50, y: -120, w: 260, h: 100 }
    ],
    connections: []
  },

  swot: {
    title: 'SWOT Analysis Matrix',
    description: 'Strengths, Weaknesses, Opportunities, and Threats strategic assessment',
    category: 'Strategy',
    nodes: [
      { type: 'rectangle', title: '💪 Strengths (Internal)', color: '#bbf7d0', x: -300, y: -160, w: 320, h: 60 },
      { type: 'sticky', title: '• Proven 60 FPS WebGL rendering\n• Yjs character-level Y.Text\n• Instant offline resilience', color: '#bbf7d0', x: -300, y: -80, w: 320, h: 140 },
      { type: 'rectangle', title: '⚠️ Weaknesses (Internal)', color: '#fef08a', x: 60, y: -160, w: 320, h: 60 },
      { type: 'sticky', title: '• Memory budget on huge bitmaps\n• Cross-device onboarding latency', color: '#fef08a', x: 60, y: -80, w: 320, h: 140 }
    ],
    connections: []
  },

  architecture: {
    title: 'Distributed System Architecture',
    description: 'Clients, WebSocket gateway, CRDT state storage, and backups',
    category: 'Engineering',
    nodes: [
      { type: 'rectangle', title: '🖥️ Client A (Browser / PWA)', color: '#bfdbfe', x: -450, y: -80, w: 220, h: 90 },
      { type: 'rectangle', title: '📱 Client B (Mobile / Peer)', color: '#fbcfe8', x: -450, y: 100, w: 220, h: 90 },
      { type: 'rectangle', title: '🌐 Node.js Relay Server (Port 3000)', color: '#fef08a', x: -140, y: 10, w: 260, h: 100 },
      { type: 'sticky', title: '💾 Disk Backups & Snapshots', color: '#bbf7d0', x: 200, y: -80, w: 230, h: 90 }
    ],
    connections: [
      { fromIndex: 0, toIndex: 2, label: 'WebSocket' },
      { fromIndex: 1, toIndex: 2, label: 'WebSocket' },
      { fromIndex: 2, toIndex: 3, label: 'Journal Persistence' }
    ]
  },

  user_journey: {
    title: 'User Journey Map',
    description: 'Stage-by-stage user experience mapping with touchpoints',
    category: 'Product Design',
    nodes: [
      { type: 'rectangle', title: 'Stage 1: Discovery', color: '#bfdbfe', x: -400, y: -120, w: 220, h: 60 },
      { type: 'sticky', title: 'Opens studio link. Zero-latency WebGL canvas loads immediately.', color: '#bfdbfe', x: -400, y: -40, w: 220, h: 100 },
      { type: 'rectangle', title: 'Stage 2: Collaboration', color: '#bbf7d0', x: -120, y: -120, w: 220, h: 60 },
      { type: 'sticky', title: 'Edits concurrently offline; syncs automatically upon reconnect.', color: '#bbf7d0', x: -120, y: -40, w: 220, h: 100 }
    ],
    connections: [
      { fromIndex: 0, toIndex: 2 }
    ]
  }
};

/**
 * Places a curated template centered around `centerPoint` inside a single atomic
 * Yjs `localOrigin` transaction so one `Ctrl+Z` cleanly reverts the entire template.
 */
export function placeTemplate(
  templateId: string,
  store: CRDTStore,
  centerPoint: { x: number; y: number }
): string[] {
  const tpl = TEMPLATES_GALLERY[templateId];
  if (!tpl || tpl.nodes.length === 0) return [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of tpl.nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.w);
    maxY = Math.max(maxY, node.y + node.h);
  }

  const tplCenterX = (minX + maxX) * 0.5;
  const tplCenterY = (minY + maxY) * 0.5;
  const dx = Math.round(centerPoint.x - tplCenterX);
  const dy = Math.round(centerPoint.y - tplCenterY);

  const createdNodeIds: string[] = [];
  const allCreatedIds: string[] = [];

  store.stopCapturing();
  store.transact(() => {
    for (const node of tpl.nodes) {
      const extraProps: Partial<CanvasElement> = {};
      if (node.workflowNode) extraProps.workflowNode = { ...node.workflowNode };
      if (node.fontFamily) extraProps.fontFamily = node.fontFamily;
      if (node.fontSize) extraProps.fontSize = node.fontSize;
      if (node.textAlign) extraProps.textAlign = node.textAlign;
      if (node.borderStyle) extraProps.borderStyle = node.borderStyle;
      if (node.borderColor) extraProps.borderColor = node.borderColor;

      const id = store.createElement(
        node.type,
        node.x + dx,
        node.y + dy,
        node.title,
        node.color,
        node.w,
        node.h,
        undefined,
        undefined,
        extraProps
      );
      createdNodeIds.push(id);
      allCreatedIds.push(id);
    }

    for (const conn of tpl.connections) {
      const fromId = createdNodeIds[conn.fromIndex];
      const toId = createdNodeIds[conn.toIndex];
      if (!fromId || !toId) continue;

      const connId = store.createElement(
        'connector',
        0,
        0,
        conn.label || '',
        conn.color || '#60a5fa',
        0,
        0,
        fromId,
        toId,
        {
          connectorType: conn.connectorType || 'curved',
          connectorStyle: conn.connectorStyle || 'solid',
          connectorLabel: conn.label,
          arrowStart: conn.arrowStart,
          arrowEnd: conn.arrowEnd !== undefined ? conn.arrowEnd : true
        }
      );
      allCreatedIds.push(connId);
    }
  }, store.localOrigin);
  store.stopCapturing();

  return allCreatedIds;
}
