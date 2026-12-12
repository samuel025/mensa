import { type Dispatch, type SetStateAction, useEffect, useRef } from "react";

/**
 * Keeps a form field on the desk's current value when that changes underneath
 * it (a waiting change took effect), unless the person has typed something else.
 */
export function useFollow<T>(current: T, set: Dispatch<SetStateAction<T>>) {
  const was = useRef(current);
  const key = JSON.stringify(current);
  useEffect(() => {
    const old = JSON.stringify(was.current);
    if (old === key) return;
    was.current = current;
    set((draft) => (JSON.stringify(draft) === old ? current : draft));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
