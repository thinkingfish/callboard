// A stack of three whose bottom changes and which then merges in order.
import { change, lands, runOrders, settle } from './stack-three.ts';

runOrders([
  {
    name: 'a change at the bottom, taken up by both above, then three merges, each settled before the next',
    run(w) { change(w, 0, '1 again\n'); settle(w); for (const n of [0, 1, 2]) { lands(w, n); settle(w); } },
    reviews: [2, 1, 1],
  },
  {
    name: 'the bottom changes and merges before anyone above has rebased',
    run(w) { change(w, 0, '1 again\n'); w.s.e.cb('tick'); lands(w, 0); settle(w); lands(w, 1); settle(w); lands(w, 2); settle(w); },
    reviews: [2, 1, 1],
  },
]);
