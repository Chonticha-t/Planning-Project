import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import axios from "axios";
import toast from "react-hot-toast";
import { getApiBaseUrl } from "@/utils/apiConfig";
import LoginModal from "@/components/Auth/LoginModal";

export interface AuthUser {
  user_id: number;
  username: string;
  full_name: string;
  role: "admin" | "planner" | "viewer";
}

interface StoredSession {
  token: string;
  user: AuthUser;
  expiresAt: number;
  // When this tab got the token (local clock), to space out renewals
  issuedAt?: number;
  // Sign-in + 12 h: no renewal goes past it
  sessionExpiresAt?: number;
}

interface AuthContextValue {
  user: AuthUser | null;
  canEditPlanning: boolean;
  isAdmin: boolean;
  expiresAt: number | null;
  openLoginModal: () => void;
  logout: () => void;
  requirePlanner: (action?: () => void | Promise<void>) => Promise<boolean>;
}

const STORAGE_KEY = "planning_auth_session";
const API_BASE_URL = getApiBaseUrl();
const AUTH_LOGIN_API = `${API_BASE_URL}/auth/login`;
const AUTH_ME_API = `${API_BASE_URL}/auth/me`;
const AUTH_REFRESH_API = `${API_BASE_URL}/auth/refresh`;

// Sliding session: the server gives 2-hour tokens and renews them while the planner is active,
// up to 12 hours after the sign-in. Only what the person does counts as activity: background
// polls and SSE do not, so a tab left open still ends 2 hours after the last click or key.
const TOKEN_TTL_MS = 2 * 60 * 60 * 1000;
const RENEW_MIN_AGE_MS = 5 * 60 * 1000; // renew at most every 5 min of activity
const RENEW_RETRY_MS = 60 * 1000; // after a failed renewal (network), wait before trying again
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart", "mousemove"] as const;

const AuthContext = createContext<AuthContextValue | null>(null);

const loadStoredSession = (): StoredSession | null => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    if (
      !parsed ||
      !parsed.token ||
      !parsed.user ||
      !parsed.expiresAt ||
      parsed.expiresAt <= Date.now()
    ) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return null;
  }
};

export const useAuth = (): AuthContextValue => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an <AuthProvider>");
  }
  return ctx;
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [session, setSession] = useState<StoredSession | null>(() =>
    loadStoredSession()
  );
  // Opens on first load when nobody is signed in; "View without signing in" still skips it
  const [loginModalOpen, setLoginModalOpen] = useState(() => session === null);

  const sessionRef = useRef<StoredSession | null>(session);
  sessionRef.current = session;

  const pendingActionRef = useRef<(() => void | Promise<void>) | null>(null);
  const pendingResolverRef = useRef<((ok: boolean) => void) | null>(null);

  const clearSession = useCallback((silent = false) => {
    localStorage.removeItem(STORAGE_KEY);
    sessionRef.current = null;
    setSession(null);
    delete axios.defaults.headers.common["Authorization"];
    if (!silent) {
      toast("Switched to Viewer mode", { icon: "🔒", duration: 2500 });
    }
  }, []);

  // Sync default Authorization header and setup Axios interceptors
  useEffect(() => {
    if (session?.token && session.expiresAt > Date.now()) {
      axios.defaults.headers.common["Authorization"] = `Bearer ${session.token}`;
    } else {
      delete axios.defaults.headers.common["Authorization"];
    }
  }, [session]);

  useEffect(() => {
    const reqInterceptor = axios.interceptors.request.use((config) => {
      const current = sessionRef.current;
      if (current && current.token && current.expiresAt > Date.now()) {
        config.headers = config.headers ?? {};
        config.headers["Authorization"] = `Bearer ${current.token}`;
      }
      return config;
    });

    const resInterceptor = axios.interceptors.response.use(
      (response) => response,
      (error) => {
        const status = error?.response?.status;
        const reqUrl = String(error?.config?.url || "");
        if (
          status === 401 &&
          !reqUrl.includes("/auth/login") &&
          !reqUrl.includes("/auth/refresh") && // renewal reports its own reason
          sessionRef.current
        ) {
          localStorage.removeItem(STORAGE_KEY);
          sessionRef.current = null;
          setSession(null);
          delete axios.defaults.headers.common["Authorization"];
          // Tell the planner, as the 1-hour timer does; the id keeps parallel 401s to one toast.
          // No LoginModal here: a background poll would pop it unasked. The next edit opens it.
          toast("Session expired. Switched to Viewer mode, sign in again to edit.", {
            id: "auth-session-expired",
            icon: "⏰",
          });
        }
        return Promise.reject(error);
      }
    );

    return () => {
      axios.interceptors.request.eject(reqInterceptor);
      axios.interceptors.response.eject(resInterceptor);
    };
  }, []);

  // Follow sign-in / sign-out done in another tab (the storage event fires only in the other tabs)
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      // key === null means localStorage.clear()
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      const next = loadStoredSession();
      const current = sessionRef.current;
      if (!next) {
        if (!current) return;
        // Expiring now in every tab at once: leave it to this tab's own timer and its message
        if (current.expiresAt - Date.now() < 5000) return;
        sessionRef.current = null;
        setSession(null);
        delete axios.defaults.headers.common["Authorization"];
        toast("Signed out in another tab. Switched to Viewer mode.", {
          id: "auth-session-synced",
          icon: "🔒",
        });
        return;
      }
      if (current && current.token === next.token) return;
      sessionRef.current = next;
      setSession(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Renew the token on activity (sliding session). A renewed token reaches the other tabs
  // through the storage listener above.
  const renewingRef = useRef(false);
  const lastRenewAttemptRef = useRef(0);
  useEffect(() => {
    const renew = async () => {
      const current = sessionRef.current;
      const now = Date.now();
      if (!current || renewingRef.current || current.expiresAt <= now) return;
      const issuedAt = current.issuedAt ?? current.expiresAt - TOKEN_TTL_MS;
      if (now - issuedAt < RENEW_MIN_AGE_MS) return;
      // Already cut at the 12-hour limit: renewing cannot extend it
      if (current.sessionExpiresAt && current.expiresAt >= current.sessionExpiresAt) return;
      if (now - lastRenewAttemptRef.current < RENEW_RETRY_MS) return;

      renewingRef.current = true;
      lastRenewAttemptRef.current = now;
      try {
        const res = await axios.post(
          AUTH_REFRESH_API,
          {},
          { headers: { Authorization: `Bearer ${current.token}` }, timeout: 8000 }
        );
        const data = res.data?.data;
        // Signed out or signed in again meanwhile: keep that session
        if (!data?.token || sessionRef.current?.token !== current.token) return;
        const next: StoredSession = {
          token: data.token,
          user: data.user ?? current.user,
          expiresAt: data.expiresAt,
          issuedAt: Date.now(),
          sessionExpiresAt: data.sessionExpiresAt ?? current.sessionExpiresAt,
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        sessionRef.current = next;
        setSession(next);
      } catch (err) {
        // 401: limit reached or account changed. Anything else (network): try again on later activity.
        if (
          axios.isAxiosError<{ message?: string }>(err) &&
          err.response?.status === 401 &&
          sessionRef.current?.token === current.token
        ) {
          clearSession(true);
          toast(
            `${err.response.data?.message || "Session ended."} Switched to Viewer mode.`,
            { id: "auth-session-expired", icon: "⏰" }
          );
        }
      } finally {
        renewingRef.current = false;
      }
    };

    const onActivity = () => { void renew(); };
    const onVisible = () => {
      if (document.visibilityState === "visible") void renew();
    };
    ACTIVITY_EVENTS.forEach((name) =>
      window.addEventListener(name, onActivity, { passive: true })
    );
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      ACTIVITY_EVENTS.forEach((name) => window.removeEventListener(name, onActivity));
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [clearSession]);

  // Auto-expire timer: 2 hours without activity, or the 12-hour limit
  useEffect(() => {
    if (!session) return;

    const atLimit = Boolean(
      session.sessionExpiresAt && session.expiresAt >= session.sessionExpiresAt
    );
    const message = atLimit
      ? "Your 12-hour session has ended. Switched to Viewer mode, sign in again to edit."
      : "Session expired after 2 hours without activity. Switched to Viewer mode.";

    const remainingMs = session.expiresAt - Date.now();
    if (remainingMs <= 0) {
      clearSession(true);
      toast(message, { id: "auth-session-expired", icon: "⏰" });
      return;
    }

    const timer = window.setTimeout(() => {
      clearSession(true);
      toast(message, { id: "auth-session-expired", icon: "⏰" });
    }, remainingMs);

    return () => window.clearTimeout(timer);
  }, [session, clearSession]);

  // Verify token with backend on initial mount if a stored session exists
  useEffect(() => {
    const initial = sessionRef.current;
    if (!initial) return;

    axios
      .get(AUTH_ME_API, {
        headers: { Authorization: `Bearer ${initial.token}` },
        timeout: 6000,
      })
      .catch((err) => {
        if (err?.response?.status === 401 || err?.response?.status === 403) {
          clearSession(true);
        }
      });
  }, [clearSession]);

  const handleLogin = useCallback(
    async (
      username: string,
      password: string
    ): Promise<{ ok: boolean; message?: string }> => {
      try {
        const res = await axios.post(
          AUTH_LOGIN_API,
          { username, password },
          { timeout: 8000 }
        );

        if (res.data?.status === "OK" && res.data?.data?.token) {
          const { token, expiresAt, sessionExpiresAt, user } = res.data.data;
          const nextSession: StoredSession = {
            token,
            user,
            expiresAt: expiresAt || Date.now() + TOKEN_TTL_MS,
            issuedAt: Date.now(),
            sessionExpiresAt,
          };

          localStorage.setItem(STORAGE_KEY, JSON.stringify(nextSession));
          axios.defaults.headers.common["Authorization"] = `Bearer ${token}`;
          sessionRef.current = nextSession;
          setSession(nextSession);
          setLoginModalOpen(false);

          toast.success(`Logged in as ${user.full_name || user.username} (${user.role === "admin" ? "Admin" : "Planner"})`);

          const action = pendingActionRef.current;
          const resolver = pendingResolverRef.current;
          pendingActionRef.current = null;
          pendingResolverRef.current = null;

          resolver?.(true);
          // the sign-in already worked: a failing follow-up action must not report it as failed
          if (action) {
            try {
              await action();
            } catch (err) {
              toast.error((err instanceof Error && err.message) || "Signed in, but the action you started did not finish.");
            }
          }

          return { ok: true };
        }

        return {
          ok: false,
          message: res.data?.message || "Invalid username or password.",
        };
      } catch (err) {
        const msg =
          (axios.isAxiosError<{ message?: string }>(err) && err.response?.data?.message) ||
          (err instanceof Error && err.message) ||
          "Unable to connect to authentication server.";
        return { ok: false, message: msg };
      }
    },
    []
  );

  const handleCloseModal = useCallback(() => {
    setLoginModalOpen(false);
    const resolver = pendingResolverRef.current;
    pendingActionRef.current = null;
    pendingResolverRef.current = null;
    resolver?.(false);
  }, []);

  const requirePlanner = useCallback(
    async (action?: () => void | Promise<void>): Promise<boolean> => {
      const current = sessionRef.current;
      if (
        current &&
        ["admin", "planner"].includes(current.user?.role) &&
        current.expiresAt > Date.now()
      ) {
        if (action) {
          await action();
        }
        return true;
      }

      // Expired or not logged in -> clear stale session and open LoginModal
      if (current && current.expiresAt <= Date.now()) {
        clearSession(true);
      }

      return new Promise<boolean>((resolve) => {
        pendingActionRef.current = action || null;
        pendingResolverRef.current = resolve;
        setLoginModalOpen(true);
      });
    },
    [clearSession]
  );

  const openLoginModal = useCallback(() => {
    void requirePlanner();
  }, [requirePlanner]);

  const logout = useCallback(() => {
    clearSession(false);
  }, [clearSession]);

  const canEditPlanning = Boolean(
    session &&
      ["admin", "planner"].includes(session.user?.role) &&
      session.expiresAt > Date.now()
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user: canEditPlanning ? session?.user ?? null : null,
      canEditPlanning,
      isAdmin: canEditPlanning && session?.user.role === "admin",
      expiresAt: canEditPlanning ? session?.expiresAt ?? null : null,
      openLoginModal,
      logout,
      requirePlanner,
    }),
    [canEditPlanning, session, openLoginModal, logout, requirePlanner]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      <LoginModal
        isOpen={loginModalOpen}
        onClose={handleCloseModal}
        onLogin={handleLogin}
      />
    </AuthContext.Provider>
  );
};

export default AuthProvider;

