export type History<T> = { past: T[]; present: T; future: T[] };
export type HistoryAction<T> =
  { type: "edit"; value: T } | { type: "undo" } | { type: "redo" };
export function historyReducer<T>(
  state: History<T>,
  action: HistoryAction<T>,
): History<T> {
  if (action.type === "edit")
    return {
      past: [...state.past, state.present].slice(-100),
      present: action.value,
      future: [],
    };
  if (action.type === "undo" && state.past.length)
    return {
      past: state.past.slice(0, -1),
      present: state.past[state.past.length - 1],
      future: [state.present, ...state.future],
    };
  if (action.type === "redo" && state.future.length)
    return {
      past: [...state.past, state.present],
      present: state.future[0],
      future: state.future.slice(1),
    };
  return state;
}
