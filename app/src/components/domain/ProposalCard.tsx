import { useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { useTheme } from '@/theme';
import { Button } from '../Button';
import { Icon } from '../Icon';
import { IconButton } from '../IconButton';
import { SkeletonGroup, SkeletonLine } from '../Skeleton';
import { Text } from '../Text';

export type ProposalNode = { id: string; label: string; detail?: string; isNew?: boolean; children?: ProposalNode[] };

export type ProposalStatus = 'open' | 'confirmed' | 'dismissed' | 'expired' | 'updated';

type Props = {
  /** Batches start with their tree open. */
  defaultOpen?: boolean;
  /** The one-line summary, e.g. "New routine · 4 muscle groups · 12 exercises". */
  summary: string;
  detail?: string;
  /** A nested batch; omit for a single proposal. */
  nodes?: ProposalNode[];
  status?: ProposalStatus;
  confirming?: boolean;
  /** Confirm failed; nothing was changed and Retry runs it again. */
  error?: string;
  editingId?: string | null;
  onConfirm?: () => void;
  onDismiss?: () => void;
  onRetry?: () => void;
  onEditNode?: (id: string | null) => void;
  onRenameNode?: (id: string, label: string) => void;
  onDeleteNode?: (id: string) => void;
  testID?: string;
};

export function countNodes(nodes: ProposalNode[] = []): number {
  return nodes.reduce((n, node) => n + 1 + countNodes(node.children), 0);
}

const RESOLVED: Record<Exclude<ProposalStatus, 'open'>, { icon: 'checkmark-circle' | 'close-circle-outline' | 'time-outline' | 'refresh-outline'; label: string }> = {
  confirmed: { icon: 'checkmark-circle', label: 'Confirmed' },
  dismissed: { icon: 'close-circle-outline', label: 'Dismissed' },
  expired: { icon: 'time-outline', label: 'Expired' },
  updated: { icon: 'refresh-outline', label: 'Updated below' },
};

/** A compact confirm card. Batches open into an indented tree whose rows edit in place. */
export function ProposalCard({ summary, detail, nodes, status = 'open', confirming, error, editingId, onConfirm, onDismiss, onRetry, onEditNode, onRenameNode, onDeleteNode, defaultOpen = false, testID = 'proposal' }: Props) {
  const { colors, radii } = useTheme();
  const [open, setOpen] = useState(defaultOpen);
  const batch = !!nodes && nodes.length > 0;

  if (status !== 'open') {
    const r = RESOLVED[status];
    return (
      <View testID={`${testID}-${status}`} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceMuted, opacity: status === 'confirmed' ? 1 : 0.75 }}>
        <Icon name={r.icon} size={18} color={status === 'confirmed' ? 'success' : 'textMuted'} />
        <Text variant="label" color={status === 'confirmed' ? 'success' : 'textMuted'}>
          {r.label}
        </Text>
        <Text variant="caption" color="textMuted" numberOfLines={1} style={{ flex: 1, minWidth: 0, textDecorationLine: status === 'confirmed' ? 'none' : 'line-through' }}>
          {summary}
        </Text>
      </View>
    );
  }

  return (
    <View testID={testID} style={{ borderRadius: radii.lg, borderWidth: 1, borderColor: error ? colors.danger : colors.borderStrong, backgroundColor: colors.surface, overflow: 'hidden' }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', paddingLeft: 12 }}>
        <Pressable
          testID={`${testID}-header`}
          accessibilityRole={batch ? 'button' : undefined}
          accessibilityState={batch ? { expanded: open } : undefined}
          accessibilityLabel={batch ? `${open ? 'Hide' : 'Show'} details: ${summary}` : undefined}
          disabled={!batch}
          onPress={() => setOpen((o) => !o)}
          style={{ flex: 1, minWidth: 0, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10 }}
        >
          {batch ? <Icon name={open ? 'chevron-down' : 'chevron-forward'} size={18} color="textMuted" /> : <Icon name="sparkles-outline" size={18} color="primary" />}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text variant="bodyStrong" numberOfLines={2}>
              {summary}
            </Text>
            {detail ? (
              <Text variant="caption" color="textMuted" numberOfLines={2}>
                {detail}
              </Text>
            ) : null}
          </View>
        </Pressable>
        <IconButton icon="close" label="Dismiss proposal" color="textMuted" onPress={onDismiss} testID={`${testID}-dismiss`} />
      </View>

      {batch && open ? (
        <View testID={`${testID}-tree`} style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          {nodes!.map((n) => (
            <TreeRow key={n.id} node={n} depth={0} editingId={editingId} onEdit={onEditNode} onRename={onRenameNode} onDelete={onDeleteNode} testID={testID} />
          ))}
        </View>
      ) : null}

      {error ? (
        <View testID={`${testID}-error`} accessibilityRole="alert" style={{ marginHorizontal: 12, marginBottom: 8, padding: 10, borderRadius: radii.md, backgroundColor: colors.dangerContainer, flexDirection: 'row', gap: 8 }}>
          <Icon name="alert-circle-outline" size={18} color="danger" />
          <Text variant="caption" color="danger" style={{ flex: 1, minWidth: 0 }}>
            {error}
          </Text>
        </View>
      ) : null}

      <View style={{ paddingHorizontal: 12, paddingBottom: 12 }}>
        <Button
          label={error ? 'Retry' : batch ? 'Confirm all' : 'Confirm'}
          onPress={error ? onRetry : onConfirm}
          loading={confirming}
          fullWidth
          testID={`${testID}-confirm`}
        />
      </View>
    </View>
  );
}

function TreeRow({ node, depth, editingId, onEdit, onRename, onDelete, testID }: { node: ProposalNode; depth: number; editingId?: string | null; onEdit?: (id: string | null) => void; onRename?: (id: string, label: string) => void; onDelete?: (id: string) => void; testID: string }) {
  const { colors, radii } = useTheme();
  const editing = editingId === node.id;
  const below = countNodes(node.children);
  return (
    <View style={{ marginLeft: depth === 0 ? 0 : 12, borderLeftWidth: depth === 0 ? 0 : 1, borderLeftColor: colors.border, paddingLeft: depth === 0 ? 0 : 8 }}>
      <View testID={`${testID}-row-${node.id}`} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        {editing ? (
          <TextInput
            testID={`${testID}-input-${node.id}`}
            accessibilityLabel="Edit item"
            autoFocus
            value={node.label}
            onChangeText={(t) => onRename?.(node.id, t)}
            onBlur={() => onEdit?.(null)}
            onSubmitEditing={() => onEdit?.(null)}
            style={{ flex: 1, minWidth: 0, minHeight: 44, fontSize: 16, color: colors.text, backgroundColor: colors.surfaceMuted, borderRadius: radii.sm, borderWidth: 1, borderColor: colors.primary, paddingHorizontal: 10, outlineStyle: 'none' } as object}
          />
        ) : (
          <Pressable testID={`${testID}-edit-${node.id}`} accessibilityRole="button" accessibilityLabel={`Edit ${node.label}`} onPress={() => onEdit?.(node.id)} style={{ flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ flexShrink: 1, minWidth: 0 }}>
              <Text variant={depth === 0 ? 'bodyStrong' : 'body'} numberOfLines={1}>
                {node.label}
              </Text>
              {node.detail || below > 0 ? (
                <Text variant="caption" color="textMuted" numberOfLines={1}>
                  {[node.detail, below > 0 ? `${below} ${below === 1 ? 'item' : 'items'} inside` : null].filter(Boolean).join(' · ')}
                </Text>
              ) : null}
            </View>
            {node.isNew ? (
              <View style={{ backgroundColor: colors.primaryContainer, borderRadius: radii.pill, paddingHorizontal: 8, paddingVertical: 2 }}>
                <Text variant="caption" style={{ color: colors.onPrimaryContainer, fontWeight: '600' }}>
                  New
                </Text>
              </View>
            ) : null}
          </Pressable>
        )}
        <IconButton icon="trash-outline" label={below > 0 ? `Delete ${node.label} and ${below} inside` : `Delete ${node.label}`} color="textMuted" onPress={() => onDelete?.(node.id)} testID={`${testID}-delete-${node.id}`} />
      </View>
      {node.children?.map((c) => (
        <TreeRow key={c.id} node={c} depth={depth + 1} editingId={editingId} onEdit={onEdit} onRename={onRename} onDelete={onDelete} testID={testID} />
      ))}
    </View>
  );
}

export function ProposalCardSkeleton({ testID = 'proposal-skeleton' }: { testID?: string }) {
  const { colors, radii } = useTheme();
  return (
    <SkeletonGroup testID={testID} style={{ gap: 10, padding: 12, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
      <SkeletonLine width="70%" height={16} />
      <SkeletonLine width="45%" height={12} />
      <SkeletonLine height={48} />
    </SkeletonGroup>
  );
}
