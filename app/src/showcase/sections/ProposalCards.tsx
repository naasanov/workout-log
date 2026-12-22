import { useState } from 'react';
import { View } from 'react-native';
import { ProposalCard, ProposalCardSkeleton, countNodes, type ProposalNode } from '@/components/domain/ProposalCard';
import { Demo } from '../ui';

const ROUTINE: ProposalNode[] = [
  {
    id: 'chest',
    label: 'Chest',
    isNew: true,
    children: [
      { id: 'bench', label: 'Bench press', isNew: true, children: [{ id: 'bench-bb', label: 'Barbell', isNew: true }, { id: 'bench-db', label: 'Dumbbell', isNew: true }] },
      { id: 'fly', label: 'Cable fly with a very long name that would push the controls off a phone screen if it could', isNew: true, children: [{ id: 'fly-v', label: 'Cable', isNew: true }] },
    ],
  },
  { id: 'back', label: 'Back', isNew: true, children: [{ id: 'row', label: 'Barbell row', isNew: true }] },
];

function removeNode(nodes: ProposalNode[], id: string): ProposalNode[] {
  return nodes.filter((n) => n.id !== id).map((n) => ({ ...n, children: n.children && removeNode(n.children, id) }));
}

function renameNode(nodes: ProposalNode[], id: string, label: string): ProposalNode[] {
  return nodes.map((n) => ({ ...n, label: n.id === id ? label : n.label, children: n.children && renameNode(n.children, id, label) }));
}

function Batch() {
  const [nodes, setNodes] = useState(ROUTINE);
  const [editing, setEditing] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const total = countNodes(nodes);
  return (
    <ProposalCard
      testID="proposal-batch"
      status={done ? 'confirmed' : 'open'}
      summary={`New routine · ${nodes.length} muscle groups · ${total} items`}
      nodes={nodes}
      editingId={editing}
      onEditNode={setEditing}
      onRenameNode={(id, label) => setNodes((n) => renameNode(n, id, label))}
      onDeleteNode={(id) => setNodes((n) => removeNode(n, id))}
      onConfirm={() => setDone(true)}
      onDismiss={() => setNodes([])}
    />
  );
}

export function ProposalCards() {
  return (
    <View style={{ gap: 20, maxWidth: 440 }}>
      <Demo label="Single proposal">
        <ProposalCard testID="proposal-single" summary="Log protein shake" detail="Snacks · Today · 160 kcal, 30 g protein" onConfirm={() => {}} onDismiss={() => {}} />
      </Demo>
      <Demo label="Nested batch: tap the header to open the tree, tap a row to edit, trash to delete">
        <Batch />
      </Demo>
      <Demo label="Batch, tree open by default row edit">
        <ProposalCard defaultOpen testID="proposal-editing" summary="Log yesterday's push · 2 exercises" nodes={[{ id: 'w', label: 'Push, yesterday', children: [{ id: 'e1', label: 'Bench press, Barbell', detail: '3 sets' }, { id: 'e2', label: 'Cable fly', isNew: true, detail: '3 sets' }] }]} editingId="e2" onRenameNode={() => {}} />
      </Demo>
      <Demo label="Confirming">
        <ProposalCard testID="proposal-confirming" summary="Log protein shake" detail="Snacks · Today · 160 kcal" confirming />
      </Demo>
      <Demo label="Confirmed">
        <ProposalCard testID="proposal-confirmed-card" status="confirmed" summary="Log protein shake" />
      </Demo>
      <Demo label="Dismissed">
        <ProposalCard testID="proposal-dismissed-card" status="dismissed" summary="Log protein shake" />
      </Demo>
      <Demo label="Expired">
        <ProposalCard testID="proposal-expired-card" status="expired" summary="New routine · 4 muscle groups · 12 exercises" />
      </Demo>
      <Demo label="Replaced by a revision">
        <ProposalCard testID="proposal-updated-card" status="updated" summary="Log protein shake" />
      </Demo>
      <Demo label="Confirm failed: all or nothing, Retry">
        <ProposalCard testID="proposal-failed" summary="New routine · 2 muscle groups · 4 items" nodes={ROUTINE.slice(1)} error="Couldn't confirm. Nothing was changed." onRetry={() => {}} />
      </Demo>
      <Demo label="Long name">
        <ProposalCard testID="proposal-long" summary="Log Grandma's extra large slow-cooked Sunday pot roast with roasted carrots, parsnips and gravy for lunch" detail="Lunch · Today · A name this long still leaves the buttons in place" />
      </Demo>
      <Demo label="Skeleton">
        <ProposalCardSkeleton />
      </Demo>
    </View>
  );
}
