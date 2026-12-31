// A stack of three through a merge and a change seen together, and through a conflict.
import { change, lands, runOrders, settle } from './stack-three.ts';

runOrders([
  {
    name: 'the middle changes while the bottom merges, both seen in one pass',
    run(w) { lands(w, 0); change(w, 1, '2 again\n'); settle(w); lands(w, 1); settle(w); lands(w, 2); settle(w); },
    reviews: [1, 2, 1],
  },
  {
    name: 'a conflict with the change at the bottom is reviewed where it is resolved, and only there',
    run(w) {
      change(w, 0, '1 again\n', 'two.md');
      w.s.e.cb('tick');
      lands(w, 0);
      settle(w);
      lands(w, 1);
      settle(w);
      lands(w, 2);
      settle(w);
    },
    reviews: [2, 2, 1],
  },
]);
