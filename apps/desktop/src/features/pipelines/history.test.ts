import { expect, it } from "vitest";
import { historyReducer } from "./history";
it("undoes and redoes ordered transformations and clears abandoned futures", () => {
  let state = { past: [] as number[], present: 1, future: [] as number[] };
  state = historyReducer(state, { type: "edit", value: 2 });
  state = historyReducer(state, { type: "edit", value: 3 });
  state = historyReducer(state, { type: "undo" });
  expect(state.present).toBe(2);
  state = historyReducer(state, { type: "redo" });
  expect(state.present).toBe(3);
  state = historyReducer(state, { type: "undo" });
  state = historyReducer(state, { type: "edit", value: 4 });
  expect(state.future).toEqual([]);
  expect(state.present).toBe(4);
});
