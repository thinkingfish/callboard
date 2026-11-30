// Preference layering, checked exhaustively (deterministic simulation,
// step 1): every combination of the four layers setting or not setting a few
// keys, in several row orders. resolvePrefs must pick the most specific layer
// that sets a key, and the default when none does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LAYERS, layerLabel, ONLY_ON, PREF_KEYS, pushPolicy, renderPrefs, resolvePrefs, type Layer, type PrefRow } from '../src/core/prefs.ts';

/** Keys with and without a default, and the two that only some layers may set. */
const KEYS = ['push.policy', 'notes', 'privacy.names', 'resources.reserve'] as const;

const SCOPE: Record<Layer, string> = { global: '', client: 'acme', initiative: 'demo', repo: '/src/demo' };

/** A value that names its layer, so the winner shows; push.policy alternates its two valid values. */
function valueFor(key: string, layer: Layer): string {
  if (key === 'push.policy') return LAYERS.indexOf(layer) % 2 ? 'ask' : 'allowed';
  if (key === 'resources.reserve') return `${LAYERS.indexOf(layer) + 1}GiB`;
  return `${key} from ${layer}`;
}

/**
 * The layers each key may be set on. Skip rule: callboard pref set refuses a
 * key on a layer ONLY_ON excludes, so no such row exists.
 */
function layersFor(key: string): Layer[] {
  return LAYERS.filter((l) => !ONLY_ON[key] || ONLY_ON[key]!.layers.includes(l));
}

/** Every combination: for each key, each subset of the layers that may set it. */
function* combinations(): Generator<PrefRow[]> {
  const choices = KEYS.map((key) => {
    const ls = layersFor(key);
    const subsets: PrefRow[][] = [];
    for (let mask = 0; mask < 1 << ls.length; mask++) {
      subsets.push(ls.filter((_, i) => mask & (1 << i)).map((layer) => ({ layer, scope: SCOPE[layer], key, value: valueFor(key, layer) })));
    }
    return subsets;
  });
  const pick = (i: number, acc: PrefRow[]): Generator<PrefRow[]> => (function* () {
    if (i === choices.length) {
      yield acc;
      return;
    }
    for (const s of choices[i]!) yield* pick(i + 1, [...acc, ...s]);
  })();
  yield* pick(0, []);
}

/** The rows in the order rowsFor returns them (least specific layer first), reversed, and interleaved. */
function orders(rows: PrefRow[]): PrefRow[][] {
  const byLayer = [...rows].sort((a, b) => LAYERS.indexOf(a.layer) - LAYERS.indexOf(b.layer));
  const odd = byLayer.filter((_, i) => i % 2);
  const even = byLayer.filter((_, i) => i % 2 === 0);
  return [byLayer, [...byLayer].reverse(), [...odd, ...even], [...even.reverse(), ...odd]];
}

test('resolvePrefs: the most specific layer that sets a key wins, over every combination of layers', (t) => {
  let checked = 0;
  for (const rows of combinations()) {
    // A row for a key Callboard does not know is ignored, wherever it sits.
    const withStray = [...rows, { layer: 'repo' as Layer, scope: SCOPE.repo, key: 'no.such.key', value: 'x' }];
    for (const order of orders(withStray)) {
      const eff = resolvePrefs(order);
      checked++;
      // Every key, once, in PREF_KEYS order.
      assert.deepEqual(eff.map((e) => e.key), PREF_KEYS.map((k) => k.key));
      for (const k of PREF_KEYS) {
        const got = eff.find((e) => e.key === k.key)!;
        const setOn = LAYERS.filter((l) => rows.some((r) => r.key === k.key && r.layer === l));
        const winner = setOn.at(-1);
        const want = winner
          ? { key: k.key, value: valueFor(k.key, winner), from: layerLabel(winner, SCOPE[winner]) }
          : { key: k.key, value: k.default, from: k.default === null ? null : 'default' };
        assert.deepEqual(got, want, `${k.key} with rows ${JSON.stringify(order)}`);
      }
      // What a briefing says follows the winner.
      const push = eff.find((e) => e.key === 'push.policy')!.value;
      assert.equal(pushPolicy(eff), push === 'allowed' ? 'allowed' : 'ask');
      assert.ok(renderPrefs(eff, { journal: true }).includes(push === 'allowed' ? 'You may push without asking' : 'Ask the developer with callboard ask before every push'));
    }
  }
  t.diagnostic(`${checked} resolutions checked`);
  // 16 subsets for each of two keys, 4 for privacy.names, 2 for resources.reserve; 4 orders each.
  assert.equal(checked, 16 * 16 * 4 * 2 * 4);
});
