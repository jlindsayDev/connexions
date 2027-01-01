import type {
  AuthSessionResponse,
  AuthUser,
  ExternalSyncState,
  GameId,
  PlayRecord,
  PlayState,
  PlaySyncResponse,
  SinglePlaySyncResponse,
} from "../types.ts";
import * as db from "./db.ts";
import { mergePlayRecords, playRecordEqual } from "./play-merge.ts";

export interface SyncSnapshot {
  initialized: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  syncing: boolean;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
}

export type SyncChangeKind = "none" | "single" | "bulk";

type SyncListener = (snapshot: SyncSnapshot, changeKind: SyncChangeKind) => void;

const listeners = new Set<SyncListener>();

let snapshot: SyncSnapshot = {
  initialized: false,
  authenticated: false,
  user: null,
  syncing: false,
  lastSyncedAt: null,
  lastSyncError: null,
};

let initPromise: Promise<SyncSnapshot> | null = null;

const notify = (changeKind: SyncChangeKind = "none"): void => {
  const current = { ...snapshot };
  for (const listener of listeners) {
    listener(current, changeKind);
  }
};

const updateSnapshot = (
  patch: Partial<SyncSnapshot>,
  changeKind: SyncChangeKind = "none",
): void => {
  snapshot = { ...snapshot, ...patch };
  notify(changeKind);
};

export const getSyncSnapshot = (): SyncSnapshot => ({ ...snapshot });

export const subscribeSync = (listener: SyncListener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const ensureWebAuthnLevel3 = (): void => {
  if (
    typeof PublicKeyCredential === "undefined" ||
    typeof PublicKeyCredential.parseCreationOptionsFromJSON !== "function" ||
    typeof PublicKeyCredential.parseRequestOptionsFromJSON !== "function" ||
    !navigator.credentials
  ) {
    throw new Error(
      "This browser does not support modern Passkey APIs. Try an updated Safari, Chrome, Edge, or Firefox browser.",
    );
  }
};

const formatWebAuthnError = (err: unknown): Error => {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError") {
      if (window.self !== window.top) {
        return new Error(
          "Passkey prompt was cancelled or blocked inside an embedded frame. Open the app directly in its own browser tab to use Passkeys.",
        );
      }
      return new Error("Passkey prompt was cancelled.");
    }
    if (err.name === "InvalidStateError") {
      return new Error("This device already has a passkey registered for this account.");
    }
    if (err.name === "SecurityError") {
      return new Error(
        "Passkeys require a secure top-level origin. Open the app directly in a browser tab.",
      );
    }
  }
  return err instanceof Error ? err : new Error(String(err));
};

const apiFetch = async <T>(url: string, init: RequestInit = {}): Promise<T> => {
  const headers = new Headers(init.headers);
  headers.set("X-Requested-With", "fetch");
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    headers,
  });

  const data = (await response.json().catch(() => null)) as
    | (T & { error?: string })
    | { error?: string }
    | null;

  if (!response.ok) {
    const message =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : `Request failed (HTTP ${response.status})`;
    throw new Error(message);
  }

  return data as T;
};

const applyExternalStatusUpdate = (nextStatus?: ExternalSyncState): void => {
  if (!nextStatus || !snapshot.user || snapshot.user.externalSync.status === nextStatus) return;
  updateSnapshot({
    user: {
      ...snapshot.user,
      externalSync: {
        ...snapshot.user.externalSync,
        status: nextStatus,
      },
    },
  });
};

export const initSession = async (): Promise<SyncSnapshot> => {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const res = await apiFetch<AuthSessionResponse>("/auth/me", { method: "GET" });
      updateSnapshot({
        initialized: true,
        authenticated: res.authenticated,
        user: res.user,
        lastSyncError: null,
      });

      if (res.authenticated) {
        void syncAllPlays();
      }
    } catch {
      updateSnapshot({
        initialized: true,
        authenticated: false,
        user: null,
      });
    }
    return getSyncSnapshot();
  })();

  return initPromise;
};

export const syncAllPlays = async (): Promise<number> => {
  if (!snapshot.authenticated) return 0;

  updateSnapshot({ syncing: true, lastSyncError: null });
  try {
    const localPlays = await db.getAllPlays();
    const localMap = new Map(localPlays.map((p) => [`${p.game_id}:${p.print_date}`, p]));

    const res = await apiFetch<PlaySyncResponse>("/user/plays/sync", {
      method: "POST",
      body: JSON.stringify({ plays: localPlays }),
    });

    const toWriteLocal: PlayRecord[] = [];
    for (const remote of res.plays) {
      const key = `${remote.game_id}:${remote.print_date}`;
      const existing = localMap.get(key);
      const merged = existing ? mergePlayRecords(existing, remote) : remote;
      if (!existing || !playRecordEqual(existing, merged)) {
        toWriteLocal.push(merged);
      }
    }

    if (toWriteLocal.length > 0) {
      await db.putPlays(toWriteLocal);
    }

    updateSnapshot(
      {
        syncing: false,
        lastSyncedAt: new Date().toISOString(),
        lastSyncError: null,
      },
      toWriteLocal.length > 0 ? "bulk" : "none",
    );

    return res.plays.length;
  } catch (err) {
    updateSnapshot({
      syncing: false,
      lastSyncError: err instanceof Error ? err.message : "Sync failed.",
    });
    return 0;
  }
};

export const registerPasskey = async (handle: string, label?: string): Promise<AuthUser> => {
  ensureWebAuthnLevel3();
  const optionsJson = await apiFetch<PublicKeyCredentialCreationOptionsJSON>(
    "/auth/register/options",
    {
      method: "POST",
      body: JSON.stringify({ handle }),
    },
  );

  let credential: PublicKeyCredential | null;
  try {
    const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(optionsJson);
    credential = (await navigator.credentials.create({
      publicKey,
    })) as PublicKeyCredential | null;
  } catch (err) {
    throw formatWebAuthnError(err);
  }

  if (!credential || typeof credential.toJSON !== "function") {
    throw new Error("Passkey creation did not return a valid credential.");
  }

  const res = await apiFetch<AuthSessionResponse>("/auth/register/verify", {
    method: "POST",
    body: JSON.stringify({
      response: credential.toJSON(),
      label: label?.trim() || "Passkey",
    }),
  });

  if (!res.user) {
    throw new Error("Account registration did not return user details.");
  }

  updateSnapshot({
    initialized: true,
    authenticated: true,
    user: res.user,
    lastSyncError: null,
  });

  await syncAllPlays();
  return res.user;
};

export const addPasskey = async (label?: string): Promise<AuthUser> => {
  if (!snapshot.authenticated || !snapshot.user) {
    throw new Error("Sign in first to add another passkey.");
  }
  return registerPasskey(snapshot.user.handle, label);
};

export const loginWithPasskey = async (): Promise<AuthUser> => {
  ensureWebAuthnLevel3();
  const optionsJson = await apiFetch<PublicKeyCredentialRequestOptionsJSON>("/auth/login/options", {
    method: "POST",
    body: JSON.stringify({}),
  });

  let credential: PublicKeyCredential | null;
  try {
    const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(optionsJson);
    credential = (await navigator.credentials.get({
      publicKey,
    })) as PublicKeyCredential | null;
  } catch (err) {
    throw formatWebAuthnError(err);
  }

  if (!credential || typeof credential.toJSON !== "function") {
    throw new Error("Passkey sign-in did not return a valid credential.");
  }

  const res = await apiFetch<AuthSessionResponse>("/auth/login/verify", {
    method: "POST",
    body: JSON.stringify({ response: credential.toJSON() }),
  });

  if (!res.user) {
    throw new Error("Passkey sign-in did not return user details.");
  }

  updateSnapshot({
    initialized: true,
    authenticated: true,
    user: res.user,
    lastSyncError: null,
  });

  await syncAllPlays();
  return res.user;
};

export const logout = async (): Promise<void> => {
  try {
    await apiFetch<AuthSessionResponse>("/auth/logout", {
      method: "POST",
      body: JSON.stringify({}),
    });
  } finally {
    updateSnapshot({
      authenticated: false,
      user: null,
      syncing: false,
      lastSyncedAt: null,
      lastSyncError: null,
    });
  }
};

export const removePasskey = async (credentialId: string): Promise<AuthUser> => {
  const res = await apiFetch<AuthSessionResponse>(
    `/auth/passkeys/${encodeURIComponent(credentialId)}`,
    { method: "DELETE" },
  );
  if (!res.user) {
    throw new Error("Failed to refresh account details.");
  }
  updateSnapshot({ user: res.user });
  return res.user;
};

export const saveExternalToken = async (rawToken: string): Promise<AuthUser> => {
  const res = await apiFetch<AuthSessionResponse>("/user/external-sync", {
    method: "PUT",
    body: JSON.stringify({ token: rawToken }),
  });
  if (!res.user) {
    throw new Error("Failed to update external sync settings.");
  }
  updateSnapshot({ user: res.user });
  return res.user;
};

export const disconnectExternalSync = async (): Promise<AuthUser> => {
  const res = await apiFetch<AuthSessionResponse>("/user/external-sync", {
    method: "DELETE",
  });
  if (!res.user) {
    throw new Error("Failed to disconnect external sync.");
  }
  updateSnapshot({ user: res.user });
  return res.user;
};

/**
 * Pulls D1 cloud state (and verified upstream state for Daily Wordle / Daily Connections
 * when external sync is connected), merges with the local play, and updates whichever side is behind.
 */
export const syncPlayOnLoad = async <TState extends PlayState>(
  gameId: GameId,
  date: string,
  localPlay: PlayRecord<TState> | undefined,
): Promise<PlayRecord<TState> | undefined> => {
  if (!snapshot.initialized && initPromise) {
    await initPromise;
  }
  if (!snapshot.authenticated) {
    return localPlay;
  }

  try {
    const res = await apiFetch<SinglePlaySyncResponse>(
      `/user/plays/${encodeURIComponent(gameId)}/${encodeURIComponent(date)}`,
      { method: "GET" },
    );

    applyExternalStatusUpdate(res.externalStatus);

    const remotePlay = res.play as PlayRecord<TState> | null;
    if (!remotePlay) {
      if (localPlay) {
        void pushPlayAfterMove(localPlay);
      }
      return localPlay;
    }

    if (!localPlay) {
      await db.savePlay(remotePlay);
      notify("single");
      return remotePlay;
    }

    const merged = mergePlayRecords(localPlay, remotePlay);
    if (!playRecordEqual(localPlay, merged)) {
      await db.savePlay(merged);
      notify("single");
    } else if (!playRecordEqual(remotePlay, merged)) {
      void pushPlayAfterMove(merged);
    }

    return merged;
  } catch {
    return localPlay;
  }
};

export const pushPlayAfterMove = async <TState extends PlayState>(
  record: PlayRecord<TState>,
): Promise<void> => {
  if (!snapshot.authenticated) return;
  try {
    const res = await apiFetch<SinglePlaySyncResponse>(
      `/user/plays/${encodeURIComponent(record.game_id)}/${encodeURIComponent(record.print_date)}`,
      {
        method: "PUT",
        body: JSON.stringify({ play: record }),
      },
    );
    applyExternalStatusUpdate(res.externalStatus);
  } catch {
    // Non-fatal: local IndexedDB already persisted the move and full sync reconciles later.
  }
};

export const deleteRemotePlay = async (gameId: GameId, date: string): Promise<void> => {
  if (!snapshot.authenticated) return;
  try {
    await apiFetch<SinglePlaySyncResponse>(
      `/user/plays/${encodeURIComponent(gameId)}/${encodeURIComponent(date)}`,
      { method: "DELETE" },
    );
  } catch {
    // Non-fatal: local reset still succeeds.
  }
};
