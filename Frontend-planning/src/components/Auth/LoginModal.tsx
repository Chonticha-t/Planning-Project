import React, { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import {
  Eye,
  EyeOff,
  RefreshCw,
  AlertCircle,
} from "lucide-react";
import { LoginShowcase } from "./LoginShowcase";
import { readRemembered, saveRemembered } from "./rememberUsername";

interface LoginModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLogin: (username: string, password: string) => Promise<{ ok: boolean; message?: string }>;
}

// AppBar's brand blue; light-dark() follows the daisyUI theme's color-scheme
const BRAND = "#1e40af";
const THEME_VARS = { "--login-ink": `light-dark(${BRAND}, #60a5fa)` } as React.CSSProperties;

export const LoginModal: React.FC<LoginModalProps> = ({
  isOpen,
  onClose,
  onLogin,
}) => {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const usernameInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  // Reset form when opened; a remembered username moves focus to the password
  useEffect(() => {
    if (isOpen) {
      const { username: remembered, remember: keep } = readRemembered(localStorage);
      setUsername(remembered);
      setRemember(keep);
      setPassword("");
      setShowPassword(false);
      setErrorMsg(null);
      setLoading(false);
      setTimeout(() => {
        (remembered ? passwordInputRef : usernameInputRef).current?.focus();
      }, 50);
    }
  }, [isOpen]);

  // Capture Escape so it only closes LoginModal and not any modal underneath
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        if (!loading) {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, loading, onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setErrorMsg("Enter both your username and password.");
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    try {
      const result = await onLogin(trimmedUser, password);
      if (!result.ok) {
        setErrorMsg(result.message || "Invalid username or password.");
      } else {
        saveRemembered(localStorage, remember, trimmedUser);
      }
    } catch (err) {
      setErrorMsg((err instanceof Error && err.message) || "Sign-in failed. Try again.");
    } finally {
      setLoading(false);
    }
  };

  const clearError = () => {
    if (errorMsg) setErrorMsg(null);
  };


  const inputClass =
    "w-full h-12 rounded-xl border border-base-300 bg-base-100 hover:border-base-content/25 focus:border-(--login-ink) focus:ring-4 focus:ring-(--login-ink)/15 pl-4 text-[15px] text-base-content focus:outline-none transition-colors disabled:opacity-60";

  return createPortal(
    <MotionConfig reducedMotion="user">
      <AnimatePresence>
        {isOpen && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="login-modal-title"
            className="fixed inset-0 z-[10050] flex bg-base-300 text-base-content"
            style={THEME_VARS}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
            {/* Illustration panel (hidden on small screens) */}
            <div
              className="hidden lg:flex relative flex-[1.5] min-w-0 items-center justify-center px-12 py-16 overflow-hidden"
              style={{ background: "color-mix(in oklab, var(--login-ink) 7%, var(--color-base-100))" }}
            >
              <LoginShowcase />
            </div>

            {/* Form: a raised sheet overlapping the scene */}
            <div className="relative z-10 flex-1 min-w-0 lg:max-w-[600px] lg:-ml-8 lg:rounded-l-[32px] bg-base-100 lg:shadow-[-8px_0_32px_-16px_rgba(30,64,175,0.18)] overflow-y-auto flex items-center justify-center px-6 py-12 sm:px-14">

              <motion.div
                className="relative w-full max-w-[400px] flex flex-col gap-8"
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
              >
                <div className="flex flex-col gap-1.5 text-center">
                  <h2 id="login-modal-title" className="text-[32px] leading-tight font-extrabold tracking-[-0.025em]">
                    Sign in to Planning
                  </h2>
                  <p className="text-[15px] text-base-content/60">Enter your username and password to continue.</p>
                </div>

                <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                  {errorMsg && (
                    <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-error/10 border border-error/40 text-base-content text-[13px] font-medium" role="alert">
                      <AlertCircle size={16} className="shrink-0 text-error" />
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  <div className="flex flex-col gap-2">
                    <label htmlFor="planning-login-username" className="text-sm font-semibold text-base-content/80">
                      Username
                    </label>
                    <input
                      id="planning-login-username"
                      ref={usernameInputRef}
                      type="text"
                      autoComplete="username"
                      value={username}
                      onChange={(e) => {
                        setUsername(e.target.value);
                        clearError();
                      }}
                      disabled={loading}
                      className={`${inputClass} pr-4`}
                    />
                  </div>

                  <div className="flex flex-col gap-2">
                    <label htmlFor="planning-login-password" className="text-sm font-semibold text-base-content/80">
                      Password
                    </label>
                    <div className="relative">
                      <input
                        id="planning-login-password"
                        ref={passwordInputRef}
                        type={showPassword ? "text" : "password"}
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          clearError();
                        }}
                        disabled={loading}
                        className={`${inputClass} pr-12`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="absolute right-1.5 top-1.5 w-9 h-9 flex items-center justify-center text-base-content/45 hover:text-base-content hover:bg-base-200 cursor-pointer rounded-lg transition-colors"
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        aria-pressed={showPassword}
                      >
                        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-sm text-base-content/75 cursor-pointer w-fit select-none">
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                      disabled={loading}
                      className="w-4 h-4 accent-(--login-ink) cursor-pointer"
                    />
                    Remember username
                  </label>

                  <button
                    type="submit"
                    disabled={loading}
                    className="h-12 mt-1 rounded-full bg-[#1e40af] hover:bg-[#1e3a8a] active:scale-[0.99] text-white text-[15px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70 transition-all"
                  >
                    {loading && <RefreshCw size={16} className="animate-spin" />}
                    {loading ? "Signing in…" : "Sign in"}
                  </button>
                </form>

                <div className="flex flex-col gap-3">
                  <div className="flex items-center gap-3 text-xs text-base-content/50" aria-hidden="true">
                    <span className="h-px flex-1 bg-base-300" />
                    or
                    <span className="h-px flex-1 bg-base-300" />
                  </div>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={onClose}
                    className="h-12 rounded-xl border border-base-300 bg-base-100 hover:bg-base-200 text-[15px] font-semibold text-base-content cursor-pointer disabled:opacity-60 transition-colors"
                  >
                    View without signing in
                  </button>
                </div>
              </motion.div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>,
    document.body
  );
};

export default LoginModal;
