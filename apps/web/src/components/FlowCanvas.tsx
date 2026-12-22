import { Background, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, type Connection, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useMemo } from 'react';

/** Bentuk minimal node alur yang dipahami kanvas (selaras dengan FlowNode di Automation.tsx). */
export interface CNode { id: string; type: string; text?: string; prompt?: string; tag?: string; note?: string; formId?: string; options?: { id: string; label: string; next?: string }[]; next?: string; pos?: { x: number; y: number } }

export const NODE_TITLE: Record<string, string> = { message: 'Pesan', choice: 'Pilihan', collect: 'Tanya data', form: 'Formulir', tag: 'Beri tag', handover: 'Serahkan ke staf', ai: 'Beralih ke AI', end: 'Selesai' };
const TONE: Record<string, string> = { message: '#64748b', choice: '#4f46e5', collect: '#0ea5e9', form: '#0d9488', tag: '#d97706', handover: '#dc2626', ai: '#7c3aed', end: '#475569' };

const summary = (n: CNode) => (n.type === 'choice' || n.type === 'message' ? n.text : n.type === 'collect' ? n.prompt : n.type === 'tag' ? `#${n.tag ?? ''}` : n.type === 'handover' ? n.note : n.type === 'end' ? n.text : '') || '';

/** Susunan awal berlapis (BFS dari node awal) bagi node tanpa posisi tersimpan. */
export function autoLayout(nodes: CNode[], startId: string): Record<string, { x: number; y: number }> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depth = new Map<string, number>();
  const q = [startId];
  depth.set(startId, 0);
  while (q.length) {
    const id = q.shift()!;
    const n = byId.get(id);
    if (!n) continue;
    for (const nx of [n.next, ...(n.options ?? []).map((o) => o.next)]) if (nx && byId.has(nx) && !depth.has(nx)) { depth.set(nx, depth.get(id)! + 1); q.push(nx); }
  }
  let extra = Math.max(0, ...depth.values()) + 1;
  for (const n of nodes) if (!depth.has(n.id)) depth.set(n.id, extra++);
  const rows = new Map<number, number>();
  const out: Record<string, { x: number; y: number }> = {};
  for (const n of nodes) { const d = depth.get(n.id)!; const r = rows.get(d) ?? 0; rows.set(d, r + 1); out[n.id] = { x: d * 300, y: r * 190 }; }
  return out;
}

function FlowNodeView({ data, selected }: NodeProps<Node<{ n: CNode; start: boolean }>>) {
  const { n, start } = data;
  const color = TONE[n.type] ?? '#64748b';
  const opts = n.type === 'choice' ? (n.options ?? []) : [];
  return (
    <div className={`w-56 rounded-xl border bg-white text-xs shadow-sm ${selected ? 'ring-2 ring-indigo-400' : ''}`} style={{ borderColor: color }}>
      <Handle type="target" position={Position.Left} style={{ background: color }} />
      <div className="flex items-center gap-1 rounded-t-xl px-2 py-1 font-semibold text-white" style={{ background: color }}>
        {NODE_TITLE[n.type] ?? n.type}{start && <span className="ml-auto rounded bg-white/25 px-1 text-[10px]">AWAL</span>}
      </div>
      <div className="line-clamp-3 min-h-8 px-2 py-1.5 text-slate-600 [overflow-wrap:anywhere]">{summary(n) || <span className="text-slate-300">(kosong)</span>}</div>
      {opts.map((o) => (
        <div key={o.id} className="relative border-t border-slate-100 px-2 py-1 pr-4 text-slate-500">
          <span className="line-clamp-1">{o.label}</span>
          <Handle type="source" id={o.id} position={Position.Right} style={{ background: color, top: '50%' }} />
        </div>
      ))}
      {['message', 'collect', 'form', 'tag'].includes(n.type) && <Handle type="source" id="next" position={Position.Right} style={{ background: color }} />}
    </div>
  );
}
const nodeTypes = { flow: FlowNodeView };

/** Kanvas visual alur chat (React Flow): seret node, sambungkan panah, pilih node untuk diedit. */
export function FlowCanvas({ nodes, startNodeId, selectedId, onSelect, onChange }: { nodes: CNode[]; startNodeId: string; selectedId: string | null; onSelect: (id: string | null) => void; onChange: (nodes: CNode[]) => void }) {
  const layout = useMemo(() => autoLayout(nodes, startNodeId), [nodes.map((n) => n.id).join(), startNodeId]);
  const rfNodes: Node<{ n: CNode; start: boolean }>[] = nodes.map((n) => ({ id: n.id, type: 'flow', position: n.pos ?? layout[n.id] ?? { x: 0, y: 0 }, data: { n, start: n.id === startNodeId }, selected: n.id === selectedId }));
  const edges: Edge[] = nodes.flatMap((n) => [
    ...(n.next ? [{ id: `${n.id}:next`, source: n.id, sourceHandle: 'next', target: n.next }] : []),
    ...(n.options ?? []).filter((o) => o.next).map((o) => ({ id: `${n.id}:${o.id}`, source: n.id, sourceHandle: o.id, target: o.next! })),
  ]).map((e) => ({ ...e, markerEnd: { type: MarkerType.ArrowClosed }, style: { strokeWidth: 1.5 } }));
  const setNext = (src: string, handle: string | null | undefined, target: string | undefined) =>
    onChange(nodes.map((n) => (n.id !== src ? n : handle && handle !== 'next' ? { ...n, options: (n.options ?? []).map((o) => (o.id === handle ? { ...o, next: target } : o)) } : { ...n, next: target })));
  const onConnect = (c: Connection) => c.source && c.target && c.source !== c.target && setNext(c.source, c.sourceHandle, c.target);
  return (
    <div className="h-[56vh] min-h-72 w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
      <ReactFlowProvider>
        <ReactFlow
          nodes={rfNodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
          minZoom={0.3}
          deleteKeyCode={['Backspace', 'Delete']}
          onNodeClick={(_e, n) => onSelect(n.id)}
          onPaneClick={() => onSelect(null)}
          onNodeDragStop={(_e, n) => onChange(nodes.map((x) => (x.id === n.id ? { ...x, pos: { x: Math.round(n.position.x), y: Math.round(n.position.y) } } : x)))}
          onConnect={onConnect}
          onEdgesDelete={(del) => del.forEach((e) => setNext(e.source, e.sourceHandle, undefined))}
          nodesDraggable
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={20} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </ReactFlowProvider>
    </div>
  );
}
