import { describe, expect, it } from 'vitest';
import { recipePours, servingPours, type CatalogItem, type Portion } from '../data/catalog';
import { orderItems, type OrderRecord } from '../data/orders';
import { addLine, itemQuantities, lineCap, lineFits, portionLine } from './cart';

const item = (id: string, price: number, over: Partial<CatalogItem> = {}): CatalogItem => ({
  id,
  name: id.charAt(0).toUpperCase() + id.slice(1),
  price,
  color: '#000',
  category: 'drinks',
  available: true,
  stock: 10,
  ...over,
});

const rum = item('rum', 40, { unitSize: 750, stock: 2 });
const cola = item('cola', 1, { stock: 24 });
const cubaLibre = item('cuba', 12, {
  stock: 0,
  untracked: true,
  recipe: [
    { itemId: 'rum', amount: 60 },
    { itemId: 'cola', amount: 1 },
    { itemId: 'gone', amount: 30 },
  ],
});
const catalog = [rum, cola, cubaLibre];

describe('recipes', () => {
  it('pour ml off sized bottles and whole units off the rest, skipping ingredients that are gone', () => {
    expect(recipePours(cubaLibre, catalog)).toEqual([
      { itemId: 'rum', name: 'Rum', units: 0.08 },
      { itemId: 'cola', name: 'Cola', units: 1 },
    ]);
  });

  it('draw stock from the ingredients, not the cocktail', () => {
    const line = portionLine(cubaLibre, null, null, catalog);
    const lines = addLine(addLine([], line), line);
    expect([...itemQuantities(lines)]).toEqual([
      ['rum', 0.16],
      ['cola', 2],
    ]);
  });

  it('stop selling once an ingredient runs out', () => {
    const lowCola = catalog.map((i) => (i.id === 'cola' ? { ...i, stock: 3 } : i));
    const line = portionLine(cubaLibre, null, null, lowCola);
    let lines = addLine([], line);
    lines = addLine(lines, line);
    lines = addLine(lines, line);
    expect(lineFits(lines, line, lowCola)).toBe(false);
    expect(lineCap(lines, line.key, lowCola)).toBe(3);
  });

  it('put the pours back on a refund', () => {
    const line = portionLine(cubaLibre, null, null, catalog);
    const order: OrderRecord = {
      id: 1,
      name: 'Walk-in',
      status: 'paid',
      at: new Date().toISOString(),
      lines: [{ itemId: 'cuba', name: 'Cuba', qty: 2, unitPrice: 12, pours: line.pours }],
      tax: 0,
      tip: 0,
      payments: [{ method: 'cash', amount: 24 }],
    };
    expect(orderItems(order).map((i) => [i.itemId, i.qty])).toEqual([
      ['rum', 0.16],
      ['cola', 2],
    ]);
  });
});

// A chicken shared across sizes of one dish — one whole bird per whole serving.
const chicken = item('chicken', 0, { stock: 10, cost: 4500 });
const roast = item('roast', 1000, { stock: 0, untracked: true, recipe: [{ itemId: 'chicken', amount: 1 }] });
const half: Portion = { id: 'half', label: 'Half', price: 600, units: 0.5 };
const quarter: Portion = { id: 'q', label: 'Quarter', price: 400, units: 0.25, recipe: [{ itemId: 'chicken', amount: 0.3 }] };
const chickenCatalog = [chicken, roast];

describe('per-size ingredient amounts', () => {
  it('pours the base recipe for the whole serving', () => {
    expect(servingPours(roast, null, chickenCatalog)).toEqual([{ itemId: 'chicken', name: 'Chicken', units: 1 }]);
  });

  it('scales the base recipe by the size when it has no recipe of its own', () => {
    expect(servingPours(roast, half, chickenCatalog)).toEqual([{ itemId: 'chicken', name: 'Chicken', units: 0.5 }]);
  });

  it('uses a size’s own recipe as an absolute amount, not scaled by its share', () => {
    // Quarter share is 0.25, but its override says 0.3 — the override wins.
    expect(servingPours(roast, quarter, chickenCatalog)).toEqual([{ itemId: 'chicken', name: 'Chicken', units: 0.3 }]);
  });

  it('bakes the per-serving pour into the line and omits units so stock draws once', () => {
    const line = portionLine(roast, quarter, null, chickenCatalog);
    expect(line.pours).toEqual([{ itemId: 'chicken', name: 'Chicken', units: 0.3 }]);
    expect(line.units).toBeUndefined();
    expect([...itemQuantities(addLine([], line))]).toEqual([['chicken', 0.3]]);
  });

  it('draws a proportional size’s baked pour correctly too', () => {
    const line = portionLine(roast, half, null, chickenCatalog);
    expect([...itemQuantities(addLine([], line))]).toEqual([['chicken', 0.5]]);
  });

  it('still replays an old-style line that stored whole pours with a units share', () => {
    // Orders rung up before this change kept units=0.5 and the whole recipe.
    const order: OrderRecord = {
      id: 2,
      name: 'Walk-in',
      status: 'paid',
      at: new Date().toISOString(),
      lines: [{ itemId: 'roast', name: 'Roast (Half)', qty: 2, unitPrice: 600, units: 0.5, pours: [{ itemId: 'chicken', name: 'Chicken', units: 1 }] }],
      tax: 0,
      tip: 0,
      payments: [{ method: 'cash', amount: 1200 }],
    };
    expect(orderItems(order).map((i) => [i.itemId, i.qty])).toEqual([['chicken', 1]]);
  });
});
