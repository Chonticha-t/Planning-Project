// "Remember username" on the login form. The key holds the name, or "" once the
// planner unticks the box, so the choice survives; a missing key (first visit) means ticked.

export const REMEMBER_KEY = "planning_remember_username";

type KeyStore = Pick<Storage, "getItem" | "setItem">;

export function readRemembered(store: KeyStore): { username: string; remember: boolean } {
  try {
    const raw = store.getItem(REMEMBER_KEY);
    return { username: raw ?? "", remember: raw !== "" };
  } catch {
    return { username: "", remember: true };
  }
}

export function saveRemembered(store: KeyStore, remember: boolean, username: string): void {
  try {
    store.setItem(REMEMBER_KEY, remember ? username : "");
  } catch {
    // storage blocked: signing in still works, the name just isn't kept
  }
}
