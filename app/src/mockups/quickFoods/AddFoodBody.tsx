import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Button, Icon, IconButton, ListRowSkeleton, Text, TextField, ToastView } from '@/components';
import { PinnedFoodRow, QuickFoodRowSkeleton, ReorderPinRow, SuggestedPinRow, type QuickFood } from '@/components/domain/QuickFoodRow';
import { PinnedFoodTile, PinnedFoodTileSkeleton, SuggestedPinCard } from '@/components/domain/QuickFoodTile';
import { useTheme } from '@/theme';
import { MEALS, MY_FOODS, SEARCH_RESULTS, type FoodResult, type Meal, type TrayItem } from './data';
import { SearchBar, Segmented, SectionLabel, SlimButton, TextButton } from './parts';

export type Suggestion = { food: QuickFood; reason: string } | null;

export type BodyConfig = {
  variant: 'A' | 'B';
  pins: QuickFood[];
  suggestion: Suggestion;
  recent: FoodResult[];
  loading?: boolean;
  tab?: 'add' | 'myfoods';
  query?: string;
  selected?: FoodResult | null;
  reorder?: boolean;
  tray: TrayItem[];
};

type Toast = { message: string; undo?: () => void } | null;

function ResultRow({ food, onPress, divider = true }: { food: FoodResult; onPress: () => void; divider?: boolean }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={`qf-result-${food.id}`}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: divider ? 1 : 0, borderBottomColor: colors.border, backgroundColor: pressed ? colors.surfaceMuted : 'transparent' })}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {food.name}
        </Text>
        <Text variant="caption" color={food.source === 'My foods' ? 'primary' : 'textMuted'} numberOfLines={1}>
          {food.serving} · {food.source}
        </Text>
      </View>
      <Text variant="label" color="textMuted">
        {food.kcal} kcal
      </Text>
    </Pressable>
  );
}

function FoodStep({ food, onBack, onAdd }: { food: FoodResult; onBack: () => void; onAdd: (amount: string, kcal: number) => void }) {
  const { colors, radii } = useTheme();
  const [unit, setUnit] = useState<'servings' | 'grams'>('servings');
  const [amount, setAmount] = useState('1');
  const [meal, setMeal] = useState<Meal>('Lunch');
  const n = Number.parseFloat(amount) || 0;
  const factor = unit === 'servings' ? n : n / food.servingGrams;
  const scaled = (v: number) => Math.round(v * factor);
  const stat = (label: string, v: string) => (
    <View style={{ flex: 1, alignItems: 'center', paddingVertical: 8, gap: 2 }}>
      <Text variant="bodyStrong">{v}</Text>
      <Text variant="caption" color="textMuted">
        {label}
      </Text>
    </View>
  );
  return (
    <View testID="qf-food-step" style={{ gap: 16, paddingBottom: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: -8 }}>
        <IconButton icon="arrow-back" label="Back to results" onPress={onBack} testID="qf-food-back" />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text variant="heading" numberOfLines={2}>
            {food.name}
          </Text>
          <Text variant="caption" color="textMuted">
            {food.serving} · {food.source}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-end' }}>
        <TextField label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" style={{ flex: 1 }} testID="qf-amount" />
        <View style={{ width: 150 }}>
          <Segmented
            testID="qf-unit"
            value={unit}
            onChange={(u) => {
              setUnit(u);
              setAmount(u === 'grams' ? String(food.servingGrams) : '1');
            }}
            options={[
              { value: 'servings', label: 'Servings' },
              { value: 'grams', label: 'Grams' },
            ]}
          />
        </View>
      </View>
      <View style={{ flexDirection: 'row', borderRadius: radii.md, backgroundColor: colors.surfaceMuted }}>
        {stat('kcal', String(scaled(food.kcal)))}
        {stat('protein', `${scaled(food.protein)} g`)}
        {stat('carbs', `${scaled(food.carbs)} g`)}
        {stat('fat', `${scaled(food.fat)} g`)}
      </View>
      <View style={{ gap: 6 }}>
        <Text variant="label" color="textMuted">
          Meal and date
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {MEALS.map((m) => (
            <Pressable key={m} accessibilityRole="button" accessibilityState={{ selected: m === meal }} onPress={() => setMeal(m)} style={{ minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', borderRadius: radii.pill, borderWidth: 1, borderColor: m === meal ? colors.primary : colors.borderStrong, backgroundColor: m === meal ? colors.primaryContainer : 'transparent' }}>
              <Text variant="label" style={{ color: m === meal ? colors.onPrimaryContainer : colors.text }}>
                {m}
              </Text>
            </Pressable>
          ))}
          <View style={{ minHeight: 44, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderStrong }}>
            <Icon name="calendar-outline" size={16} color="textMuted" />
            <Text variant="label">Today</Text>
          </View>
        </View>
      </View>
      <Button label="Add to tray" fullWidth testID="qf-add-to-tray" onPress={() => onAdd(unit === 'servings' ? `${amount} serving${n === 1 ? '' : 's'}` : `${amount} g`, scaled(food.kcal))} />
    </View>
  );
}

function TrayBar({ items, onRemove, onLog }: { items: TrayItem[]; onRemove: (id: string) => void; onLog: () => void }) {
  const { colors, radii } = useTheme();
  const [open, setOpen] = useState(false);
  const total = items.reduce((s, i) => s + i.kcal, 0);
  const label = items.length ? `Tray · ${items.length} item${items.length === 1 ? '' : 's'} · ${total} kcal` : 'Your tray';
  return (
    <View testID="qf-tray" style={{ borderRadius: radii.md, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surfaceRaised, overflow: 'hidden' }}>
      {open && items.length ? (
        <ScrollView style={{ maxHeight: 168 }} testID="qf-tray-items">
          {items.map((i) => (
            <View key={i.id} style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text variant="label" numberOfLines={1}>
                  {i.name}
                </Text>
                <Text variant="caption" color="textMuted" numberOfLines={1}>
                  {i.amount} · {i.kcal} kcal
                </Text>
              </View>
              <IconButton icon="trash-outline" label={`Remove ${i.name}`} color="textMuted" onPress={() => onRemove(i.id)} />
            </View>
          ))}
        </ScrollView>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 6, minHeight: 56 }}>
        <Pressable testID="qf-tray-toggle" accessibilityRole="button" accessibilityLabel={open ? 'Collapse tray' : 'Expand tray'} onPress={() => setOpen(!open)} style={{ flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name={open ? 'chevron-down' : 'chevron-up'} size={18} color="textMuted" />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text variant="label" numberOfLines={1}>
              {label}
            </Text>
            {items.length ? null : (
              <Text variant="caption" color="textMuted" numberOfLines={1}>
                Add foods here to log them as one dish
              </Text>
            )}
          </View>
        </Pressable>
        <Button label="Log" disabled={!items.length} onPress={onLog} testID="qf-tray-log" style={{ minHeight: 44, paddingHorizontal: 18, alignSelf: 'center' }} />
      </View>
    </View>
  );
}

/** The add-food drawer content: tabs, search, quick foods, entry points, recents, results, food step and tray. */
export function AddFoodBody({ config, height }: { config: BodyConfig; height: number }) {
  const [tab, setTab] = useState(config.tab ?? 'add');
  const [query, setQuery] = useState(config.query ?? '');
  const [selected, setSelected] = useState<FoodResult | null>(config.selected ?? null);
  const [pins, setPins] = useState(config.pins);
  const [suggestion, setSuggestion] = useState(config.suggestion);
  const [reorder, setReorder] = useState(!!config.reorder);
  const [tray, setTray] = useState(config.tray);
  const [logged, setLogged] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast>(null);

  const logPin = (p: QuickFood) => {
    setLogged(p.id);
    setToast({ message: `Logged to ${p.meal}`, undo: () => setLogged(null) });
  };
  const unpin = (p: QuickFood) => {
    const before = pins;
    setPins(pins.filter((x) => x.id !== p.id));
    setToast({ message: 'Unpinned', undo: () => setPins(before) });
  };
  const pinSuggestion = () => {
    if (!suggestion) return;
    setPins([...pins, suggestion.food]);
    setSuggestion(null);
    setToast({ message: 'Pinned' });
  };

  const searching = query.trim().length >= 2;
  const results = SEARCH_RESULTS.filter((r) => r.name.toLowerCase().includes(query.trim().toLowerCase()));
  const loading = !!config.loading;

  const pinned = loading ? (
    <View testID="qf-skeleton">
      <SectionLabel>Pinned</SectionLabel>
      {config.variant === 'A' ? (
        <>
          <QuickFoodRowSkeleton kind="pinned" />
          <QuickFoodRowSkeleton kind="pinned" />
          <View style={{ height: 8 }} />
          <QuickFoodRowSkeleton kind="suggested" />
        </>
      ) : (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <PinnedFoodTileSkeleton />
          <PinnedFoodTileSkeleton />
        </View>
      )}
    </View>
  ) : (
    <>
      {pins.length ? (
        <View testID="qf-pinned">
          <SectionLabel>Pinned</SectionLabel>
          {config.variant === 'A' ? (
            pins.map((p, i) => <PinnedFoodRow key={p.id} food={p} testID={`qf-pin-${p.id}`} divider={i < pins.length - 1} added={logged === p.id} onAdd={() => logPin(p)} />)
          ) : (
            <View style={{ gap: 8 }}>
              {Array.from({ length: Math.ceil(pins.length / 2) }, (_, r) => (
                <View key={r} style={{ flexDirection: 'row', gap: 8 }}>
                  {pins.slice(r * 2, r * 2 + 2).map((p) => (
                    <PinnedFoodTile key={p.id} food={p} testID={`qf-pin-${p.id}`} added={logged === p.id} onAdd={() => logPin(p)} />
                  ))}
                  {pins.slice(r * 2, r * 2 + 2).length === 1 ? <View style={{ flex: 1 }} /> : null}
                </View>
              ))}
            </View>
          )}
        </View>
      ) : null}
      {suggestion ? (
        <View style={{ marginTop: pins.length ? 8 : 0 }}>
          {pins.length ? null : <SectionLabel>Suggested</SectionLabel>}
          {config.variant === 'A' ? (
            <SuggestedPinRow testID="qf-suggestion" food={suggestion.food} reason={suggestion.reason} onPin={pinSuggestion} onDismiss={() => setSuggestion(null)} />
          ) : (
            <SuggestedPinCard testID="qf-suggestion" food={suggestion.food} reason={suggestion.reason} onPin={pinSuggestion} onDismiss={() => setSuggestion(null)} />
          )}
        </View>
      ) : null}
    </>
  );

  const entryPoints = (
    <View style={{ gap: 6, paddingTop: 12 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <SlimButton label="Enter manually" icon="create-outline" testID="qf-enter-manually" />
        <SlimButton label="Ask Peak to log it" icon="sparkles-outline" testID="qf-ask-peak" />
      </View>
      <Text variant="caption" color="textSubtle">
        Describe it or send photos and Peak will estimate it.
      </Text>
    </View>
  );

  const recent = (
    <View testID="qf-recent">
      <SectionLabel>Recent</SectionLabel>
      {loading ? (
        <>
          <ListRowSkeleton icon={false} />
          <ListRowSkeleton icon={false} />
          <ListRowSkeleton icon={false} divider={false} />
        </>
      ) : config.recent.length ? (
        config.recent.map((f, i) => <ResultRow key={f.id} food={f} divider={i < config.recent.length - 1} onPress={() => setSelected(f)} />)
      ) : (
        <Text variant="body" color="textMuted" testID="qf-recent-empty" style={{ paddingVertical: 12 }}>
          Foods you log show up here.
        </Text>
      )}
    </View>
  );

  const addTab = selected ? (
    <FoodStep
      food={selected}
      onBack={() => setSelected(null)}
      onAdd={(amount, kcal) => {
        setTray([...tray, { id: `n${tray.length}-${selected.id}`, name: selected.name, amount, kcal }]);
        setSelected(null);
        setQuery('');
      }}
    />
  ) : searching ? (
    <View testID="qf-results">
      {results.length ? (
        results.map((f, i) => <ResultRow key={f.id} food={f} divider={i < results.length - 1} onPress={() => setSelected(f)} />)
      ) : (
        <View style={{ paddingVertical: 24, gap: 12 }}>
          <Text variant="bodyStrong">No matches for "{query.trim()}"</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <SlimButton label="Enter manually" icon="create-outline" />
            <SlimButton label="Ask Peak to log it" icon="sparkles-outline" />
          </View>
        </View>
      )}
    </View>
  ) : (
    <View testID="qf-before-typing">
      {pinned}
      {entryPoints}
      {recent}
    </View>
  );

  const myFoodsTab = (
    <View testID="qf-myfoods">
      <SectionLabel right={pins.length ? <TextButton label={reorder ? 'Done' : 'Reorder'} onPress={() => setReorder(!reorder)} testID="qf-reorder-toggle" /> : undefined}>Pinned</SectionLabel>
      {loading ? (
        <>
          <QuickFoodRowSkeleton kind="reorder" />
          <QuickFoodRowSkeleton kind="reorder" divider={false} />
        </>
      ) : pins.length ? (
        <View testID="qf-pinned-list">
          {pins.map((p, i) =>
            reorder ? (
              <ReorderPinRow key={p.id} food={p} testID={`qf-reorder-${p.id}`} divider={i < pins.length - 1} dragging={i === 1} onUnpin={() => unpin(p)} />
            ) : (
              <PinnedFoodRow key={p.id} food={p} testID={`qf-pin-${p.id}`} divider={i < pins.length - 1} added={logged === p.id} onAdd={() => logPin(p)} />
            ),
          )}
        </View>
      ) : (
        <Text variant="body" color="textMuted" testID="qf-pinned-empty" style={{ paddingVertical: 12 }}>
          Pin a food from its menu to log it in one tap.
        </Text>
      )}
      <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 12 }}>
        <Text variant="overline" color="textSubtle">
          Foods and recipes
        </Text>
        <Button label="Create" icon="add" variant="secondary" style={{ minHeight: 44 }} testID="qf-create" />
      </View>
      {MY_FOODS.map((f, i) => (
        <ResultRow key={f.id} food={f} divider={i < MY_FOODS.length - 1} onPress={() => { setTab('add'); setSelected(f); }} />
      ))}
    </View>
  );

  return (
    <View testID="qf-body" style={{ height, gap: 8 }}>
      {selected ? null : (
        <View style={{ gap: 8 }}>
          <Segmented
            testID="qf-tabs"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'add', label: 'Search' },
              { value: 'myfoods', label: 'My foods' },
            ]}
          />
          {tab === 'add' ? <SearchBar value={query} onChange={setQuery} /> : null}
        </View>
      )}
      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 8 }}>
        {tab === 'add' ? addTab : myFoodsTab}
      </ScrollView>
      {toast ? (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: selected ? 8 : 76, zIndex: 2 }}>
          <ToastView message={toast.message} actionLabel={toast.undo ? 'Undo' : undefined} onAction={() => { toast.undo?.(); setToast(null); }} testID="qf-toast" />
        </View>
      ) : null}
      {selected ? null : <TrayBar items={tray} onRemove={(id) => setTray(tray.filter((t) => t.id !== id))} onLog={() => { setToast({ message: `Logged ${tray.length} item${tray.length === 1 ? '' : 's'} to Lunch` }); setTray([]); }} />}
    </View>
  );
}
