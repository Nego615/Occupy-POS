import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import './ItemEditor.css';
import { Button } from '../components/Button';
import { ItemTile } from '../components/ItemTile';
import { Mono, formatCost, formatMoney } from '../components/Mono';
import { Pill, PillRow } from '../components/Pill';
import { StatusChip } from '../components/StatusChip';
import { Switch } from '../components/Switch';
import {
  categoryPath,
  categoryTree,
  parseUnits,
  parseVolume,
  roundStock,
  stockState,
  titleCase,
  unitsLabel,
  type CategoryId,
  type Portion,
  type RecipePart,
  type StockState,
} from '../data/catalog';
import { exchangeRate } from '../data/settings';
import { activeCurrency, isAmountText, toCost } from '../lib/currency';
import { usePos } from '../lib/store';

/** Tile colors offered in the editor, matching the mockup's swatch row. */
const SWATCHES = ['#ff4b2e', '#8a5cf6', '#1fae5c', '#0e7bd6', '#e0a300', '#121212'];

type ItemDraft = {
  name: string;
  /** Kept as a string so the field can hold partial input while typing. */
  price: string;
  category: CategoryId;
  color: string;
  description: string;
  available: boolean;
  openPrice: boolean;
  /** Off for items sold without counting stock. */
  tracked: boolean;
  /** Strings for the same reason as price. */
  stock: string;
  lowStockAt: string;
  /** Buying-in details; blank means not set. */
  cost: string;
  supplierId: string;
  parLevel: string;
  portions: PortionDraft[];
  /** How portions are sized — a share of a unit, or millilitres poured from it. */
  measure: Measure;
  /** Millilitres in one unit, when portions are measured in ml. */
  unitSize: string;
  /** What it's made from, for an untracked item — poured off each ingredient's stock. */
  recipe: RecipeDraft[];
};

/** A recipe row as typed: the ingredient, and how much — ml for a sized bottle, else units. */
type RecipeDraft = { id: string; itemId: string; amount: string };

/** A portion's size as a share of one unit ("1/2"), or — for drinks — millilitres poured ("25"). */
type Measure = 'share' | 'ml';

/**
 * A portion row as typed — strings, like the rest of the draft. For a recipe
 * item, `sizeAmounts` holds any per-ingredient override for this size, keyed by
 * ingredient id; a blank or missing entry falls back to the base recipe scaled
 * by the size's share.
 */
type PortionDraft = { id: string; label: string; price: string; units: string; sizeAmounts?: Record<string, string> };

let portionSeq = 0;

const BLANK: ItemDraft = {
  name: '',
  price: '',
  // Filled with the first category when the editor opens.
  category: '',
  color: SWATCHES[0],
  description: '',
  available: true,
  openPrice: false,
  tracked: true,
  // Blank, not 0 — a new item's count has to be entered, never assumed.
  stock: '',
  // Filled from the Settings low-stock default when the editor opens.
  lowStockAt: '',
  cost: '',
  supplierId: '',
  parLevel: '',
  portions: [],
  measure: 'share',
  unitSize: '',
  recipe: [],
};

/** Millilitres as typed — "25", "25 ml", "5 cl", "1 l"; null unless it's above 0. */
function parseMl(text: string): number | null {
  const t = text.trim();
  if (!/^\d*\.?\d+$/.test(t)) return parseVolume(t);
  const n = Number(t);
  return n > 0 ? n : null;
}

/** A unit size in millilitres, up to 100 litres; null if it isn't one. */
function parseUnitSize(text: string): number | null {
  const ml = parseMl(text);
  return ml !== null && ml <= 100_000 ? ml : null;
}

/** The stock one portion row uses, as typed in `measure` against a `unitSize`-ml unit; null if unreadable. */
function rowUnits(text: string, measure: Measure, unitSize: number | undefined): number | null {
  if (measure === 'share') return parseUnits(text);
  const ml = parseMl(text);
  return ml !== null && unitSize ? ml / unitSize : null;
}

/** A row's share typed out in `measure` — "1/2", or "375" ml from a 750 ml unit. */
function rowText(units: number, measure: Measure, unitSize: number | undefined): string {
  return measure === 'ml' && unitSize ? String(Math.round(units * unitSize * 100) / 100) : unitsLabel(units);
}

/**
 * Why a portion row can't be saved, or null if it can. `others` are the rest
 * of the rows; `unitSize` is the item's millilitres per unit, if it has one.
 */
function portionError(
  row: PortionDraft,
  others: PortionDraft[],
  measure: Measure,
  unitSize: number | undefined,
): string | null {
  const label = row.label.trim().toLowerCase();
  if (!label) return 'Name the portion, like Half.';
  if (label === 'whole') return 'The whole item is already offered — name the portion something else.';
  if (others.some((o) => o.label.trim().toLowerCase() === label)) return 'Two portions can’t share a name.';
  if (!(isAmountText(row.price) && Number.parseFloat(row.price) > 0)) {
    return `Enter the portion’s price above ${formatMoney(0)}.`;
  }
  if (measure === 'ml') {
    // Without a size there's nothing to measure against — that error shows by the size.
    if (!unitSize) return null;
    const units = rowUnits(row.units, measure, unitSize);
    if (units === null) return 'Enter how much it pours in ml, like 25.';
    if (units > 10) return 'A portion can’t pour more than ten units.';
    return null;
  }
  const units = parseUnits(row.units);
  if (units === null || units > 10) return 'Enter its share of one unit, like 1/2 or 0.25.';
  return null;
}

/** A recipe row's amount — ml from a sized bottle, else units; null unless it's above 0. */
function recipeAmount(text: string, ml: boolean): number | null {
  if (ml) return parseMl(text);
  const t = text.trim();
  return /^\d*\.?\d+$/.test(t) && Number(t) > 0 ? Number(t) : parseUnits(t);
}

/** Why a recipe row can't be saved, or null if it can. `ml` is whether its ingredient pours in ml. */
function recipeError(row: RecipeDraft, others: RecipeDraft[], ml: boolean): string | null {
  if (!row.itemId) return 'Pick the ingredient.';
  if (others.some((o) => o.itemId === row.itemId)) return 'That ingredient is already in the recipe.';
  const amount = recipeAmount(row.amount, ml);
  if (amount === null) return ml ? 'Enter how much it pours in ml, like 60.' : 'Enter how many it uses, like 1.';
  if (ml ? amount > 10_000 : amount > 10) return ml ? 'A recipe can’t pour more than 10 litres.' : 'A recipe can’t use more than ten.';
  return null;
}

/** Stock counts: whole units, no sign, up to 9999. */
const WHOLE_NUMBER = /^\d{1,4}$/;

const STOCK_CHIP: Record<StockState, { status: 'open' | 'occupied'; label: string }> = {
  in: { status: 'open', label: 'In stock' },
  low: { status: 'occupied', label: 'Low' },
  out: { status: 'occupied', label: 'Sold out' },
};

export function ItemEditor() {
  const { itemId } = useParams();
  const navigate = useNavigate();

  const { catalog, categories, updateItem, createItem, deleteItem, settings, suppliers, can, canEditCategory } =
    usePos();
  const creating = itemId === 'new';
  const item = creating ? undefined : catalog.find((i) => i.id === itemId);
  // The kitchen only files items under the categories it's let edit.
  const editable = categoryTree(categories)
    .map(({ category }) => category)
    .filter((c) => canEditCategory(c.id));

  const saved: ItemDraft = useMemo(
    () =>
      item
        ? {
            name: item.name,
            // In the currency's own precision — "6500" in shillings, "6.50" in dollars.
            price: item.price.toFixed(activeCurrency().decimals),
            category: item.category,
            color: item.color,
            description: item.description ?? '',
            available: item.available,
            openPrice: item.openPrice ?? false,
            tracked: !item.untracked,
            stock: String(item.stock),
            lowStockAt: String(item.lowStockAt ?? settings.lowStockDefault),
            cost: item.cost !== undefined ? String(item.cost) : '',
            supplierId: item.supplierId ?? '',
            parLevel: item.parLevel !== undefined ? String(item.parLevel) : '',
            portions: (item.portions ?? []).map((p) => ({
              id: p.id,
              label: p.label,
              price: p.price.toFixed(activeCurrency().decimals),
              units: rowText(p.units, item.unitSize ? 'ml' : 'share', item.unitSize),
              sizeAmounts: p.recipe?.length
                ? Object.fromEntries(p.recipe.map((r) => [r.itemId, String(r.amount)]))
                : undefined,
            })),
            measure: item.unitSize ? 'ml' : 'share',
            unitSize: item.unitSize !== undefined ? String(item.unitSize) : '',
            recipe: (item.recipe ?? []).map((r) => ({ id: r.itemId, itemId: r.itemId, amount: String(r.amount) })),
          }
        : { ...BLANK, category: editable[0]?.id ?? '', lowStockAt: String(settings.lowStockDefault) },
    // Categories are read once, for a new item's starting pick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [item, settings.lowStockDefault],
  );

  const [draft, setDraft] = useState<ItemDraft>(saved);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const set = <K extends keyof ItemDraft>(key: K, value: ItemDraft[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  const priceValue = Number.parseFloat(draft.price);
  const priceValid = isAmountText(draft.price) && priceValue > 0;
  const nameValid = draft.name.trim().length > 0;
  const categoryValid = editable.some((c) => c.id === draft.category);
  // An existing item's stock is changed on the Stock page, through the ledger — only new items set it here.
  const stockValid = !creating || !draft.tracked || WHOLE_NUMBER.test(draft.stock);
  const costValid = draft.cost === '' || isAmountText(draft.cost);
  const parValid = draft.parLevel === '' || WHOLE_NUMBER.test(draft.parLevel);
  const lowValid = !draft.tracked || WHOLE_NUMBER.test(draft.lowStockAt);
  const stockValue = creating ? Number.parseInt(draft.stock, 10) || 0 : item?.stock ?? 0;
  const lowValue = Number.parseInt(draft.lowStockAt, 10) || 0;
  const draftStock = draft.tracked && stockValid && lowValid ? stockState({ stock: stockValue, lowStockAt: lowValue }, settings.lowStockDefault) : null;
  // Only measured portions need a size; measuring by share leaves it unset.
  const unitSize = draft.measure === 'ml' ? (parseUnitSize(draft.unitSize) ?? undefined) : undefined;
  const unitSizeValid = draft.measure === 'share' || unitSize !== undefined;
  const portionErrors = draft.portions.map((row, i) =>
    portionError(row, draft.portions.filter((_, j) => j !== i), draft.measure, unitSize),
  );
  const portionsValid = unitSizeValid && portionErrors.every((e) => e === null);
  // Recipes pour from stock that's counted, and not from another recipe.
  const ingredients = catalog.filter((i) => !i.untracked && !i.recipe?.length && i.id !== item?.id);
  const pourMl = (row: RecipeDraft) => !!catalog.find((i) => i.id === row.itemId)?.unitSize;
  const recipeRows = draft.tracked ? [] : draft.recipe;
  const recipeErrors = recipeRows.map((row, i) =>
    recipeError(row, recipeRows.filter((_, j) => j !== i), pourMl(row)),
  );
  const recipeValid = recipeErrors.every((e) => e === null);

  // For a recipe item, the ingredients each size can override the amount of.
  const recipeIngredients = recipeRows
    .filter((r) => r.itemId && recipeAmount(r.amount, pourMl(r)) !== null)
    .map((r) => {
      const ml = pourMl(r);
      return { itemId: r.itemId, name: catalog.find((i) => i.id === r.itemId)!.name, ml, base: recipeAmount(r.amount, ml)! };
    });
  // A size's default amount of an ingredient — the base scaled by its share.
  const sizeShare = (row: PortionDraft) => rowUnits(row.units, draft.measure, unitSize) ?? 1;
  const sizeDefault = (row: PortionDraft, base: number) => roundStock(base * sizeShare(row));
  const sizeAmountError = (text: string, ml: boolean): string | null => {
    const t = text.trim();
    if (!t) return null;
    const amount = recipeAmount(t, ml);
    if (amount === null) return ml ? 'ml, like 60.' : 'units, like 0.5.';
    if (ml ? amount > 10_000 : amount > 10) return ml ? 'Max 10 litres.' : 'Max ten.';
    return null;
  };
  const sizeAmountsValid = draft.portions.every((row) =>
    recipeIngredients.every((ing) => sizeAmountError(row.sizeAmounts?.[ing.itemId] ?? '', ing.ml) === null),
  );

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const canSave =
    (creating || dirty) &&
    priceValid &&
    nameValid &&
    categoryValid &&
    stockValid &&
    lowValid &&
    costValid &&
    parValid &&
    portionsValid &&
    recipeValid &&
    sizeAmountsValid;

  const setRecipeRow = (index: number, patch: Partial<RecipeDraft>) =>
    set(
      'recipe',
      draft.recipe.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );

  function addRecipeRow() {
    set('recipe', [...draft.recipe, { id: `r${Date.now().toString(36)}${++portionSeq}`, itemId: '', amount: '' }]);
  }

  const setPortion = (index: number, patch: Partial<PortionDraft>) =>
    set(
      'portions',
      draft.portions.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );

  // A per-size override for one ingredient; clearing it falls back to the
  // proportional default, and an empty set drops the override entirely.
  const setSizeAmount = (index: number, itemId: string, value: string) =>
    set(
      'portions',
      draft.portions.map((row, i) => {
        if (i !== index) return row;
        const next = { ...(row.sizeAmounts ?? {}) };
        if (value.trim() === '') delete next[itemId];
        else next[itemId] = value;
        return { ...row, sizeAmounts: Object.keys(next).length ? next : undefined };
      }),
    );

  // The first portion starts as a half at half the price — the usual case.
  function addPortion() {
    const first = draft.portions.length === 0;
    const half = priceValid ? (priceValue / 2).toFixed(activeCurrency().decimals) : '';
    set('portions', [
      ...draft.portions,
      {
        id: `p${Date.now().toString(36)}${++portionSeq}`,
        label: first ? 'Half' : '',
        price: first ? half : '',
        units: first ? rowText(0.5, draft.measure, unitSize) : '',
      },
    ]);
  }

  // Rows already typed are carried over to the new measure where they can be,
  // so a half becomes 375 ml from a 750 ml bottle and back.
  function setMeasure(measure: Measure) {
    const size = parseUnitSize(draft.unitSize) ?? undefined;
    setDraft((prev) => ({
      ...prev,
      measure,
      portions: prev.portions.map((row) => {
        const units = rowUnits(row.units, prev.measure, size);
        return units === null || !size ? row : { ...row, units: rowText(units, measure, size) };
      }),
    }));
  }
  const draftCategory = categoryPath(categories, draft.category);

  // A stale link to a deleted item lands here rather than on someone else's item.
  // Every item belongs to a category, so a new shop makes one first.
  if (creating && categories.length === 0 && can('catalog')) {
    return (
      <div className="editor">
        <header className="editor__bar">
          <div className="editor__bar-left">
            <button
              type="button"
              className="editor__back"
              onClick={() => navigate('/admin/items')}
              aria-label="Back to items"
            >
              <span aria-hidden="true">&larr;</span>
            </button>
            <div className="editor__title">New item</div>
          </div>
        </header>
        <div className="editor__missing">
          <p>Items are sorted into categories, and there aren’t any yet. Create one first.</p>
          <Button onClick={() => navigate('/admin/categories')}>Create a category</Button>
        </div>
      </div>
    );
  }

  // The kitchen with no categories to file under, or opening an item outside them.
  const outside = !!item && !canEditCategory(item.category);
  if ((creating && editable.length === 0) || outside) {
    return (
      <div className="editor">
        <header className="editor__bar">
          <div className="editor__bar-left">
            <button
              type="button"
              className="editor__back"
              onClick={() => navigate('/admin/items')}
              aria-label="Back to items"
            >
              <span aria-hidden="true">&larr;</span>
            </button>
            <div className="editor__title">{outside ? item!.name : 'New item'}</div>
          </div>
        </header>
        <div className="editor__missing">
          <p>
            {outside
              ? `This item is under ${categoryPath(categories, item!.category)}, which the kitchen can’t edit. A manager can open it to the kitchen in Settings, under Kitchen menu.`
              : 'No categories are open to the kitchen yet. A manager can choose them in Settings, under Kitchen menu.'}
          </p>
          <Button onClick={() => navigate('/admin/items')}>Back to items</Button>
        </div>
      </div>
    );
  }

  if (!creating && !item) {
    return (
      <div className="editor">
        <header className="editor__bar">
          <div className="editor__bar-left">
            <button
              type="button"
              className="editor__back"
              onClick={() => navigate('/admin/items')}
              aria-label="Back to items"
            >
              <span aria-hidden="true">&larr;</span>
            </button>
            <div className="editor__title">Item not found</div>
          </div>
        </header>
        <div className="editor__missing">
          <p>This item isn’t in the catalog any more — it may have been deleted.</p>
          <Button onClick={() => navigate('/admin/items')}>Back to items</Button>
        </div>
      </div>
    );
  }

  function save() {
    const fields = {
      name: draft.name.trim(),
      price: priceValue,
      category: draft.category,
      color: draft.color,
      description: draft.description.trim() || undefined,
      available: draft.available,
      openPrice: draft.openPrice || undefined,
      untracked: draft.tracked ? undefined : true,
      cost: draft.cost === '' ? undefined : Number(draft.cost),
      supplierId: draft.supplierId || undefined,
      parLevel: draft.parLevel === '' ? undefined : Number(draft.parLevel),
      portions: draft.portions.length
        ? draft.portions.map((p): Portion => {
            const share = rowUnits(p.units, draft.measure, unitSize)!;
            // A size with any typed override freezes its own full recipe — every
            // ingredient at its override, or the proportional default.
            const overridden =
              recipeIngredients.length > 0 &&
              recipeIngredients.some((ing) => (p.sizeAmounts?.[ing.itemId] ?? '').trim() !== '');
            const recipe = overridden
              ? recipeIngredients.map((ing): RecipePart => {
                  const typed = p.sizeAmounts?.[ing.itemId]?.trim();
                  return { itemId: ing.itemId, amount: typed ? recipeAmount(typed, ing.ml)! : roundStock(ing.base * share) };
                })
              : undefined;
            return {
              id: p.id,
              label: p.label.trim(),
              price: Number.parseFloat(p.price),
              units: share,
              ...(recipe ? { recipe } : {}),
            };
          })
        : undefined,
      unitSize,
      recipe: recipeRows.length
        ? recipeRows.map((r): RecipePart => ({ itemId: r.itemId, amount: recipeAmount(r.amount, pourMl(r))! }))
        : undefined,
      // Left at the Settings default, it stays unset so it keeps following the default.
      lowStockAt:
        item?.lowStockAt === undefined && lowValue === settings.lowStockDefault
          ? undefined
          : lowValue,
    };
    if (item) updateItem(item.id, fields);
    else createItem({ ...fields, stock: stockValue });
    navigate('/admin/items');
  }

  function remove() {
    if (!item) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }
    deleteItem(item.id);
    navigate('/admin/items');
  }

  return (
    <div className="editor">
      <header className="editor__bar">
        <div className="editor__bar-left">
          <button
            type="button"
            className="editor__back"
            onClick={() => navigate(-1)}
            aria-label="Back"
          >
            <span aria-hidden="true">&larr;</span>
          </button>
          <div>
            <div className="editor__title">{creating ? 'New item' : 'Edit item'}</div>
            <div className="editor__sub">{draftCategory} catalog</div>
          </div>
        </div>
        <div className="editor__actions">
          {item && (
            <Button
              variant="secondary"
              size="sm"
              className={confirmingDelete ? 'editor__delete--confirm' : undefined}
              onClick={remove}
              onBlur={() => setConfirmingDelete(false)}
            >
              {confirmingDelete ? 'Confirm delete' : 'Delete'}
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setDraft(saved)}
            disabled={!dirty}
          >
            Discard
          </Button>
          <Button size="sm" onClick={save} disabled={!canSave}>
            {creating ? 'Create item' : 'Save item'}
          </Button>
        </div>
      </header>

      <div className="editor__body">
        <form className="editor__form" onSubmit={(e) => e.preventDefault()}>
          <div className="field">
            <label className="field__label" htmlFor="item-name">
              Item name
            </label>
            <input
              id="item-name"
              type="text"
              value={draft.name}
              onChange={(e) => set('name', e.target.value)}
            />
            {!nameValid && (
              <p className="field__error">Give the item a name before saving.</p>
            )}
          </div>

          <div className="field">
            <label className="field__label" htmlFor="item-price">
              Price
            </label>
            <div className="price-input">
              <span className="price-input__symbol mono" aria-hidden="true">
                {activeCurrency().symbol}
              </span>
              <input
                id="item-price"
                className="mono"
                type="text"
                inputMode="decimal"
                value={draft.price}
                onChange={(e) => set('price', e.target.value)}
                aria-describedby={priceValid ? undefined : 'price-error'}
              />
            </div>
            {!priceValid && (
              <p className="field__error" id="price-error">
                Enter a price above {formatMoney(0)}
                {activeCurrency().decimals === 0 ? ' — whole amounts only' : ''}.
              </p>
            )}
          </div>

          {/* Stock is the number staff come back to most, so it gets its own
              panel and the largest figure on the form. */}
          <section className="stock-panel" aria-labelledby="stock-heading">
            <div className="toggle-row">
              <div>
                <div className="toggle-row__label">Track stock</div>
                <div className="toggle-row__sub" id="tracked-sub">
                  Off for items made to order from shared ingredients — chicken dishes from the same
                  chickens, drinks from the same milk. They always sell and never show as sold out.
                </div>
              </div>
              <Switch
                checked={draft.tracked}
                onChange={(v) => set('tracked', v)}
                label="Track stock"
                describedBy="tracked-sub"
              />
            </div>

            {draft.tracked ? (
            <>
            <div className="stock-panel__head">
              <label className="stock-panel__label" id="stock-heading" htmlFor="item-stock">
                On hand
              </label>
              {draftStock && (
                <StatusChip status={STOCK_CHIP[draftStock].status} size="sm">
                  {STOCK_CHIP[draftStock].label}
                </StatusChip>
              )}
            </div>

            <div className="stock-panel__count">
              {creating ? (
                <input
                  id="item-stock"
                  className="mono stock-panel__input"
                  type="text"
                  inputMode="numeric"
                  value={draft.stock}
                  placeholder="0"
                  onChange={(e) => set('stock', e.target.value.trim())}
                  aria-describedby={stockValid ? 'stock-help' : 'stock-error'}
                />
              ) : (
                <output id="item-stock" className="mono stock-panel__input stock-panel__readout">
                  {item?.stock}
                </output>
              )}
              <span className="stock-panel__unit">units</span>
            </div>

            {!creating ? (
              <p className="stock-panel__help" id="stock-help">
                Sales, refunds, and deliveries change this. To correct it or log waste,{' '}
                {can('inventory') ? (
                  <Link to={`/admin/stock?item=${item?.id}`}>adjust it on the Stock page</Link>
                ) : (
                  'ask a manager to adjust it'
                )}{' '}
                — every change is logged.
              </p>
            ) : stockValid ? (
              <p className="stock-panel__help" id="stock-help">
                How many you have right now. After this, stock only changes through sales,
                deliveries, and logged adjustments.
              </p>
            ) : draft.stock === '' ? (
              <p className="stock-panel__help" id="stock-error">
                Enter how many you have right now.
              </p>
            ) : (
              <p className="field__error" id="stock-error">
                Enter a whole number of units, like 24.
              </p>
            )}

            <div className="stock-panel__low">
              <label htmlFor="item-low">Warn when</label>
              <input
                id="item-low"
                className="mono"
                type="text"
                inputMode="numeric"
                value={draft.lowStockAt}
                onChange={(e) => set('lowStockAt', e.target.value.trim())}
                aria-describedby={lowValid ? undefined : 'low-error'}
              />
              <span>or fewer remain</span>
            </div>
            {!lowValid && (
              <p className="field__error" id="low-error">
                Enter a whole number, like 5.
              </p>
            )}
            </>
            ) : (
              <>
              <p className="stock-panel__help" id="stock-heading">
                Stock isn’t counted for this item. Sales and refunds leave it alone, and it stays off
                the Stock page and stock counts.
              </p>

              <div className="recipe" role="group" aria-labelledby="recipe-heading">
                <span className="field__label" id="recipe-heading">
                  Recipe <span className="field__optional">(optional)</span>
                </span>
                <p className="portions__help">
                  What one is made from — a cocktail’s spirits and mixers. Each sale pours these off
                  their own stock, and a refund puts them back. Bottles with a size in ml pour in ml.
                </p>
                {draft.recipe.map((row, i) => {
                  const ml = pourMl(row);
                  return (
                    <div key={row.id} className="portions__item">
                      <div className="recipe__row">
                        <select
                          value={row.itemId}
                          onChange={(e) => setRecipeRow(i, { itemId: e.target.value })}
                          aria-label={`Ingredient ${i + 1}`}
                          aria-invalid={recipeErrors[i] !== null}
                        >
                          <option value="">Pick an ingredient</option>
                          {/* One already picked stays listed even if it's since stopped counting stock. */}
                          {[...ingredients, ...catalog.filter((c) => c.id === row.itemId && !ingredients.includes(c))]
                            .sort((a, b) => a.name.localeCompare(b.name))
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                                {c.unitSize ? ` · ${c.unitSize} ml` : ''}
                              </option>
                            ))}
                        </select>
                        <div className="price-input">
                          <input
                            className="mono"
                            type="text"
                            inputMode="decimal"
                            value={row.amount}
                            placeholder={ml ? '60' : '1'}
                            onChange={(e) => setRecipeRow(i, { amount: e.target.value })}
                            aria-label={`Ingredient ${i + 1} ${ml ? 'millilitres' : 'units'}`}
                          />
                          <span className="price-input__symbol mono" aria-hidden="true">
                            {ml ? 'ml' : 'units'}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="portions__remove"
                          onClick={() => set('recipe', draft.recipe.filter((_, j) => j !== i))}
                          aria-label={`Remove ingredient ${i + 1}`}
                        >
                          <span aria-hidden="true">×</span>
                        </button>
                      </div>
                      {recipeErrors[i] && <p className="field__error">{recipeErrors[i]}</p>}
                    </div>
                  );
                })}
                <div>
                  <Button variant="secondary" size="sm" onClick={addRecipeRow} disabled={ingredients.length === 0}>
                    Add an ingredient
                  </Button>
                </div>
              </div>
              </>
            )}

            <div className="stock-panel__buying">
              <label className="stock-panel__buy-field">
                Unit cost
                <span className="price-input">
                  <span className="price-input__symbol mono" aria-hidden="true">
                    {activeCurrency().symbol}
                  </span>
                  <input
                    className="mono"
                    type="text"
                    inputMode="decimal"
                    value={draft.cost}
                    placeholder="Not set"
                    onChange={(e) => set('cost', e.target.value.trim())}
                    aria-invalid={!costValid}
                  />
                </span>
              </label>
              <label className="stock-panel__buy-field">
                Reorder up to
                <input
                  className="mono stock-panel__par"
                  type="text"
                  inputMode="numeric"
                  value={draft.parLevel}
                  placeholder="—"
                  onChange={(e) => set('parLevel', e.target.value.trim())}
                  aria-invalid={!parValid}
                />
              </label>
              <label className="stock-panel__buy-field stock-panel__buy-field--wide">
                Supplier
                <select
                  value={draft.supplierId}
                  onChange={(e) => set('supplierId', e.target.value)}
                >
                  <option value="">None</option>
                  {suppliers
                    .filter((s) => s.active || s.id === draft.supplierId)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            {(!costValid || !parValid) && (
              <p className="field__error">
                {!costValid ? 'Enter the unit cost as a plain amount.' : 'Reorder level is a whole number of units.'}
              </p>
            )}
            <p className="stock-panel__help">
              {/* Bought in another currency: what the cost comes to in it, at today's rate. */}
              {exchangeRate(settings) && costValid && draft.cost !== '' && (
                <>
                  About <Mono>{formatCost(toCost(Number(draft.cost), exchangeRate(settings)))}</Mono> at
                  today’s rate.{' '}
                </>
              )}
              Cost updates itself as deliveries are received. Low-stock reorders top up to the
              reorder level.
            </p>
          </section>

          <section className="field portions" aria-labelledby="portions-heading">
            <span className="field__label" id="portions-heading">
              Portions <span className="field__optional">(optional)</span>
            </span>
            <p className="portions__help">
              Sell part of one unit at its own price — a half chicken, a quarter cake, a tot of whisky. The price above is
              for the whole one. Each portion takes its share off stock, so two halves use one unit.
              {draft.openPrice && settings.openPriceEnabled && (
                <> Not offered while the price is set at the counter.</>
              )}
            </p>
            <div className="portions__measure">
              <label htmlFor="item-measure">Measure in</label>
              <select
                id="item-measure"
                value={draft.measure}
                onChange={(e) => setMeasure(e.target.value as Measure)}
              >
                <option value="share">Share of a unit</option>
                <option value="ml">Millilitres (drinks)</option>
              </select>
              {draft.measure === 'ml' && (
                <>
                  <label htmlFor="item-unit-size">from a</label>
                  <div className="price-input portions__unit">
                    <input
                      id="item-unit-size"
                      className="mono"
                      type="text"
                      inputMode="decimal"
                      value={draft.unitSize}
                      placeholder="750"
                      onChange={(e) => set('unitSize', e.target.value)}
                      aria-invalid={!unitSizeValid}
                      aria-describedby={!unitSizeValid ? 'item-unit-size-err' : undefined}
                    />
                    <span className="price-input__symbol mono" aria-hidden="true">
                      ml
                    </span>
                  </div>
                  <span>unit</span>
                </>
              )}
            </div>
            {!unitSizeValid && (
              <p className="field__error" id="item-unit-size-err">
                Enter how much one unit holds in ml, like 750 for a bottle.
              </p>
            )}
            {draft.portions.length > 0 && (
              <div className="portions__list">
                {draft.portions.map((row, i) => {
                  const err = portionErrors[i];
                  const errId = `${row.id}-err`;
                  const named = row.label.trim();
                  const describe = err ? errId : undefined;
                  return (
                    <fieldset key={row.id} className="portion">
                      <legend className="sr-only">{named ? `Size: ${named}` : `Size ${i + 1}`}</legend>

                      <div className="portion__top">
                        <div className="portion__field portion__field--name">
                          <label className="portion__label" htmlFor={`${row.id}-name`}>
                            Name
                          </label>
                          <input
                            id={`${row.id}-name`}
                            type="text"
                            value={row.label}
                            maxLength={20}
                            placeholder="Half"
                            onChange={(e) => setPortion(i, { label: e.target.value })}
                            aria-invalid={err !== null}
                            aria-describedby={describe}
                          />
                        </div>
                        <button
                          type="button"
                          className="portions__remove"
                          onClick={() => set('portions', draft.portions.filter((_, j) => j !== i))}
                          aria-label={`Remove ${named || `size ${i + 1}`}`}
                        >
                          <span aria-hidden="true">×</span>
                        </button>
                      </div>

                      <div className="portion__nums">
                        <div className="portion__field">
                          <label className="portion__label" htmlFor={`${row.id}-price`}>
                            Price
                          </label>
                          <div className="price-input">
                            <span className="price-input__symbol mono" aria-hidden="true">
                              {activeCurrency().symbol}
                            </span>
                            <input
                              id={`${row.id}-price`}
                              className="mono"
                              type="text"
                              inputMode="decimal"
                              value={row.price}
                              onChange={(e) => setPortion(i, { price: e.target.value.trim() })}
                              aria-invalid={err !== null}
                              aria-describedby={describe}
                            />
                          </div>
                        </div>
                        <div className="portion__field">
                          <label className="portion__label" htmlFor={`${row.id}-units`}>
                            {draft.measure === 'ml' ? 'Pours' : 'Share of a unit'}
                          </label>
                          {draft.measure === 'ml' ? (
                            <div className="price-input">
                              <input
                                id={`${row.id}-units`}
                                className="mono"
                                type="text"
                                inputMode="decimal"
                                value={row.units}
                                placeholder="25"
                                onChange={(e) => setPortion(i, { units: e.target.value })}
                                aria-invalid={err !== null}
                                aria-describedby={describe}
                              />
                              <span className="price-input__symbol mono" aria-hidden="true">
                                ml
                              </span>
                            </div>
                          ) : (
                            <input
                              id={`${row.id}-units`}
                              className="mono"
                              type="text"
                              value={row.units}
                              placeholder="1/2"
                              onChange={(e) => setPortion(i, { units: e.target.value })}
                              aria-invalid={err !== null}
                              aria-describedby={describe}
                            />
                          )}
                        </div>
                      </div>

                      {err && (
                        <p className="portion__error" id={errId}>
                          {err}
                        </p>
                      )}

                      {recipeIngredients.length > 0 && (
                        <div className="portion__uses">
                          <span className="portion__uses-label" id={`${row.id}-uses`}>
                            {named ? `Each ${named.toLowerCase()} uses` : 'Each one uses'}
                          </span>
                          <div className="portion__ingredients" role="group" aria-labelledby={`${row.id}-uses`}>
                            {recipeIngredients.map((ing) => {
                              const ingErr = sizeAmountError(row.sizeAmounts?.[ing.itemId] ?? '', ing.ml);
                              const ingId = `${row.id}-${ing.itemId}`;
                              return (
                                <div key={ing.itemId} className="portion__ingredient">
                                  <label className="portion__ingredient-name" htmlFor={ingId}>
                                    {ing.name}
                                  </label>
                                  <div className="price-input">
                                    <input
                                      id={ingId}
                                      className="mono"
                                      type="text"
                                      inputMode="decimal"
                                      value={row.sizeAmounts?.[ing.itemId] ?? ''}
                                      placeholder={String(sizeDefault(row, ing.base))}
                                      onChange={(e) => setSizeAmount(i, ing.itemId, e.target.value)}
                                      aria-invalid={ingErr !== null}
                                      aria-describedby={ingErr ? `${ingId}-err` : undefined}
                                    />
                                    <span className="price-input__symbol mono" aria-hidden="true">
                                      {ing.ml ? 'ml' : 'units'}
                                    </span>
                                  </div>
                                  {ingErr && (
                                    <span className="portion__error" id={`${ingId}-err`}>
                                      {ingErr}
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </fieldset>
                  );
                })}
              </div>
            )}
            <div>
              <Button variant="secondary" size="sm" onClick={addPortion}>
                Add a portion
              </Button>
            </div>
          </section>

          <div className="field">
            <span className="field__label">Category</span>
            <PillRow label="Category">
              {editable.map((c) => (
                <Pill
                  key={c.id}
                  active={c.id === draft.category}
                  onClick={() => set('category', c.id)}
                >
                  {categoryPath(categories, c.id)}
                </Pill>
              ))}
            </PillRow>
          </div>

          <div className="field">
            <span className="field__label">Tile color</span>
            <div className="swatch-row" role="group" aria-label="Tile color">
              {SWATCHES.map((color) => (
                <button
                  key={color}
                  type="button"
                  className={color === draft.color ? 'swatch swatch--active' : 'swatch'}
                  style={{ background: color }}
                  onClick={() => set('color', color)}
                  aria-pressed={color === draft.color}
                  aria-label={`Tile color ${color}`}
                />
              ))}
            </div>
          </div>

          <div className="field">
            <label className="field__label" htmlFor="item-desc">
              Description <span className="field__optional">(optional)</span>
            </label>
            <textarea
              id="item-desc"
              value={draft.description}
              onChange={(e) => set('description', e.target.value)}
            />
          </div>

          <div className="toggle-row">
            <div>
              <div className="toggle-row__label">Available for sale</div>
              <div className="toggle-row__sub" id="available-sub">
                Shows on the register grid immediately
              </div>
            </div>
            <Switch
              checked={draft.available}
              onChange={(v) => set('available', v)}
              label="Available for sale"
              describedBy="available-sub"
            />
          </div>

          <div className="toggle-row">
            <div>
              <div className="toggle-row__label">Price set at the counter</div>
              <div className="toggle-row__sub" id="open-price-sub">
                Asks for the price each time it’s rung up — for market-price fish, by-weight produce, or
                deposits. The price above is just a guide.
                {!settings.openPriceEnabled && (
                  <>
                    {' '}
                    Turned off for the whole shop
                    {can('settings') ? (
                      <>
                        {' '}
                        — switch it on in <Link to="/admin/settings">Settings</Link>.
                      </>
                    ) : (
                      '.'
                    )}
                  </>
                )}
              </div>
            </div>
            <Switch
              checked={draft.openPrice && settings.openPriceEnabled}
              onChange={(v) => set('openPrice', v)}
              label="Price set at the counter"
              describedBy="open-price-sub"
              disabled={!settings.openPriceEnabled}
            />
          </div>
        </form>

        <aside className="editor__preview" aria-label="Live preview">
          <div className="editor__preview-label">Live preview</div>
          {/* The same tile component the register grid renders. */}
          <ItemTile
            name={titleCase(draft.name.trim()) || 'Untitled item'}
            price={priceValid ? priceValue : 0}
            color={draft.color}
            note={
              draftStock === 'out'
                ? 'Sold out'
                : draftStock === 'low'
                  ? `${stockValue} left`
                  : undefined
            }
            interactive={false}
            tone="paper"
            className="editor__preview-tile"
          />
          <p className="editor__preview-note">
            This is exactly how the item will appear on the register grid — changes
            update here as you type.
          </p>
          {stockValid && (
            <p className="editor__preview-note">
              <Mono>{stockValue}</Mono> {stockValue === 1 ? 'unit' : 'units'} on hand.
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}
